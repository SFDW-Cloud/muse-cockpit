'use strict';
/**
 * Muse Cockpit — Two-Phase Zero-Conflict Headless Protocol Login Engine (`protocol-auth.js`).
 *
 * Strategy:
 * 1. Priority Password-First (`--protocol-login-password`) -> falls back automatically to email OTP if 2FA/verification is required.
 * 2. Phase 1 (Isolated Temporary Staging Sandbox):
 *    All credential generation happens exclusively inside `~/.muse-cockpit/tmp/staging_<unique>/`
 *    and is cryptographically verified via `NCryptUnprotectSecret` (`abraToken` + `frlToken`) BEFORE touching any target instance.
 *    If password/OTP is wrong or network fails, running instances suffer ZERO interruption and `data/auth/` suffers ZERO corruption.
 * 3. Phase 2 (Per-Instance Mutex Atomic Swap & Cross-Account WebView2 Cache Purge):
 *    Acquires `manager._withInstanceLock(rec.id)`, gracefully stops target instance if running,
 *    purges old WebView2 cookie/cache directories when switching to a different account email,
 *    atomically swaps `staging/auth` -> `instances/<id>/data/auth`, and auto-launches if requested.
 */
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { buildMultiDesktopRuntime } = require('./runtime-builder');
const { isCdpAlive } = require('./cdp-client');
const { sharedRelayPool } = require('./proxy-relay');

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function execFileAsync(file, args, opts = {}) {
  return new Promise((resolve, reject) => {
    execFile(
      file,
      args,
      { encoding: 'utf8', windowsHide: true, timeout: 38000, ...opts },
      (err, stdout, stderr) => {
        if (err) {
          err.stderr = stderr;
          return reject(err);
        }
        resolve(String(stdout || ''));
      }
    );
  });
}

function copyDirSync(src, dst) {
  if (!fs.existsSync(src)) return;
  fs.mkdirSync(dst, { recursive: true });
  for (const ent of fs.readdirSync(src, { withFileTypes: true })) {
    if (ent.name === 'transaction.lock' || ent.name === 'lockfile' || ent.name === 'LOCK') continue;
    const sp = path.join(src, ent.name);
    const dp = path.join(dst, ent.name);
    if (ent.isDirectory()) copyDirSync(sp, dp);
    else {
      try { fs.copyFileSync(sp, dp); } catch {}
    }
  }
}

class ProtocolAuthEngine {
  constructor(manager, { checkProxyExitIpAsync, hasPersistedNativeToken, clearVerifiedAuthCache }) {
    this.manager = manager;
    this.checkProxyExitIpAsync = checkProxyExitIpAsync;
    this.hasPersistedNativeToken = hasPersistedNativeToken;
    this.clearVerifiedAuthCache = clearVerifiedAuthCache;
  }

  async runHeadlessHost(extraArgs, timeoutMs = 38000) {
    const rt = buildMultiDesktopRuntime(false);
    const outFile = path.join(
      this.manager.tmpDir,
      `proto_${process.pid}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}.json`
    );
    const args = [rt.hostDll, ...extraArgs, '--out-json', outFile];
    try {
      await execFileAsync(rt.hostExe, args, { cwd: rt.runtimeDir, timeout: timeoutMs });
      if (!fs.existsSync(outFile)) {
        throw new Error('协议组件未返回响应文件');
      }
      return JSON.parse(fs.readFileSync(outFile, 'utf8'));
    } finally {
      try { if (fs.existsSync(outFile)) fs.unlinkSync(outFile); } catch {}
    }
  }

  async commitVerifiedStaging({
    stageDir,
    email,
    proxy = '',
    proxyCheck = null,
    protoRes = {},
    name = '',
    instanceId = '',
    autoLaunch = true,
    loginMethod = 'otp_confirmed',
  }) {
    if (!this.hasPersistedNativeToken(stageDir)) {
      throw new Error('协议登录生成的凭证未通过完整性校验，已取消写入以保护现有环境');
    }

    const cleanEmail = String(email || '').trim();
    let rec = null;
    if (instanceId) {
      rec = this.manager.getInstanceRecord(instanceId);
    } else {
      const existing = this.manager._loadState().instances.find(
        (x) => String(x.accountLabel || '').toLowerCase() === cleanEmail.toLowerCase()
      );
      if (existing) {
        rec = existing;
      } else {
        rec = await this.manager.createInstance({
          name: (name || '').trim() || cleanEmail.split('@')[0],
          proxy,
          accountLabel: cleanEmail,
        });
      }
    }

    return this.manager._withInstanceLock(rec.id, async () => {
      const prevEmail = String(rec.accountLabel || '').trim().toLowerCase();
      const isSwitchingAccount = Boolean(prevEmail && prevEmail !== cleanEmail.toLowerCase());

      const bridge = await this.manager.getNativeBridgeStatus(rec.cdpPort);
      const wasRunning = Boolean((bridge && bridge.ok) || (await isCdpAlive(rec.cdpPort)));
      if (wasRunning) {
        await this.manager._stopInstanceUnlocked(rec.id);
        await sleep(450);
      }

      fs.mkdirSync(rec.dataDir, { recursive: true });

      if (isSwitchingAccount) {
        for (const ent of fs.readdirSync(rec.dataDir, { withFileTypes: true })) {
          if (ent.name.toLowerCase() !== 'auth') {
            try {
              fs.rmSync(path.join(rec.dataDir, ent.name), { recursive: true, force: true });
            } catch {}
          }
        }
      }

      const dstAuth = path.join(rec.dataDir, 'auth');
      fs.rmSync(dstAuth, { recursive: true, force: true });
      copyDirSync(path.join(stageDir, 'auth'), dstAuth);
      this.clearVerifiedAuthCache();

      const patch = {
        accountLabel: cleanEmail,
        userId: protoRes.userId || (isSwitchingAccount ? '' : rec.userId) || '',
        vmId: isSwitchingAccount ? '' : rec.vmId,
        hasSavedAuth: true,
      };
      if (name && name.trim()) patch.name = name.trim();
      if (proxy !== undefined && proxy !== null && (proxy || !rec.proxy)) patch.proxy = proxy;
      if (proxyCheck && proxyCheck.ip) {
        patch.lastExitIp = proxyCheck.ip;
        patch.lastExitLoc = proxyCheck.loc || '';
      }
      rec = this.manager.updateInstance(rec.id, patch, true);

      let launchInfo = null;
      if (autoLaunch || wasRunning) {
        launchInfo = await this.manager._launchInstanceUnlocked(rec.id, { verifyProxy: Boolean(rec.proxy) });
      }

      return {
        ok: true,
        status: 'authenticated',
        authenticated: true,
        loginMethod,
        instanceId: rec.id,
        name: rec.name,
        email: cleanEmail,
        userId: rec.userId || '',
        proxy: rec.proxy || 'DIRECT',
        hasAbraToken: Boolean(protoRes.hasAbraToken),
        hasRefreshToken: Boolean(protoRes.hasRefreshToken),
        launched: Boolean(launchInfo),
        launchInfo,
      };
    });
  }

  async sendOtp({ email, proxy = '' }) {
    const cleanEmail = String(email || '').trim();
    if (!cleanEmail || !cleanEmail.includes('@')) {
      throw new Error('请输入有效的邮箱地址');
    }
    const cleanProxy = String(proxy || '').trim();
    let relayProxy = '';
    if (cleanProxy) {
      const chk = await this.checkProxyExitIpAsync(cleanProxy);
      if (!chk.ok) {
        throw new Error(`所选代理连接失败 (${chk.error})，请检查代理线路后重试`);
      }
      relayProxy = await sharedRelayPool.resolveEffectiveLocalProxy(cleanProxy);
    }

    const args = ['--protocol-send-otp', '--email', cleanEmail];
    if (relayProxy) args.push('--proxy', relayProxy);

    const res = await this.runHeadlessHost(args, 30000);
    if (!res || !res.ok || !res.authState) {
      throw new Error((res && res.error) || '协议请求验证码失败');
    }

    const flowId = `pf-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const flowObj = {
      flowId,
      email: cleanEmail,
      proxy: cleanProxy,
      authState: res.authState,
      tempToken: res.tempToken,
      datr: res.datr || '',
      deviceId: res.deviceId || '',
      waterfallId: res.waterfallId || '',
      createdAt: Date.now(),
    };
    this.manager._pendingProtocolFlows.set(flowId, flowObj);
    fs.writeFileSync(path.join(this.manager.tmpDir, `flow_${flowId}.json`), JSON.stringify(flowObj), 'utf8');

    return {
      ok: true,
      status: 'otp_required',
      flowId,
      email: cleanEmail,
      proxy: cleanProxy || 'DIRECT',
      codeSent: true,
      signUpOnWeb: Boolean(res.signUpOnWeb),
    };
  }

  async confirmOtp({ flowId, otpCode, name = '', instanceId = '', autoLaunch = true }) {
    let flow = this.manager._pendingProtocolFlows.get(flowId);
    const flowFile = path.join(
      this.manager.tmpDir,
      `flow_${String(flowId || '').replace(/[^a-zA-Z0-9_-]/g, '')}.json`
    );
    if (!flow && fs.existsSync(flowFile)) {
      try { flow = JSON.parse(fs.readFileSync(flowFile, 'utf8')); } catch {}
    }
    if (!flow) {
      throw new Error('验证码会话已过期，请重新获取验证码');
    }
    const cleanCode = String(otpCode || '').trim();
    if (!cleanCode) {
      throw new Error('请输入收到的邮箱验证码');
    }

    const stageDir = path.join(
      this.manager.tmpDir,
      `staging_otp_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`
    );
    fs.mkdirSync(stageDir, { recursive: true });
    try {
      let targetProxy = flow.proxy || '';
      if (!targetProxy && instanceId) {
        try { targetProxy = this.manager.getInstanceRecord(instanceId).proxy || ''; } catch {}
      }
      let proxyCheck = null;
      let relayProxy = '';
      if (targetProxy) {
        proxyCheck = await this.checkProxyExitIpAsync(targetProxy);
        if (!proxyCheck.ok) {
          throw new Error(`所选代理连接失败 (${proxyCheck.error})`);
        }
        relayProxy = await sharedRelayPool.resolveEffectiveLocalProxy(targetProxy);
      }

      const args = [
        '--protocol-confirm-otp',
        '--data-dir', stageDir,
        '--otp', cleanCode,
        '--auth-state', flow.authState,
        '--temp-token', flow.tempToken,
        '--datr', flow.datr,
        '--device-id', flow.deviceId,
        '--waterfall-id', flow.waterfallId,
      ];
      if (relayProxy) args.push('--proxy', relayProxy);

      const res = await this.runHeadlessHost(args, 40000);
      if (!res || !res.ok) {
        throw new Error((res && res.error) || '验证码校验未通过');
      }

      const committed = await this.commitVerifiedStaging({
        stageDir,
        email: flow.email,
        proxy: targetProxy,
        proxyCheck,
        protoRes: res,
        name,
        instanceId,
        autoLaunch,
        loginMethod: 'otp_confirmed',
      });

      this.manager._pendingProtocolFlows.delete(flowId);
      try { if (fs.existsSync(flowFile)) fs.unlinkSync(flowFile); } catch {}
      return committed;
    } finally {
      try { fs.rmSync(stageDir, { recursive: true, force: true }); } catch {}
    }
  }

  async smartLogin({
    email,
    password = '',
    otpCode = '',
    flowId = '',
    proxy = '',
    name = '',
    instanceId = '',
    autoLaunch = true,
  }) {
    const cleanOtp = String(otpCode || '').trim();
    const cleanFlowId = String(flowId || '').trim();
    if (cleanOtp && cleanFlowId) {
      return this.confirmOtp({ flowId: cleanFlowId, otpCode: cleanOtp, name, instanceId, autoLaunch });
    }

    const cleanEmail = String(email || '').trim();
    if (!cleanEmail || !cleanEmail.includes('@')) {
      throw new Error('请输入有效的登录邮箱地址');
    }
    const cleanPassword = String(password || '');
    const cleanProxy = String(proxy || '').trim();

    if (!cleanPassword) {
      const otpRes = await this.sendOtp({ email: cleanEmail, proxy: cleanProxy });
      return {
        ...otpRes,
        status: 'otp_required',
        authenticated: false,
        fallbackReason: '已向邮箱发送 6 位登录验证码，请输入验证码完成登录',
      };
    }

    let relayProxy = '';
    let proxyCheck = null;
    if (cleanProxy) {
      proxyCheck = await this.checkProxyExitIpAsync(cleanProxy);
      if (!proxyCheck.ok) {
        throw new Error(`所选代理连接失败 (${proxyCheck.error})，请检查代理线路后重试`);
      }
      relayProxy = await sharedRelayPool.resolveEffectiveLocalProxy(cleanProxy);
    }

    const stageDir = path.join(
      this.manager.tmpDir,
      `staging_pwd_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`
    );
    fs.mkdirSync(stageDir, { recursive: true });
    try {
      const args = [
        '--protocol-login-password',
        '--data-dir', stageDir,
        '--email', cleanEmail,
        '--password', cleanPassword,
      ];
      if (relayProxy) args.push('--proxy', relayProxy);

      const res = await this.runHeadlessHost(args, 38000);
      if (!res || !res.ok) {
        throw new Error((res && res.error) || '密码协议登录请求失败');
      }

      if (res.authenticated && res.mode === 'password_direct') {
        return await this.commitVerifiedStaging({
          stageDir,
          email: cleanEmail,
          proxy: cleanProxy,
          proxyCheck,
          protoRes: res,
          name,
          instanceId,
          autoLaunch,
          loginMethod: 'password_direct',
        });
      }

      const newFlowId = `pf-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
      const flowObj = {
        flowId: newFlowId,
        email: cleanEmail,
        proxy: cleanProxy,
        authState: res.authState,
        tempToken: res.tempToken,
        datr: res.datr || '',
        deviceId: res.deviceId || '',
        waterfallId: res.waterfallId || '',
        createdAt: Date.now(),
      };
      this.manager._pendingProtocolFlows.set(newFlowId, flowObj);
      fs.writeFileSync(path.join(this.manager.tmpDir, `flow_${newFlowId}.json`), JSON.stringify(flowObj), 'utf8');

      return {
        ok: true,
        status: 'otp_required',
        authenticated: false,
        flowId: newFlowId,
        email: cleanEmail,
        proxy: cleanProxy || 'DIRECT',
        codeSent: true,
        fallbackReason: res.fallbackReason || '该账号需邮箱验证码二次验证，6 位验证码已发送至邮箱',
      };
    } finally {
      try { fs.rmSync(stageDir, { recursive: true, force: true }); } catch {}
    }
  }
}

module.exports = { ProtocolAuthEngine };
