'use strict';
/**
 * Muse Cockpit — Unified Account & Multi-Instance Manager + Headless Protocol Login Engine.
 *
 * - Unified model: Every entry is a persistent Account & Environment (auto-persisted on login,
 *   no manual "save snapshot" step needed).
 * - Supports both "Set as Default Account" (single-window switcher) and "Multi-Open" (concurrent
 *   official Muse Windows Desktop windows with isolated data folders & proxies).
 * - Built-in pure-HTTP protocol OTP login (`protocolSendOtp` / `protocolConfirmOtp`) writes native
 *   DPAPI (`LOCAL=user`) auth files directly to disk so launching the window lands signed-in immediately.
 * - Emits `'change'` events for real-time zero-lag UI synchronization.
 */
const EventEmitter = require('events');
const fs = require('fs');
const http = require('http');
const net = require('net');
const os = require('os');
const path = require('path');
const { spawn, execFile, execFileSync } = require('child_process');
const {
  getDataHome,
  buildMultiDesktopRuntime,
} = require('./runtime-builder');
const { isCdpAlive, findPrimaryWebViewTarget, evalJs } = require('./cdp-client');
const {
  normalizeProxyInput,
  parseProxyLine,
  autoDetectProxyProtocol,
  expandBatchTextLines,
  sharedRelayPool,
} = require('./proxy-relay');
const {
  sanitizeForLog,
  inferLogCategory,
  buildPlainChineseSummary,
} = require('./audit-logger');
const { ProtocolAuthEngine } = require('./protocol-auth');

const BASE_CDP_PORT = 49321;
const NATIVE_CRED_BIN = '6E61746976655F63726564656E7469616C735F7631.bin';

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function execFileAsync(file, args, opts = {}) {
  return new Promise((resolve, reject) => {
    execFile(
      file,
      args,
      { encoding: 'utf8', windowsHide: true, timeout: 30000, ...opts },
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

function checkPortFree(port) {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.once('error', () => resolve(false));
    srv.once('listening', () => srv.close(() => resolve(true)));
    srv.listen(port, '127.0.0.1');
  });
}

async function pickFreePort(preferred, usedSet) {
  let p = preferred;
  while (p < 63000) {
    if (!usedSet.has(p) && (await checkPortFree(p)) && (await checkPortFree(p + 1000))) {
      return p;
    }
    p++;
  }
  throw new Error('未找到可用的本地控制端口');
}

function quoteWinArg(arg) {
  const s = String(arg ?? '');
  if (s.length > 0 && !/[\s"&|<>^()]/.test(s)) return s;
  return '"' + s.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1') + '"';
}

async function spawnIndependentDesktopProcessAsync(exePath, args, cwd) {
  if (process.platform === 'win32') {
    try {
      const cmdLine = [exePath, ...args].map(quoteWinArg).join(' ');
      const out = (
        await execFileAsync(
          'powershell.exe',
          [
            '-NoProfile',
            '-Command',
            '$r = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = $env:MC_CMD; CurrentDirectory = $env:MC_CWD }; if ($r.ReturnValue -eq 0 -and $r.ProcessId) { Write-Output $r.ProcessId } else { exit 1 }',
          ],
          { env: { ...process.env, MC_CMD: cmdLine, MC_CWD: cwd }, timeout: 10000 }
        )
      ).trim();
      const wmiPid = Number(out.split(/\r?\n/).pop());
      if (Number.isFinite(wmiPid) && wmiPid > 0) {
        return wmiPid;
      }
    } catch {
      // Fallback below
    }
  }
  const child = spawn(exePath, args, {
    cwd,
    detached: true,
    stdio: 'ignore',
    windowsHide: false,
  });
  child.unref();
  return child.pid;
}

function parseCloudflareTrace(out, proxyUrl, started) {
  const kv = {};
  for (const line of String(out || '').split(/\r?\n/)) {
    const idx = line.indexOf('=');
    if (idx > 0) kv[line.slice(0, idx).trim()] = line.slice(idx + 1).trim();
  }
  return {
    ok: Boolean(kv.ip),
    proxy: proxyUrl || 'DIRECT',
    ip: kv.ip || '',
    loc: kv.loc || '',
    colo: kv.colo || '',
    latencyMs: Date.now() - started,
  };
}

function checkProxyExitIp(proxyUrl, timeoutSec = 12) {
  const args = ['-sS', '--max-time', String(timeoutSec)];
  if (proxyUrl && proxyUrl.trim()) args.push('-x', proxyUrl.trim());
  else args.push('--noproxy', '*');
  args.push('https://www.cloudflare.com/cdn-cgi/trace');

  const started = Date.now();
  try {
    const out = execFileSync('curl.exe', args, {
      encoding: 'utf8',
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return parseCloudflareTrace(out, proxyUrl, started);
  } catch (err) {
    return {
      ok: false,
      proxy: proxyUrl || 'DIRECT',
      error: (err.stderr ? String(err.stderr).trim() : '') || err.message,
      latencyMs: Date.now() - started,
    };
  }
}

async function checkProxyExitIpAsync(proxyUrl, timeoutSec = 12) {
  const started = Date.now();
  try {
    const effectiveProxy = proxyUrl && String(proxyUrl).trim()
      ? await sharedRelayPool.resolveEffectiveLocalProxy(proxyUrl)
      : '';
    const args = ['-sS', '--max-time', String(timeoutSec)];
    if (effectiveProxy) args.push('-x', effectiveProxy);
    else args.push('--noproxy', '*');
    args.push('https://www.cloudflare.com/cdn-cgi/trace');

    const out = await execFileAsync('curl.exe', args, { timeout: (timeoutSec + 3) * 1000 });
    return parseCloudflareTrace(out, proxyUrl, started);
  } catch (err) {
    return {
      ok: false,
      proxy: proxyUrl || 'DIRECT',
      error: (err.stderr ? String(err.stderr).trim() : '') || err.message,
      latencyMs: Date.now() - started,
    };
  }
}

function httpGetLoopbackJson(port, reqPath, timeoutMs = 1800) {
  return new Promise((resolve) => {
    const req = http.get(
      { host: '127.0.0.1', port, path: reqPath, timeout: timeoutMs },
      (res) => {
        let raw = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => (raw += chunk));
        res.on('end', () => {
          try {
            resolve(JSON.parse(raw));
          } catch {
            resolve(null);
          }
        });
      }
    );
    req.on('error', () => resolve(null));
    req.on('timeout', () => {
      req.destroy();
      resolve(null);
    });
  });
}

function copyDirSync(src, dst) {
  if (!fs.existsSync(src)) return;
  fs.mkdirSync(dst, { recursive: true });
  for (const ent of fs.readdirSync(src, { withFileTypes: true })) {
    if (ent.name === 'transaction.lock' || ent.name === 'lockfile' || ent.name === 'LOCK') continue;
    const sp = path.join(src, ent.name);
    const dp = path.join(dst, ent.name);
    if (ent.isDirectory()) {
      copyDirSync(sp, dp);
    } else {
      try { fs.copyFileSync(sp, dp); } catch {}
    }
  }
}

const _verifiedAuthCache = new Map();

function hasPersistedNativeToken(dataDir) {
  try {
    const defaultsPath = path.join(dataDir, 'auth', 'defaults.json');
    const binPath = path.join(dataDir, 'auth', 'muse.auth.tokens', NATIVE_CRED_BIN);
    if (!fs.existsSync(defaultsPath) || !fs.existsSync(binPath)) return false;
    const binSt = fs.statSync(binPath);
    const defSt = fs.statSync(defaultsPath);
    if (binSt.size <= 700) return false;
    const defaults = JSON.parse(fs.readFileSync(defaultsPath, 'utf8'));
    if (!defaults || defaults.muse_has_authenticated !== true) return false;

    const cacheKey = `${binPath}|${binSt.size}|${binSt.mtimeMs}|${defSt.mtimeMs}`;
    if (_verifiedAuthCache.has(cacheKey)) {
      return _verifiedAuthCache.get(cacheKey);
    }

    // Cryptographic DPAPI decryption check via Muse.Host.dll (--verify-auth-dir) to guarantee non-empty abraToken & frlToken
    let verified = binSt.size > 950;
    if (process.platform === 'win32') {
      try {
        const rt = buildMultiDesktopRuntime(false);
        if (rt && rt.hostExe && rt.hostDll && fs.existsSync(rt.hostExe)) {
          const out = execFileSync(rt.hostExe, [rt.hostDll, '--verify-auth-dir', dataDir], {
            cwd: rt.runtimeDir,
            encoding: 'utf8',
            windowsHide: true,
            timeout: 4000,
          }).trim();
          verified = out.includes('VERIFIED_TRUE');
        }
      } catch {}
    }

    if (_verifiedAuthCache.size > 200) _verifiedAuthCache.clear();
    _verifiedAuthCache.set(cacheKey, verified);
    return verified;
  } catch {
    return false;
  }
}

class InstanceManager extends EventEmitter {
  constructor(homeDir = null) {
    super();
    this.home = homeDir ? path.resolve(homeDir) : getDataHome();
    this.instancesDir = path.join(this.home, 'instances');
    this.snapshotsDir = path.join(this.home, 'snapshots');
    this.screenshotsDir = path.join(this.home, 'screenshots');
    this.tmpDir = path.join(this.home, 'tmp');
    this.stateFile = path.join(this.home, 'cockpit-state.json');
    this.backupStateFile = path.join(this.home, 'cockpit-state.json.bak');
    this._lastGoodState = null;
    this._pendingProtocolFlows = new Map();
    this._instanceLocks = new Map();
    this._embedAppliedCache = new Map();
    this.protocolAuth = new ProtocolAuthEngine(this, {
      checkProxyExitIpAsync,
      hasPersistedNativeToken,
      clearVerifiedAuthCache: () => _verifiedAuthCache.clear(),
    });

    for (const d of [this.home, this.instancesDir, this.snapshotsDir, this.screenshotsDir, this.tmpDir]) {
      fs.mkdirSync(d, { recursive: true });
    }
    if (!fs.existsSync(this.stateFile) && !fs.existsSync(this.backupStateFile)) {
      this._saveState({ instances: [], proxies: [], snapshots: [], auditLogs: [] }, false);
    } else {
      this._loadState();
    }
  }

  _normalizeStateObj(raw) {
    const obj = raw && typeof raw === 'object' ? raw : {};
    obj.instances = Array.isArray(obj.instances) ? obj.instances : [];
    obj.proxies = Array.isArray(obj.proxies) ? obj.proxies : [];
    obj.snapshots = Array.isArray(obj.snapshots) ? obj.snapshots : [];
    obj.auditLogs = Array.isArray(obj.auditLogs) ? obj.auditLogs : [];
    return obj;
  }

  _loadState() {
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        if (fs.existsSync(this.stateFile)) {
          const txt = fs.readFileSync(this.stateFile, 'utf8');
          if (txt.trim()) {
            const parsed = this._normalizeStateObj(JSON.parse(txt));
            this._lastGoodState = JSON.stringify(parsed);
            return parsed;
          }
        }
      } catch {
        // Retry briefly if another process is mid-rename
        const waitUntil = Date.now() + 15;
        while (Date.now() < waitUntil) { /* spin 15ms */ }
      }
    }
    try {
      if (fs.existsSync(this.backupStateFile)) {
        const btxt = fs.readFileSync(this.backupStateFile, 'utf8');
        if (btxt.trim()) {
          const parsed = this._normalizeStateObj(JSON.parse(btxt));
          this._lastGoodState = JSON.stringify(parsed);
          return parsed;
        }
      }
    } catch {}

    if (this._lastGoodState) {
      return JSON.parse(this._lastGoodState);
    }
    return { instances: [], proxies: [], snapshots: [], auditLogs: [] };
  }

  _saveState(state, emitEvent = true) {
    const clean = this._normalizeStateObj(state);
    if (clean.auditLogs.length > 200) {
      clean.auditLogs = clean.auditLogs.slice(-200);
    }
    const serialized = JSON.stringify(clean, null, 2);
    this._lastGoodState = serialized;

    const tmp = `${this.stateFile}.tmp.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 6)}`;
    fs.writeFileSync(tmp, serialized, 'utf8');

    let renamed = false;
    for (let i = 0; i < 6; i++) {
      try {
        fs.renameSync(tmp, this.stateFile);
        renamed = true;
        break;
      } catch {
        const waitUntil = Date.now() + 20;
        while (Date.now() < waitUntil) { /* spin 20ms */ }
      }
    }
    if (!renamed) {
      try {
        fs.copyFileSync(tmp, this.stateFile);
        fs.unlinkSync(tmp);
      } catch {}
    }
    try {
      fs.writeFileSync(this.backupStateFile, serialized, 'utf8');
    } catch {}

    if (emitEvent) {
      this.emit('change');
    }
  }

  /**
   * Per-instance async mutex to serialize launch / stop / two-phase auth commit / delete
   * so concurrent UI clicks and external AI MCP calls never collide on the same instance!
   */
  async _withInstanceLock(instanceId, fn) {
    const key = String(instanceId || '__global__');
    const prev = this._instanceLocks.get(key) || Promise.resolve();
    let release;
    const gate = new Promise((r) => {
      release = r;
    });
    const chain = prev.then(() => gate);
    this._instanceLocks.set(key, chain);
    await prev;
    try {
      return await fn();
    } finally {
      release();
      if (this._instanceLocks.get(key) === chain) {
        this._instanceLocks.delete(key);
      }
    }
  }

  _resolveInstanceNameForLog(id) {
    if (!id) return '';
    const hit = this._loadState().instances.find((x) => x.id === id);
    return hit ? hit.name : id;
  }

  recordStructuredLog({
    source = 'ui',
    action = '',
    category = '',
    ok = true,
    durationMs = null,
    summary = '',
    request = {},
    response = {},
    error = '',
  }) {
    const state = this._loadState();
    const cleanReq = sanitizeForLog(request);
    const cleanRes = ok ? sanitizeForLog(response) : { ok: false, error };
    const humanSummary =
      summary ||
      buildPlainChineseSummary(action, request || {}, response || {}, ok, error, (id) =>
        this._resolveInstanceNameForLog(id)
      );

    const readOnlySet = new Set(['muse_get_console_state', 'muse_list_instances', 'muse_proxy_list', 'muse_get_session']);
    const last = state.auditLogs[state.auditLogs.length - 1];
    if (
      last &&
      readOnlySet.has(action) &&
      last.action === action &&
      last.source === source &&
      Date.now() - new Date(last.ts).getTime() < 3000
    ) {
      return last;
    }

    const entry = {
      id: `log-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      ts: new Date().toISOString(),
      source,
      category: category || inferLogCategory(action),
      action,
      ok: Boolean(ok),
      durationMs: typeof durationMs === 'number' ? Math.max(0, Math.round(durationMs)) : null,
      summary: humanSummary,
      request: cleanReq,
      response: cleanRes,
    };
    state.auditLogs.push(entry);
    this._saveState(state, true);
    return entry;
  }

  appendAuditLog(source, action, detail) {
    let reqObj = detail;
    if (typeof detail === 'string') {
      try { reqObj = JSON.parse(detail); } catch { reqObj = { raw: detail }; }
    }
    return this.recordStructuredLog({ source, action, request: reqObj });
  }

  clearAuditLogs() {
    const state = this._loadState();
    state.auditLogs = [];
    this._saveState(state, true);
    return { cleared: true };
  }

  getAuditLogs(limit = 100) {
    const state = this._loadState();
    return state.auditLogs
      .slice(-limit)
      .reverse()
      .map((l, idx) => {
        if (l.summary) return l;
        let parsedReq = {};
        if (typeof l.detail === 'string') {
          try { parsedReq = JSON.parse(l.detail); } catch { parsedReq = { detail: l.detail }; }
        }
        return {
          id: l.id || `legacy-${idx}`,
          ts: l.ts || new Date().toISOString(),
          source: l.source || 'mcp',
          category: inferLogCategory(l.action),
          action: l.action || 'operation',
          ok: l.ok !== false,
          durationMs: l.durationMs ?? null,
          summary: buildPlainChineseSummary(l.action, parsedReq, {}, true, '', (id) =>
            this._resolveInstanceNameForLog(id)
          ),
          request: sanitizeForLog(parsedReq),
          response: l.response || { status: 'completed' },
        };
      });
  }

  // ------------------------- Proxy Pool Management (Structured IP / Port / User / Pass) -------------------------
  _enrichProxyRecord(p) {
    try {
      const norm = normalizeProxyInput(p);
      return {
        ...p,
        name: p.name || norm.name,
        protocol: norm.protocol,
        host: norm.host,
        port: norm.port,
        username: norm.username,
        password: norm.password,
        hasAuth: norm.hasAuth,
        displayEndpoint: norm.displayEndpoint,
        url: norm.url,
      };
    } catch {
      return p;
    }
  }

  listProxies() {
    return this._loadState().proxies.map((p) => this._enrichProxyRecord(p));
  }

  async addProxy(payload = {}) {
    const norm = await autoDetectProxyProtocol(payload);
    const state = this._loadState();
    const id = `px-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`;
    const item = {
      id,
      name: norm.name,
      protocol: norm.protocol,
      isShareUri: Boolean(norm.isShareUri),
      host: norm.host,
      port: norm.port,
      username: norm.username,
      password: norm.password,
      hasAuth: norm.hasAuth,
      displayEndpoint: norm.displayEndpoint,
      url: norm.url,
      lastIp: '',
      lastLoc: '',
      latencyMs: null,
      healthy: null,
      notes: norm.notes || '',
      createdAt: new Date().toISOString(),
    };
    state.proxies.push(item);
    this._saveState(state);
    // Automatically resolve real public exit IP when adding local loopback forwarders (127.0.0.1 / localhost) so UI always shows real IP!
    if (/^(127\.0\.0\.1|localhost)$/i.test(String(item.host || ''))) {
      try {
        return await this.testProxyById(item.id);
      } catch {}
    }
    return item;
  }

  async updateProxy(proxyId, patch = {}) {
    const state = this._loadState();
    const idx = state.proxies.findIndex((p) => p.id === proxyId);
    if (idx === -1) throw new Error(`未找到代理线路 '${proxyId}'`);
    const oldItem = this._enrichProxyRecord(state.proxies[idx]);
    const oldUrl = oldItem.url;

    const hostVal = patch.host !== undefined ? String(patch.host).trim() : oldItem.host;
    const isPastedLink = /^[a-zA-Z0-9+.-]+:\/\//.test(hostVal) || (hostVal.includes(':') && !hostVal.startsWith('['));
    const mergedInput = isPastedLink
      ? {
          name: patch.name !== undefined ? patch.name : oldItem.name,
          raw: hostVal,
          notes: patch.notes !== undefined ? patch.notes : oldItem.notes,
        }
      : {
          name: patch.name !== undefined ? patch.name : oldItem.name,
          protocol: patch.protocol || 'auto',
          host: hostVal,
          port: patch.port !== undefined ? patch.port : oldItem.port,
          username: patch.username !== undefined ? patch.username : oldItem.username,
          password: patch.password !== undefined ? patch.password : oldItem.password,
          url: patch.url,
          raw: patch.raw,
          notes: patch.notes !== undefined ? patch.notes : oldItem.notes,
        };
    const norm = await autoDetectProxyProtocol(mergedInput);
    const updated = {
      ...oldItem,
      name: norm.name,
      protocol: norm.protocol,
      isShareUri: Boolean(norm.isShareUri),
      host: norm.host,
      port: norm.port,
      username: norm.username,
      password: norm.password,
      hasAuth: norm.hasAuth,
      displayEndpoint: norm.displayEndpoint,
      url: norm.url,
      notes: norm.notes,
    };
    if (norm.url !== oldUrl) {
      updated.lastIp = '';
      updated.lastLoc = '';
      updated.latencyMs = null;
      updated.healthy = null;
      for (const inst of state.instances) {
        if (inst.proxy === oldUrl || inst.proxyId === proxyId) {
          inst.proxy = norm.url;
        }
      }
    }
    state.proxies[idx] = updated;
    this._saveState(state);
    return updated;
  }

  async importProxiesBatch(rawText) {
    const lines = expandBatchTextLines(rawText);
    if (!lines.length) throw new Error('请粘贴至少一行代理或节点链接');

    const added = [];
    const errors = [];
    const detectedItems = await Promise.all(
      lines.map(async (line, i) => {
        try {
          const parsed = parseProxyLine(line);
          const norm = await autoDetectProxyProtocol({
            ...parsed,
            name: parsed.name || `${parsed.host}:${parsed.port}`,
          });
          return { ok: true, norm, i };
        } catch (err) {
          return { ok: false, errMsg: `第 ${i + 1} 行: ${err.message}`, i };
        }
      })
    );

    const state = this._loadState();
    for (const r of detectedItems) {
      if (!r.ok) {
        errors.push(r.errMsg);
        continue;
      }
      const norm = r.norm;
      const item = {
        id: `px-${Date.now().toString(36)}-${r.i}-${Math.random().toString(36).slice(2, 5)}`,
        name: norm.name,
        protocol: norm.protocol,
        isShareUri: Boolean(norm.isShareUri),
        host: norm.host,
        port: norm.port,
        username: norm.username,
        password: norm.password,
        hasAuth: norm.hasAuth,
        displayEndpoint: norm.displayEndpoint,
        url: norm.url,
        lastIp: '',
        lastLoc: '',
        latencyMs: null,
        healthy: null,
        notes: '',
        createdAt: new Date().toISOString(),
      };
      state.proxies.push(item);
      added.push(item);
    }
    if (added.length) this._saveState(state);
    return { addedCount: added.length, added, errors };
  }

  deleteProxy(proxyId) {
    const state = this._loadState();
    state.proxies = state.proxies.filter((p) => p.id !== proxyId);
    this._saveState(state);
    return { deleted: proxyId };
  }

  async testProxyById(proxyId) {
    const state = this._loadState();
    const item = state.proxies.find((p) => p.id === proxyId);
    if (!item) throw new Error(`未找到代理线路 '${proxyId}'`);
    const res = await checkProxyExitIpAsync(item.url);
    const latest = this._loadState();
    const target = latest.proxies.find((p) => p.id === proxyId);
    if (target) {
      target.healthy = res.ok;
      target.lastIp = res.ip || '';
      target.lastLoc = res.loc || '';
      target.latencyMs = res.latencyMs;
      this._saveState(latest);
      return { ...target, check: res };
    }
    return { ...item, check: res };
  }

  // ------------------------- Unified Account & Window Management -------------------------
  getInstanceRecord(instanceId) {
    const inst = this._loadState().instances.find((x) => x.id === instanceId);
    if (!inst) throw new Error(`未找到账号窗口 '${instanceId}'`);
    return inst;
  }

  async createInstance({
    name,
    instanceId = null,
    proxy = '',
    accountLabel = '',
    notes = '',
    cdpPort = null,
    companionExtensions = [],
  }) {
    const state = this._loadState();
    const existingIds = new Set(state.instances.map((x) => x.id));
    const usedPorts = new Set(state.instances.map((x) => Number(x.cdpPort)).filter(Boolean));

    let id = instanceId ? String(instanceId).trim() : '';
    if (!id) {
      const slug =
        String(name || accountLabel || 'muse')
          .toLowerCase()
          .replace(/@.*$/, '')
          .replace(/[^a-z0-9_-]+/g, '-')
          .replace(/^-+|-+$/g, '') || 'muse';
      id = slug;
      let n = 1;
      while (existingIds.has(id)) {
        n++;
        id = `${slug}-${n}`;
      }
    } else if (existingIds.has(id)) {
      throw new Error(`标识 '${id}' 已存在`);
    }

    const port = cdpPort ? Number(cdpPort) : await pickFreePort(BASE_CDP_PORT + state.instances.length, usedPorts);
    const dataDir = path.join(this.instancesDir, id, 'data');
    fs.mkdirSync(dataDir, { recursive: true });

    const rec = {
      id,
      name: (name || accountLabel || id).trim(),
      proxy: (proxy || '').trim(),
      cdpPort: port,
      dataDir,
      accountLabel: (accountLabel || '').trim(),
      userId: '',
      vmId: '',
      isDefault: state.instances.length === 0,
      hasSavedAuth: false,
      lastExitIp: '',
      lastExitLoc: '',
      pid: null,
      companionExtensions: Array.isArray(companionExtensions) ? companionExtensions : [],
      notes: notes || '',
      createdAt: new Date().toISOString(),
    };
    state.instances.push(rec);
    this._saveState(state);
    return rec;
  }

  updateInstance(instanceId, patch, emitEvent = true) {
    const state = this._loadState();
    const item = state.instances.find((x) => x.id === instanceId);
    if (!item) throw new Error(`未找到账号窗口 '${instanceId}'`);
    const allowed = [
      'name', 'proxy', 'accountLabel', 'userId', 'notes', 'cdpPort',
      'companionExtensions', 'vmId', 'isDefault', 'hasSavedAuth',
      'lastExitIp', 'lastExitLoc', 'pid',
    ];
    let changed = false;
    for (const k of allowed) {
      if (patch[k] !== undefined && item[k] !== patch[k]) {
        item[k] = patch[k];
        changed = true;
      }
    }
    if (changed) {
      this._saveState(state, emitEvent);
    }
    return item;
  }

  async setDefaultAccount(instanceId, { launchWindow = false } = {}) {
    const rec = this.getInstanceRecord(instanceId);
    const state = this._loadState();
    for (const item of state.instances) {
      item.isDefault = item.id === instanceId;
    }
    this._saveState(state, true);

    if (launchWindow) {
      await this.launchInstance(instanceId, { verifyProxy: Boolean(rec.proxy) });
    }
    return { ok: true, defaultId: instanceId, name: rec.name, accountLabel: rec.accountLabel };
  }

  async deleteInstance(instanceId, removeData = true) {
    return this._withInstanceLock(instanceId, async () => {
      const rec = this.getInstanceRecord(instanceId);
      const bridge = await this.getNativeBridgeStatus(rec.cdpPort);
      if ((bridge && bridge.ok) || (await isCdpAlive(rec.cdpPort))) {
        await this._stopInstanceUnlocked(instanceId);
      }
      const state = this._loadState();
      state.instances = state.instances.filter((x) => x.id !== instanceId);
      if (state.instances.length > 0 && !state.instances.some((x) => x.isDefault)) {
        state.instances[0].isDefault = true;
      }
      this._saveState(state);
      if (removeData) {
        const folder = path.join(this.instancesDir, instanceId);
        if (folder.startsWith(this.instancesDir)) {
          fs.rmSync(folder, { recursive: true, force: true });
        }
      }
      return { deleted: instanceId, removedData: removeData };
    });
  }

  // ------------------------- Two-Phase Zero-Conflict Headless Protocol Login (Delegated to protocol-auth.js) -------------------------
  async protocolSendOtp(payload) {
    return this.protocolAuth.sendOtp(payload);
  }

  async protocolConfirmOtp(payload) {
    return this.protocolAuth.confirmOtp(payload);
  }

  async protocolLogin(payload) {
    return this.protocolAuth.smartLogin(payload);
  }

  // ------------------------- Live Status & Native Bridge -------------------------
  async getNativeBridgeStatus(cdpPort) {
    return httpGetLoopbackJson(Number(cdpPort) + 1000, '/status', 1400);
  }

  async nativeAuthAction(instanceId, command = 'status', value = '') {
    const rec = this.getInstanceRecord(instanceId);
    const bridgePort = Number(rec.cdpPort) + 1000;
    if (!command || command === 'status') {
      const st = await httpGetLoopbackJson(bridgePort, '/status', 2000);
      if (!st) throw new Error(`窗口「${rec.name}」未打开或控制通道未就绪`);
      return st;
    }
    const q = `/act?cmd=${encodeURIComponent(command)}&val=${encodeURIComponent(value ?? '')}`;
    const res = await httpGetLoopbackJson(bridgePort, q, 12000);
    if (!res) throw new Error(`窗口「${rec.name}」控制通道未响应`);
    if (command === 'submit_email' && value) {
      this.updateInstance(instanceId, { accountLabel: String(value).trim() });
    }
    return res;
  }

  async listInstances(probeLive = true) {
    const state = this._loadState();
    let stateDirty = false;
    const manualLoginNotices = [];

    const out = await Promise.all(
      state.instances.map(async (item) => {
        const copy = { ...item };
        const wasSavedBefore = Boolean(item.hasSavedAuth);
        const diskSaved = hasPersistedNativeToken(copy.dataDir);
        const [cdpUp, bridge] = await Promise.all([
          isCdpAlive(copy.cdpPort),
          this.getNativeBridgeStatus(copy.cdpPort),
        ]);

        copy.running = Boolean(cdpUp || (bridge && bridge.ok));
        copy.nativeBridge = bridge || null;
        copy.hasSavedAuth = Boolean(diskSaved);
        copy.windowMode = (bridge && bridge.windowMode) || 'hidden';

        if (!copy.running) {
          copy.desktopVisible = false;
          copy.windowMode = 'hidden';
          copy.authState = copy.hasSavedAuth ? 'saved_ready' : 'stopped';
        } else {
          copy.authState = 'welcome_sign_in';
        }

        if (bridge && bridge.ready) {
          copy.desktopVisible = Boolean(bridge.desktopVisible);
          copy.windowMode = bridge.windowMode || (copy.desktopVisible ? 'desktop' : 'hidden');
          copy.windowWidth = Number(bridge.windowWidth) || 1280;
          copy.windowHeight = Number(bridge.windowHeight) || 780;
          const trulyLogged = Boolean(
            (bridge.isLoggedIn || bridge.embedShowsApp || bridge.canUseApp) &&
            !bridge.hasFlow &&
            bridge.diskTokenVerified !== false
          );
          if (trulyLogged) {
            copy.authState = 'signed_in';
            copy.hasSavedAuth = true;

            // Auto-persist manual in-window login email & auth state seamlessly!
            const manualEmail = String(bridge.lastManualEmail || '').trim();
            if (manualEmail && manualEmail.includes('@') && copy.accountLabel !== manualEmail) {
              copy.accountLabel = manualEmail;
              item.accountLabel = manualEmail;
              stateDirty = true;
            }
            if (!wasSavedBefore && bridge.diskTokenVerified) {
              manualLoginNotices.push({
                id: copy.id,
                name: copy.name,
                email: copy.accountLabel || '',
                userId: bridge.userId || copy.userId || '',
              });
            }
          } else {
            copy.authState = 'welcome_sign_in';
            copy.hasSavedAuth = false;
          }
          if (bridge.userId && copy.userId !== bridge.userId) {
            copy.userId = bridge.userId;
            item.userId = bridge.userId;
            stateDirty = true;
          }
        }

        if (item.hasSavedAuth !== copy.hasSavedAuth) {
          item.hasSavedAuth = copy.hasSavedAuth;
          stateDirty = true;
        }

        if (copy.running && probeLive && cdpUp) {
          try {
            const live = await this.getLiveSessionStatus(copy.id);
            if (live.loggedIn && (!bridge || bridge.diskTokenVerified !== false)) {
              copy.authState = 'signed_in';
              copy.hasSavedAuth = true;
              if (!item.hasSavedAuth) {
                item.hasSavedAuth = true;
                stateDirty = true;
              }
            }
            copy.hasComposer = live.hasComposer;
            copy.pageUrl = live.url;
            if (live.vmId && item.vmId !== live.vmId) {
              copy.vmId = live.vmId;
              item.vmId = live.vmId;
              stateDirty = true;
            }
          } catch (err) {
            copy.probeError = err.message;
          }
        }
        copy.localAgentEnabled = this._readEffectiveLocalAgentFlag(copy);
        return copy;
      })
    );

    if (stateDirty) {
      this._saveState(state, true);
      for (const notice of manualLoginNotices) {
        this.recordStructuredLog({
          source: 'ui',
          action: 'ui:manual.window_login',
          category: 'auth',
          ok: true,
          summary: `检测到在实例「${notice.name}」窗口内手动完成了账号登录${notice.email ? ` (${notice.email})` : ''}，已自动保存登录凭证`,
          request: { instanceId: notice.id },
          response: { saved: true, email: notice.email, userId: notice.userId },
        });
      }
    }
    return out;
  }

  // ------------------------- Launch / Stop Muse Desktop (Serialized via Per-Instance Mutex) -------------------------
  async launchInstance(instanceId, opts = {}) {
    return this._withInstanceLock(instanceId, () => this._launchInstanceUnlocked(instanceId, opts));
  }

  async _launchInstanceUnlocked(instanceId, { verifyProxy = true, showDesktopWindow = false } = {}) {
    let rec = this.getInstanceRecord(instanceId);
    if (typeof rec.localAgentEnabled === 'boolean') {
      try {
        this._writeNativeMetaConfigSwitches(rec.dataDir, rec.localAgentEnabled, rec.localAgentPolicy || {});
      } catch {}
    }
    if (rec.proxy && verifyProxy) {
      const chk = await checkProxyExitIpAsync(rec.proxy);
      if (!chk.ok) {
        throw new Error(`[${rec.name}] 代理线路 ${rec.proxy} 无法连通 (${chk.error})，已阻止打开以防泄漏本地 IP`);
      }
      rec = this.updateInstance(instanceId, {
        lastExitIp: chk.ip,
        lastExitLoc: chk.loc,
      });
    }

    // Distinguish between THIS instance already running vs an external program occupying rec.cdpPort!
    const ownBridge = await this.getNativeBridgeStatus(rec.cdpPort);
    if (ownBridge && ownBridge.ok) {
      if (showDesktopWindow) {
        await this.setDesktopWindowVisible(instanceId, true);
      }
      await this._brandWindowTitle(rec);
      this.emit('change');
      return {
        id: rec.id,
        name: rec.name,
        status: 'already_running',
        pid: rec.pid,
        cdpPort: rec.cdpPort,
        bridgePort: rec.cdpPort + 1000,
        exitIp: rec.lastExitIp,
        exitLoc: rec.lastExitLoc,
      };
    }

    // Ensure zero stale orphan Muse.Host process remains bound to this same dataDir before spawning a fresh one
    // (prevents two processes fighting over the same vm_id WebSocket and triggering HTTP 429/502!)
    if (process.platform === 'win32') {
      const escapedDir = rec.dataDir.replace(/'/g, "''");
      try {
        await execFileAsync('powershell.exe', [
          '-NoProfile',
          '-Command',
          `Get-CimInstance Win32_Process -Filter "Name='Muse.Host.exe'" | Where-Object { $_.CommandLine -like '*${escapedDir}*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`,
        ]);
      } catch {}
    }

    // Zero-Hijack Port Conflict Avoidance: if rec.cdpPort or rec.cdpPort+1000 is occupied by an external process, relocate cleanly!
    const cdpFree = await checkPortFree(rec.cdpPort);
    const bridgeFree = await checkPortFree(rec.cdpPort + 1000);
    if (!cdpFree || !bridgeFree) {
      const stateNow = this._loadState();
      const usedSet = new Set(stateNow.instances.map((x) => Number(x.cdpPort)).filter(Boolean));
      usedSet.add(Number(rec.cdpPort));
      const oldPort = rec.cdpPort;
      const newPort = await pickFreePort(BASE_CDP_PORT, usedSet);
      rec = this.updateInstance(instanceId, { cdpPort: newPort });
      this.recordStructuredLog({
        source: 'system',
        action: 'instance:port_avoidance',
        category: 'account',
        ok: true,
        summary: `实例「${rec.name}」原控制端口 ${oldPort} 已被其他程序使用，已自动避让切换至空闲端口 ${newPort}`,
        request: { instanceId, oldPort },
        response: { newCdpPort: newPort, newBridgePort: newPort + 1000 },
      });
    }

    const rt = buildMultiDesktopRuntime(false);
    fs.mkdirSync(rec.dataDir, { recursive: true });
    this._ensureBackgroundVmWakeSwitch(rec.dataDir);

    const args = [
      rt.hostDll,
      '--data-dir', rec.dataDir,
      '--cdp-port', String(rec.cdpPort),
      '--bridge-port', String(rec.cdpPort + 1000),
      '--app-version', (rt.meta && rt.meta.sourceVersion) || '6.39.200.0',
    ];
    if (!showDesktopWindow) {
      args.push('--bg-hidden');
    }
    if (rec.proxy) {
      const localRelayUrl = await sharedRelayPool.resolveEffectiveLocalProxy(rec.proxy);
      args.push('--proxy', localRelayUrl);
    }
    if (rt.windowsAppRuntimeDir) {
      args.push('--war-dir', rt.windowsAppRuntimeDir);
    }

    const pid = await spawnIndependentDesktopProcessAsync(rt.hostExe, args, rt.runtimeDir);
    const deadline = Date.now() + 22000;
    let ready = false;
    while (Date.now() < deadline) {
      await sleep(450);
      if (await isCdpAlive(rec.cdpPort)) {
        ready = true;
        break;
      }
    }
    if (!ready) {
      throw new Error(`[${rec.name}] 客户端已启动 (PID=${pid})，但受控通道 ${rec.cdpPort} 在 22 秒内未就绪`);
    }

    rec = this.updateInstance(instanceId, { pid }, true);
    await sleep(800);
    await this._brandWindowTitle(rec);
    this._nudgeEndoVmWakeNonBlocking(rec.cdpPort).catch(() => {});
    this.emit('change');

    return {
      id: rec.id,
      name: rec.name,
      status: 'launched',
      pid,
      cdpPort: rec.cdpPort,
      bridgePort: rec.cdpPort + 1000,
      proxy: rec.proxy || 'DIRECT',
      exitIp: rec.lastExitIp,
      exitLoc: rec.lastExitLoc,
    };
  }

  async stopInstance(instanceId) {
    return this._withInstanceLock(instanceId, () => this._stopInstanceUnlocked(instanceId));
  }

  async _stopInstanceUnlocked(instanceId) {
    const rec = this.getInstanceRecord(instanceId);
    if (process.platform === 'win32') {
      const escapedDir = rec.dataDir.replace(/'/g, "''");
      try {
        await execFileAsync('powershell.exe', [
          '-NoProfile',
          '-Command',
          `Get-CimInstance Win32_Process | Where-Object { $_.Name -match 'Muse\\.Host|Muse\\.Root' -and $_.CommandLine -like '*${escapedDir}*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`,
        ]);
      } catch {}
      if (rec.pid) {
        try { process.kill(rec.pid); } catch {}
      }
    }
    await sleep(500);
    this._embedAppliedCache.delete(instanceId);
    this.updateInstance(instanceId, { pid: null }, true);
    this.emit('change');
    return { id: instanceId, stopped: !(await isCdpAlive(rec.cdpPort)) };
  }

  async getLiveSessionStatus(instanceId) {
    const rec = this.getInstanceRecord(instanceId);
    const [cdpUp, bridge] = await Promise.all([
      isCdpAlive(rec.cdpPort),
      this.getNativeBridgeStatus(rec.cdpPort),
    ]);
    if (!cdpUp && !bridge) {
      return { id: instanceId, running: false, loggedIn: false, hasSavedAuth: hasPersistedNativeToken(rec.dataDir) };
    }
    const target = cdpUp ? await findPrimaryWebViewTarget(rec.cdpPort) : null;
    const url = String((target && target.url) || '');
    if (!target || !target.webSocketDebuggerUrl || url === 'about:blank' || !url.includes('muse.ai')) {
      return {
        id: instanceId,
        running: true,
        loggedIn: Boolean(bridge && (bridge.isLoggedIn || bridge.embedShowsApp || bridge.canUseApp)),
        hasComposer: false,
        url,
        nativeBridge: bridge || null,
      };
    }

    const probe = await evalJs(
      target.webSocketDebuggerUrl,
      `(async () => {
        let sess = {};
        try {
          const r = await fetch('/api/session?vm_state=live', { credentials: 'include' });
          sess = await r.json();
        } catch (e) { sess = { error: String(e) }; }
        const composer = Array.from(document.querySelectorAll('textarea, [contenteditable="true"][role="textbox"], [contenteditable="true"]'))
          .find(e => {
            if (e.disabled) return false;
            const st = getComputedStyle(e);
            if (st.visibility === 'hidden' || st.display === 'none') return false;
            const r = e.getBoundingClientRect();
            return r.width >= 40 && r.height >= 12;
          });
        const stopBtn = Array.from(document.querySelectorAll('button, [role="button"]')).find(b => {
          const al = (b.getAttribute('aria-label') || b.title || b.innerText || '').trim().toLowerCase();
          return !b.disabled && (al === 'stop' || al === '停止' || al === '停止任务' || al === 'stop task' || al.includes('stop generating') || al.includes('停止生成'));
        });
        return {
          url: location.href,
          title: document.title,
          hasComposer: !!composer,
          isGenerating: !!stopBtn,
          sess
        };
      })()`
    );

    const sess = (probe && probe.sess) || {};
    const vmId = String(sess.vm_id || '');
    const loggedIn = Boolean(
      (bridge && bridge.isLoggedIn) ||
      (probe && probe.hasComposer) ||
      sess.status === 'assigned'
    );
    return {
      id: instanceId,
      name: rec.name,
      running: true,
      loggedIn,
      hasComposer: Boolean(probe && probe.hasComposer),
      isGenerating: Boolean(probe && probe.isGenerating),
      vmId,
      vmStatus: String(sess.status || ''),
      vmState: String(sess.vm_state || ''),
      proxy: rec.proxy || 'DIRECT',
      exitIp: rec.lastExitIp,
      exitLoc: rec.lastExitLoc,
      url: (probe && probe.url) || url,
      nativeBridge: bridge || null,
    };
  }

  // ------------------------- Backward-Compatible Snapshot Helpers -------------------------
  listSnapshots() {
    return this._loadState().snapshots;
  }

  async saveSnapshotFromInstance(instanceId, { label, email = '', notes = '' }) {
    const rec = this.getInstanceRecord(instanceId);
    const wasRunning = await isCdpAlive(rec.cdpPort);
    if (wasRunning) {
      await this.stopInstance(instanceId);
      await sleep(600);
    }

    const snapId = `snap-${Date.now().toString(36)}`;
    const snapPath = path.join(this.snapshotsDir, snapId);
    copyDirSync(rec.dataDir, snapPath);

    const state = this._loadState();
    const snapRec = {
      id: snapId,
      label: (label || rec.accountLabel || rec.name).trim(),
      email: (email || rec.accountLabel || '').trim(),
      vmId: rec.vmId || '',
      sourceInstanceId: instanceId,
      path: snapPath,
      notes,
      createdAt: new Date().toISOString(),
    };
    state.snapshots.push(snapRec);
    this._saveState(state);

    if (wasRunning) {
      await this.launchInstance(instanceId, { verifyProxy: false });
    }
    return snapRec;
  }

  async applySnapshotToInstance(snapshotId, instanceId, { autoRelaunch = true } = {}) {
    const state = this._loadState();
    const snap = state.snapshots.find((s) => s.id === snapshotId);
    if (!snap || !fs.existsSync(snap.path)) {
      throw new Error(`未找到账号备份 '${snapshotId}'`);
    }
    const rec = this.getInstanceRecord(instanceId);
    const wasRunning = await isCdpAlive(rec.cdpPort);
    if (wasRunning) {
      await this.stopInstance(instanceId);
      await sleep(600);
    }

    fs.rmSync(rec.dataDir, { recursive: true, force: true });
    copyDirSync(snap.path, rec.dataDir);
    this.updateInstance(instanceId, {
      accountLabel: snap.email || snap.label,
      vmId: snap.vmId || '',
      hasSavedAuth: hasPersistedNativeToken(rec.dataDir),
    });

    if (autoRelaunch || wasRunning) {
      await this.launchInstance(instanceId, { verifyProxy: Boolean(rec.proxy) });
    }
    return { applied: snapshotId, instanceId, label: snap.label };
  }

  deleteSnapshot(snapshotId) {
    const state = this._loadState();
    const snap = state.snapshots.find((s) => s.id === snapshotId);
    if (snap && snap.path && snap.path.startsWith(this.snapshotsDir)) {
      fs.rmSync(snap.path, { recursive: true, force: true });
    }
    state.snapshots = state.snapshots.filter((s) => s.id !== snapshotId);
    this._saveState(state);
    return { deleted: snapshotId };
  }

  // ------------------------- Win32 Window Title, Focus & Tiling -------------------------
  async _brandWindowTitle(rec) {
    if (process.platform !== 'win32') return;
    const ipPart = rec.lastExitIp ? ` · ${rec.lastExitIp} (${rec.lastExitLoc || '?'})` : '';
    const acctPart = rec.accountLabel ? ` · ${rec.accountLabel}` : '';
    const title = `Muse [${rec.name}]${ipPart}${acctPart}`;
    const ps = `
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class WinTitleHelper {
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    public static extern bool SetWindowTextW(IntPtr hWnd, string lpString);
}
"@
$pids = @(Get-CimInstance Win32_Process | Where-Object { $_.Name -match 'Muse\\.Host|Muse\\.Root' -and $_.CommandLine -like "*$($env:MC_DIR)*" } | Select-Object -ExpandProperty ProcessId)
foreach ($id in $pids) {
    $p = Get-Process -Id $id -ErrorAction SilentlyContinue
    if ($p -and $p.MainWindowHandle -ne 0) {
        [WinTitleHelper]::SetWindowTextW($p.MainWindowHandle, $env:MC_TITLE) | Out-Null
    }
}
`;
    try {
      await execFileAsync('powershell.exe', ['-NoProfile', '-Command', ps], {
        env: { ...process.env, MC_DIR: rec.dataDir, MC_TITLE: title },
      });
    } catch {}
  }

  async setDesktopWindowVisible(instanceId, visible = true, width = 1280, height = 800) {
    const rec = this.getInstanceRecord(instanceId);
    const bridgePort = Number(rec.cdpPort) + 1000;
    const cmd = visible ? 'show' : 'hide';
    const res = await httpGetLoopbackJson(bridgePort, `/win?cmd=${cmd}&w=${width}&h=${height}`, 3000);
    this._embedAppliedCache.set(instanceId, { mode: visible ? 'desktop' : 'hidden', sig: '' });
    if (visible) {
      await this._brandWindowTitle(rec);
    }
    this.emit('change');
    return { id: instanceId, desktopVisible: Boolean(visible), bridge: res };
  }

  /**
   * Serialized Latest-Wins Native Borderless Owner Embedding State Machine (`syncEmbeddedWindows`).
   * - Guarantees strict FIFO/latest-wins serialization so a slower `/win?cmd=hide` can NEVER race and overwrite a newer `/win?cmd=embed`!
   * - Verifies real sub-millisecond `/status` `windowMode === 'embedded'` so stale cache can NEVER leave a black slot!
   */
  async syncEmbeddedWindows(parentHwndStr, slots = [], force = false) {
    if (process.platform !== 'win32' || !parentHwndStr) return { embedded: 0 };
    this._latestEmbedTarget = {
      parentHwndStr,
      slots: Array.isArray(slots) ? slots : [],
      force: Boolean(force || (this._latestEmbedTarget && this._latestEmbedTarget.force)),
    };
    if (this._embedLoopPromise) {
      return this._embedLoopPromise;
    }
    this._embedLoopPromise = (async () => {
      let lastRes = { embedded: 0 };
      while (this._latestEmbedTarget) {
        const job = this._latestEmbedTarget;
        this._latestEmbedTarget = null;
        lastRes = await this._applyEmbeddedWindowsSerial(job.parentHwndStr, job.slots, job.force);
      }
      return lastRes;
    })().finally(() => {
      this._embedLoopPromise = null;
    });
    return this._embedLoopPromise;
  }

  async _applyEmbeddedWindowsSerial(parentHwndStr, slots = [], force = false) {
    const slotMap = new Map();
    for (const s of Array.isArray(slots) ? slots : []) {
      if (s && s.instanceId && s.w > 40 && s.h > 40) {
        slotMap.set(s.instanceId, s);
      }
    }

    const all = this._loadState().instances;
    // Step 1: First detach & hide any previously embedded instances that are NOT in the new target slots!
    const toHide = all.filter((rec) => !slotMap.has(rec.id));
    await Promise.all(
      toHide.map(async (rec) => {
        const prev = this._embedAppliedCache.get(rec.id);
        const bridgePort = Number(rec.cdpPort) + 1000;
        if (force || (prev && prev.mode === 'embedded')) {
          await httpGetLoopbackJson(bridgePort, '/win?cmd=hide', 1500);
          this._embedAppliedCache.set(rec.id, { mode: 'hidden', sig: '', pid: rec.pid || 0 });
        } else {
          // Sub-ms safety check: if actual host is still embedded despite cache, hide it cleanly!
          const st = await httpGetLoopbackJson(bridgePort, '/status', 450);
          if (st && st.windowMode === 'embedded') {
            await httpGetLoopbackJson(bridgePort, '/win?cmd=hide', 1500);
            this._embedAppliedCache.set(rec.id, { mode: 'hidden', sig: '', pid: rec.pid || 0 });
          }
        }
      })
    );

    // Step 2: Mount & promote all target embedded instances cleanly on top of parentHwnd!
    const toEmbed = all.filter((rec) => slotMap.has(rec.id));
    await Promise.all(
      toEmbed.map(async (rec) => {
        const bridgePort = Number(rec.cdpPort) + 1000;
        const slot = slotMap.get(rec.id);
        const prev = this._embedAppliedCache.get(rec.id);
        const rx = Math.round(slot.x);
        const ry = Math.round(slot.y);
        const rw = Math.round(slot.w);
        const rh = Math.round(slot.h);
        const relVal = slot.rel ? 1 : 0;
        const curPid = Number(rec.pid) || 0;
        const sig = `${curPid}|${parentHwndStr}|${rx},${ry},${rw},${rh}|${relVal}`;

        // Verify live ~0.8ms bridge status so we NEVER trust a stale cache if window fell out of embedded mode!
        const liveSt = await httpGetLoopbackJson(bridgePort, '/status', 500);
        if (!liveSt || !liveSt.ok || liveSt.ready === false) {
          this._embedAppliedCache.delete(rec.id);
          return;
        }
        const actuallyEmbedded = liveSt.windowMode === 'embedded';

        if (!force && actuallyEmbedded && prev && prev.mode === 'embedded' && prev.sig === sig) {
          return;
        }
        const relFlag = relVal ? '&rel=1' : '';
        const needFullMount = Boolean(force || !actuallyEmbedded || !prev || prev.mode !== 'embedded' || prev.pid !== curPid);
        const forceFlag = needFullMount ? '&force=1' : '';
        const q = `/win?cmd=embed&parent=${encodeURIComponent(parentHwndStr)}&x=${rx}&y=${ry}&w=${rw}&h=${rh}${relFlag}${forceFlag}`;
        const res = await httpGetLoopbackJson(bridgePort, q, 2200);
        if (res && res.ok && res.ready !== false && res.windowMode === 'embedded') {
          this._embedAppliedCache.set(rec.id, { mode: 'embedded', sig, pid: curPid });
        } else {
          this._embedAppliedCache.delete(rec.id);
        }
      })
    );
    return { embedded: slotMap.size };
  }

  async detachAllEmbedded() {
    if (process.platform !== 'win32') return;
    const all = this._loadState().instances;
    await Promise.all(
      all.map(async (rec) => {
        const prev = this._embedAppliedCache.get(rec.id);
        const bridgePort = Number(rec.cdpPort) + 1000;
        if (prev && prev.mode === 'embedded') {
          await httpGetLoopbackJson(bridgePort, '/win?cmd=hide', 1000);
          this._embedAppliedCache.set(rec.id, { mode: 'hidden', sig: '' });
        } else {
          const st = await httpGetLoopbackJson(bridgePort, '/status', 600);
          if (st && st.windowMode === 'embedded') {
            await httpGetLoopbackJson(bridgePort, '/win?cmd=hide', 1000);
            this._embedAppliedCache.set(rec.id, { mode: 'hidden', sig: '' });
          }
        }
      })
    );
  }

  async hideAllToBackground() {
    const running = (await this.listInstances(false)).filter((x) => x.running);
    await Promise.all(running.map((r) => this.setDesktopWindowVisible(r.id, false, 1280, 760)));
    this.emit('change');
    return { ok: true, hiddenCount: running.length };
  }

  async focusWindow(instanceId) {
    const rec = this.getInstanceRecord(instanceId);
    const bridgePort = Number(rec.cdpPort) + 1000;
    const res = await httpGetLoopbackJson(bridgePort, '/win?cmd=focus&w=1280&h=800', 3000);
    this._embedAppliedCache.set(instanceId, { mode: 'desktop', sig: '' });
    await this._brandWindowTitle(rec);
    this.emit('change');
    return { id: instanceId, desktopVisible: true, focused: true, bridge: res };
  }

  async tileWindows(layout = 'side_by_side') {
    if (process.platform !== 'win32') return { ok: false, reason: 'Windows only' };
    const running = (await this.listInstances(false)).filter((x) => x.running);
    if (!running.length) return { ok: true, tiled: 0 };

    // Restore taskbar style before tiling on desktop
    await Promise.all(running.map((r) => this.setDesktopWindowVisible(r.id, true, 1280, 780)));

    const dirsJson = JSON.stringify(running.map((r) => r.dataDir));
    const ps = `
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class WinTileHelper {
    [DllImport("shcore.dll")] public static extern int SetProcessDpiAwareness(int value);
    [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
    [DllImport("user32.dll")] public static extern int GetSystemMetrics(int nIndex);
    [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
    [DllImport("user32.dll")] public static extern bool MoveWindow(IntPtr hWnd, int X, int Y, int nWidth, int nHeight, bool bRepaint);
}
"@
try { [WinTileHelper]::SetProcessDpiAwareness(2) | Out-Null } catch {}
try { [WinTileHelper]::SetProcessDPIAware() | Out-Null } catch {}
$dirs = $env:MC_DIRS | ConvertFrom-Json
$allProcs = Get-CimInstance Win32_Process | Where-Object { $_.Name -match 'Muse\\.Host|Muse\\.Root' }
$hwnds = New-Object System.Collections.Generic.List[IntPtr]
foreach ($d in $dirs) {
    $hit = $allProcs | Where-Object { $_.CommandLine -like "*$d*" } | Select-Object -First 1
    if ($hit) {
        $gp = Get-Process -Id $hit.ProcessId -ErrorAction SilentlyContinue
        if ($gp -and $gp.MainWindowHandle -ne 0) {
            $hwnds.Add($gp.MainWindowHandle)
        }
    }
}
$n = $hwnds.Count
if ($n -gt 0) {
    $sw = [WinTileHelper]::GetSystemMetrics(0)
    $sh = [WinTileHelper]::GetSystemMetrics(1) - 48
    $cols = if ($env:MC_LAYOUT -eq 'side_by_side' -and $n -le 3) { $n } elseif ($n -gt 1) { 2 } else { 1 }
    $rows = [Math]::Ceiling($n / [double]$cols)
    $cw = [int]($sw / $cols)
    $ch = [int]($sh / $rows)
    for ($i = 0; $i -lt $n; $i++) {
        $c = $i % $cols
        $r = [int][Math]::Floor($i / $cols)
        [WinTileHelper]::ShowWindow($hwnds[$i], 9) | Out-Null
        [WinTileHelper]::MoveWindow($hwnds[$i], $c * $cw, $r * $ch, $cw, $ch, $true) | Out-Null
    }
}
Write-Output $n
`;
    const cnt =
      Number(
        (
          await execFileAsync('powershell.exe', ['-NoProfile', '-Command', ps], {
            env: { ...process.env, MC_DIRS: dirsJson, MC_LAYOUT: layout },
          })
        ).trim()
      ) || 0;
    await Promise.all(running.map((r) => this._brandWindowTitle(r)));
    return { ok: true, tiled: cnt, layout };
  }

  // ------------------------- Native Local Computer & File Agent Permissions -------------------------
  _ensureBackgroundVmWakeSwitch(dataDir) {
    try {
      const authDir = path.join(dataDir, 'auth');
      fs.mkdirSync(authDir, { recursive: true });
      const swPath = path.join(authDir, 'metaconfig-switches.json');
      let doc = { UserId: '', Values: {} };
      if (fs.existsSync(swPath)) {
        const parsed = JSON.parse(fs.readFileSync(swPath, 'utf8'));
        if (parsed && typeof parsed === 'object') {
          doc = parsed;
          if (!doc.Values || typeof doc.Values !== 'object') doc.Values = {};
        }
      }
      let changed = false;
      for (const key of ['hatch_desktop:presence_requires_muse_engagement', 'hatch_web:presence_requires_recent_input']) {
        const cur = doc.Values[key];
        if (!cur || cur.BoolValue !== false) {
          doc.Values[key] = {
            Name: key,
            BoolValue: false,
            IntValue: null,
            DoubleValue: null,
            StringValue: null,
            LoggingId: (cur && cur.LoggingId) ?? null,
          };
          changed = true;
        }
      }
      if (changed || !fs.existsSync(swPath)) {
        fs.writeFileSync(swPath, JSON.stringify(doc), 'utf8');
      }
    } catch {}
  }

  async _nudgeEndoVmWakeNonBlocking(cdpPort) {
    for (let i = 0; i < 6; i++) {
      await sleep(1200);
      if (!(await isCdpAlive(cdpPort))) return;
      const target = await findPrimaryWebViewTarget(cdpPort);
      if (!target || !target.webSocketDebuggerUrl || !String(target.url || '').includes('muse.ai')) continue;
      const ok = await evalJs(
        target.webSocketDebuggerUrl,
        `(() => {
          const eh = window.endoHatch;
          if (!eh) return false;
          try { if (typeof eh.setAutomaticVmWakeAllowed === 'function') eh.setAutomaticVmWakeAllowed(true); } catch {}
          try { if (typeof eh.setEngagement === 'function') eh.setEngagement(true); } catch {}
          try { if (typeof eh.setPresence === 'function') eh.setPresence('active'); } catch {}
          try { if (typeof eh.ensureLiveConnection === 'function') eh.ensureLiveConnection(); } catch {}
          return true;
        })()`,
        false,
        2500
      ).catch(() => false);
      if (ok) return;
    }
  }

  _readEffectiveLocalAgentFlag(rec) {
    if (rec && typeof rec.localAgentEnabled === 'boolean') {
      return rec.localAgentEnabled;
    }
    try {
      const swFile = path.join(rec.dataDir, 'auth', 'metaconfig-switches.json');
      if (fs.existsSync(swFile)) {
        const j = JSON.parse(fs.readFileSync(swFile, 'utf8'));
        const v = j && j.Values;
        if (v) {
          const cua = v['hatch_windows:enable_computer_control']?.BoolValue === true;
          const ungated = v['hatch_desktop:presence_requires_muse_engagement']?.BoolValue === false;
          return Boolean(cua && ungated);
        }
      }
    } catch {}
    return false;
  }

  _writeNativeMetaConfigSwitches(dataDir, enabled, policy = {}) {
    const authDir = path.join(dataDir, 'auth');
    fs.mkdirSync(authDir, { recursive: true });
    const swPath = path.join(authDir, 'metaconfig-switches.json');
    let doc = { UserId: '', Values: {} };
    if (fs.existsSync(swPath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(swPath, 'utf8'));
        if (parsed && typeof parsed === 'object') {
          doc = parsed;
          if (!doc.Values || typeof doc.Values !== 'object') doc.Values = {};
        }
      } catch {}
    }

    const allowComputer = enabled && policy.computerControl !== false;
    const allowRead = enabled && policy.filesRead !== false;
    const allowWrite = enabled && policy.filesWrite !== false;

    const setBool = (key, val) => {
      const existing = doc.Values[key] && typeof doc.Values[key] === 'object' ? doc.Values[key] : {};
      doc.Values[key] = {
        Name: key,
        BoolValue: Boolean(val),
        IntValue: null,
        DoubleValue: null,
        StringValue: null,
        LoggingId: existing.LoggingId ?? null,
      };
    };

    setBool('hatch_windows:node_enabled', enabled);
    setBool('hatch_windows:enable_computer_control', allowComputer);
    setBool('hatch_windows:enable_window_list', allowComputer);
    setBool('hatch_windows:endo_enable_screen_recording', allowComputer);
    setBool('hatch_windows:enable_files_read', allowRead);
    setBool('hatch_windows:enable_files_write', allowWrite);
    setBool('hatch_windows:enable_contained_files', true);
    setBool('hatch_windows:endo_block_files_commands', !enabled);
    // Disable foreground-only engagement gating when Local Agent Mode is ON so embedded/background MCP tasks keep local Node awake!
    setBool('hatch_desktop:presence_requires_muse_engagement', !enabled);
    setBool('hatch_web:presence_requires_recent_input', !enabled);

    fs.writeFileSync(swPath, JSON.stringify(doc), 'utf8');
    return {
      enabled: Boolean(enabled),
      computerControl: allowComputer,
      filesRead: allowRead,
      filesWrite: allowWrite,
      scripts: Boolean(enabled && policy.scripts !== false),
      switchesPath: swPath,
    };
  }

  getLocalAgentPermissions(instanceId) {
    const rec = this.getInstanceRecord(instanceId);
    const enabled = this._readEffectiveLocalAgentFlag(rec);
    const pol = rec.localAgentPolicy || {};
    return {
      ok: true,
      id: rec.id,
      name: rec.name,
      enabled,
      computerControl: enabled && pol.computerControl !== false,
      filesRead: enabled && pol.filesRead !== false,
      filesWrite: enabled && pol.filesWrite !== false,
      scripts: enabled && pol.scripts !== false,
    };
  }

  async setLocalAgentPermissions(
    instanceId,
    { enabled = true, computerControl = true, filesRead = true, filesWrite = true, scripts = true } = {}
  ) {
    const on = Boolean(enabled);
    const policy = {
      computerControl: Boolean(computerControl),
      filesRead: Boolean(filesRead),
      filesWrite: Boolean(filesWrite),
      scripts: Boolean(scripts),
    };
    const rec = this.updateInstance(instanceId, {
      localAgentEnabled: on,
      localAgentPolicy: policy,
    });

    const persisted = this._writeNativeMetaConfigSwitches(rec.dataDir, on, policy);

    let liveApplied = false;
    if (await isCdpAlive(rec.cdpPort)) {
      try {
        const target = await findPrimaryWebViewTarget(rec.cdpPort);
        if (target && target.webSocketDebuggerUrl && String(target.url || '').includes('muse.ai')) {
          liveApplied = await evalJs(
            target.webSocketDebuggerUrl,
            `(() => {
              const eh = window.endoHatch;
              if (!eh) return false;
              const on = ${JSON.stringify(on)};
              const pol = ${JSON.stringify(policy)};
              try { if (typeof eh.setAutomaticVmWakeAllowed === 'function') eh.setAutomaticVmWakeAllowed(on); } catch {}
              try { if (typeof eh.setEngagement === 'function') eh.setEngagement(on); } catch {}
              try { if (typeof eh.setPresence === 'function') eh.setPresence(on ? 'active' : 'inactive'); } catch {}
              try {
                if (typeof eh.setFileSystemAccessSettings === 'function') {
                  eh.setFileSystemAccessSettings({ enabled: on && (pol.filesRead || pol.filesWrite), read: on && pol.filesRead, write: on && pol.filesWrite });
                }
              } catch {}
              try {
                if (typeof eh.setScriptAccessSettings === 'function') {
                  eh.setScriptAccessSettings({ enabled: on && pol.scripts });
                }
              } catch {}
              try {
                if (typeof eh.setCuaSettings === 'function') {
                  eh.setCuaSettings({ enabled: on && pol.computerControl });
                }
              } catch {}
              try { if (on && typeof eh.ensureLiveConnection === 'function') eh.ensureLiveConnection(); } catch {}
              return true;
            })()`,
            false,
            3000
          ).catch(() => false);
        }
      } catch {}
    }

    this.emit('change');
    return {
      ok: true,
      id: rec.id,
      name: rec.name,
      enabled: on,
      policy: persisted,
      livePushedToRunningWindow: Boolean(liveApplied),
      note: on
        ? '已开启该实例的本地电脑操控、本地文件读写与脚本 Agent 权限（已实时推送至运行窗口并写入原生配置）。'
        : '已关闭该实例的本地电脑权限，恢复为纯云端沙箱隔离模式。',
    };
  }
}

module.exports = {
  InstanceManager,
  checkProxyExitIp,
  checkProxyExitIpAsync,
  hasPersistedNativeToken,
};
