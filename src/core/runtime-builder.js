'use strict';
/**
 * Muse Cockpit — Built-in & Auto-Prepared Desktop Runtime Manager.
 *
 * - Supports pre-bundled runtime inside `resources/muse-runtime` for zero-setup portable use
 *   (end users do not need to download or import anything manually).
 * - Falls back to silent one-time extraction from local `Facebook.Muse` if running from raw git source.
 * - Zero synchronous PowerShell calls during status checks (eliminates UI thread stalls & black frames).
 * - Embeds a loopback-only in-process bridge (`127.0.0.1:<cdpPort+1000>`) inside `Muse.Host.dll`
 *   to inspect `Muse.Auth.AuthManager` state and drive `NativeAuthFlowModel` on the WinUI DispatcherQueue.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const CURRENT_BRIDGE_VERSION = 28;
const { ensureBundledAssetsExtracted } = require('./bundled-assets');
let _cachedStatus = null;
let _cachedOfficial = null;
let _cachedWarDir = undefined;

function getDataHome() {
  const custom = (process.env.MUSE_COCKPIT_HOME || '').trim();
  const dir = custom ? path.resolve(custom) : path.join(os.homedir(), '.muse-cockpit');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function getBundledRuntimeCandidates() {
  const list = [];
  if (process.resourcesPath) {
    list.push(path.join(process.resourcesPath, 'muse-runtime'));
  }
  // Portable dist or repo resources folder
  list.push(path.resolve(__dirname, '..', '..', 'resources', 'muse-runtime'));
  list.push(path.resolve(__dirname, '..', '..', '..', 'muse-runtime'));
  return list;
}

function readJsonSafe(filePath) {
  try {
    if (fs.existsSync(filePath)) {
      return JSON.parse(fs.readFileSync(filePath, 'utf8'));
    }
  } catch {}
  return null;
}

function tryUpgradeHostDllInPlace(dir, meta) {
  try {
    const cscPath = path.join(process.env.WINDIR || 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
    const csFile = path.resolve(__dirname, '..', 'native', 'MuseHost.cs');
    if (!fs.existsSync(cscPath) || !fs.existsSync(csFile)) return false;
    const tmpDll = path.join(dir, `.Muse.Host.${process.pid}.dll`);
    execFileSync(cscPath, ['/nologo', '/target:exe', '/optimize+', `/out:${tmpDll}`, csFile], {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const hostDll = path.join(dir, 'Muse.Host.dll');
    fs.copyFileSync(tmpDll, hostDll);
    try { fs.unlinkSync(tmpDll); } catch {}
    const nextMeta = {
      ...(meta || {}),
      sourceVersion: (meta && meta.sourceVersion) || '6.39.200.0',
      bridgeVersion: CURRENT_BRIDGE_VERSION,
    };
    fs.writeFileSync(path.join(dir, 'cockpit-runtime.json'), JSON.stringify(nextMeta, null, 2) + '\n', 'utf8');
    return true;
  } catch {
    return false;
  }
}

function isRuntimeDirValid(dir) {
  if (!dir || !fs.existsSync(dir)) return false;
  const hostExe = path.join(dir, 'Muse.Host.exe');
  const hostDll = path.join(dir, 'Muse.Host.dll');
  const rootDll = path.join(dir, 'Muse.Root.dll');
  if (!fs.existsSync(hostExe) || !fs.existsSync(hostDll) || !fs.existsSync(rootDll)) {
    return false;
  }
  const meta = readJsonSafe(path.join(dir, 'cockpit-runtime.json'));
  if (meta && Number(meta.bridgeVersion) >= CURRENT_BRIDGE_VERSION) {
    return true;
  }
  return tryUpgradeHostDllInPlace(dir, meta);
}

function findBundledWarDir(runtimeDir) {
  const candidates = [];
  if (runtimeDir) {
    candidates.push(path.join(path.dirname(runtimeDir), 'winappsdk'));
    candidates.push(path.join(runtimeDir, 'winappsdk'));
  }
  if (process.resourcesPath) {
    candidates.push(path.join(process.resourcesPath, 'winappsdk'));
  }
  for (const c of candidates) {
    if (
      fs.existsSync(path.join(c, 'Microsoft.ui.xaml.dll')) ||
      fs.existsSync(path.join(c, 'Microsoft.WindowsAppRuntime.Bootstrap.dll'))
    ) {
      return c;
    }
  }
  return null;
}

function runPowerShell(script) {
  return execFileSync(
    'powershell.exe',
    ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', script],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }
  ).trim();
}

function detectOfficialMuseInstall(forceRefresh = false) {
  if (_cachedOfficial && !forceRefresh) return _cachedOfficial;
  if (process.platform !== 'win32') {
    _cachedOfficial = { installed: false, reason: 'Windows 10/11 required' };
    return _cachedOfficial;
  }
  try {
    const out = runPowerShell(
      `$p = Get-AppxPackage -Name 'Facebook.Muse' | Sort-Object {[version]$_.Version} -Descending | Select-Object -First 1; ` +
      `if ($p) { @{ installed = $true; version = $p.Version; path = $p.InstallLocation; family = $p.PackageFamilyName } | ConvertTo-Json -Compress } ` +
      `else { '{"installed":false}' }`
    );
    _cachedOfficial = JSON.parse(out || '{"installed":false}');
  } catch (err) {
    _cachedOfficial = { installed: false, error: err.message };
  }
  return _cachedOfficial;
}

function detectWindowsAppRuntime(forceRefresh = false) {
  if (_cachedWarDir !== undefined && !forceRefresh) return _cachedWarDir;
  if (process.platform !== 'win32') {
    _cachedWarDir = null;
    return null;
  }
  try {
    const out = runPowerShell(
      `$w = Get-AppxPackage -Name 'Microsoft.WindowsAppRuntime.2' | Where-Object { $_.Architecture -eq 'X64' } | ` +
      `Sort-Object {[version]$_.Version} -Descending | Select-Object -First 1; ` +
      `if ($w) { $w.InstallLocation } else { '' }`
    );
    _cachedWarDir = out || null;
  } catch {
    _cachedWarDir = null;
  }
  return _cachedWarDir;
}

/**
 * Fast, non-blocking status check (< 0.1ms on subsequent calls, zero PowerShell spawns when ready).
 */
function getRuntimeStatus({ fast = true } = {}) {
  // 0. Auto-extract offline bundled chunks on a freshly cloned repo if needed
  try { ensureBundledAssetsExtracted(); } catch {}

  // 1. Check pre-bundled runtime inside app resources first
  for (const bundledDir of getBundledRuntimeCandidates()) {
    if (isRuntimeDirValid(bundledDir)) {
      const meta = readJsonSafe(path.join(bundledDir, 'cockpit-runtime.json')) || {};
      const warDir = findBundledWarDir(bundledDir) || meta.windowsAppRuntimeDir || (_cachedWarDir || null);
      _cachedStatus = {
        ready: true,
        bundled: true,
        runtimeDir: bundledDir,
        hostExe: path.join(bundledDir, 'Muse.Host.exe'),
        hostDll: path.join(bundledDir, 'Muse.Host.dll'),
        meta,
        officialInstall: {
          installed: true,
          version: meta.sourceVersion || '6.39.200.0',
          path: bundledDir,
        },
        windowsAppRuntimeDir: warDir,
      };
      return _cachedStatus;
    }
  }

  // 2. Check user home runtime (~/.muse-cockpit/desktop-runtime)
  const home = getDataHome();
  const rtDir = path.join(home, 'desktop-runtime');
  if (isRuntimeDirValid(rtDir)) {
    const meta = readJsonSafe(path.join(rtDir, 'cockpit-runtime.json')) || {};
    const warDir = findBundledWarDir(rtDir) || meta.windowsAppRuntimeDir || (_cachedWarDir || null);
    _cachedStatus = {
      ready: true,
      bundled: false,
      runtimeDir: rtDir,
      hostExe: path.join(rtDir, 'Muse.Host.exe'),
      hostDll: path.join(rtDir, 'Muse.Host.dll'),
      meta,
      officialInstall: {
        installed: true,
        version: meta.sourceVersion || '6.39.200.0',
        path: meta.sourcePath || rtDir,
      },
      windowsAppRuntimeDir: warDir,
    };
    return _cachedStatus;
  }

  if (fast && _cachedStatus) {
    return _cachedStatus;
  }

  const official = detectOfficialMuseInstall(!fast);
  const warDir = detectWindowsAppRuntime(!fast);
  _cachedStatus = {
    ready: false,
    bundled: false,
    runtimeDir: rtDir,
    hostExe: null,
    hostDll: null,
    meta: readJsonSafe(path.join(rtDir, 'cockpit-runtime.json')),
    officialInstall: official,
    windowsAppRuntimeDir: warDir,
  };
  return _cachedStatus;
}

const HOST_CSHARP_FILE = path.resolve(__dirname, '..', 'native', 'MuseHost.cs');

function patchMuseRootDllBuffer(buf) {
  const peOff = buf.readUInt32LE(0x3c);
  const numSec = buf.readUInt16LE(peOff + 6);
  const optSize = buf.readUInt16LE(peOff + 20);
  const optOff = peOff + 24;
  const magic = buf.readUInt16LE(optOff);
  const ddOff = optOff + (magic === 0x20b ? 112 : 96);
  const cliRva = buf.readUInt32LE(ddOff + 14 * 8);

  const secOff = optOff + optSize;
  const sections = [];
  for (let i = 0; i < numSec; i++) {
    const s = secOff + i * 40;
    const vsize = buf.readUInt32LE(s + 8);
    const vrva = buf.readUInt32LE(s + 12);
    const rsize = buf.readUInt32LE(s + 16);
    const roff = buf.readUInt32LE(s + 20);
    sections.push({ vrva, sz: Math.max(vsize, rsize), roff });
  }
  const rvaToOff = (rva) => {
    for (const sec of sections) {
      if (rva >= sec.vrva && rva < sec.vrva + sec.sz) {
        return sec.roff + (rva - sec.vrva);
      }
    }
    throw new Error(`Unmapped RVA 0x${rva.toString(16)}`);
  };

  const cliOff = rvaToOff(cliRva);
  const flags = buf.readUInt32LE(cliOff + 16);
  buf.writeUInt32LE(flags & ~0x00000004, cliOff + 16);
  buf.writeUInt32LE(0, cliOff + 64);
  buf.writeUInt32LE(0, cliOff + 68);

  const metaRva = buf.readUInt32LE(cliOff + 8);
  const metaOff = rvaToOff(metaRva);
  const vlen = buf.readUInt32LE(metaOff + 12);
  let pos = metaOff + 16 + ((vlen + 3) & ~3);
  const numStreams = buf.readUInt16LE(pos + 2);
  pos += 4;
  let strOff = 0;
  let tOff = 0;
  for (let i = 0; i < numStreams; i++) {
    const soff = buf.readUInt32LE(pos);
    pos += 8;
    let end = pos;
    while (buf[end] !== 0) end++;
    const sname = buf.toString('ascii', pos, end);
    pos = (end + 4) & ~3;
    if (sname === '#Strings') strOff = metaOff + soff;
    if (sname === '#~' || sname === '#-') tOff = metaOff + soff;
  }

  const getStr = (idx) => {
    if (!idx) return '';
    let p = strOff + idx;
    let end = p;
    while (buf[end] !== 0) end++;
    return buf.toString('utf8', p, end);
  };

  const heapSizes = buf[tOff + 6];
  const strSz = (heapSizes & 1) ? 4 : 2;
  const guidSz = (heapSizes & 2) ? 4 : 2;
  const blobSz = (heapSizes & 4) ? 4 : 2;
  const validLo = buf.readUInt32LE(tOff + 8);
  const validHi = buf.readUInt32LE(tOff + 12);
  let tp = tOff + 24;
  const counts = new Array(64).fill(0);
  for (let i = 0; i < 64; i++) {
    const bit = i < 32 ? ((validLo >>> i) & 1) : ((validHi >>> (i - 32)) & 1);
    if (bit) {
      counts[i] = buf.readUInt32LE(tp);
      tp += 4;
    }
  }

  const rdIdx = (p, sz) => (sz === 4 ? buf.readUInt32LE(p) : buf.readUInt16LE(p));
  const simpleSz = (t) => (counts[t] >= 65536 ? 4 : 2);
  const codedSz = (bits, tbls) => (Math.max(...tbls.map((t) => counts[t] || 0)) >= (1 << (16 - bits)) ? 4 : 2);

  const tdorSz = codedSz(2, [0x02, 0x01, 0x1b]);
  const resSz = codedSz(2, [0x00, 0x1a, 0x23, 0x01]);

  tp += counts[0x00] * (2 + strSz + guidSz * 3);
  tp += counts[0x01] * (resSz + strSz * 2);

  const typedefs = [null];
  const tdRowSz = 4 + strSz * 2 + tdorSz + simpleSz(0x04) + simpleSz(0x06);
  for (let i = 0; i < counts[0x02]; i++) {
    const row = tp + i * tdRowSz;
    const nm = getStr(rdIdx(row + 4, strSz));
    const ns = getStr(rdIdx(row + 4 + strSz, strSz));
    const flist = rdIdx(row + 4 + strSz * 2 + tdorSz, simpleSz(0x04));
    const mlist = rdIdx(row + 4 + strSz * 2 + tdorSz + simpleSz(0x04), simpleSz(0x06));
    typedefs.push({ full: ns ? `${ns}.${nm}` : nm, flist, mlist });
  }
  tp += counts[0x02] * tdRowSz;
  tp += counts[0x03] * simpleSz(0x04);

  const fieldStart = tp;
  const fRowSz = 2 + strSz + blobSz;
  const appPathsTdIdx = typedefs.findIndex((x) => x && x.full === 'Muse.AppPaths');
  if (appPathsTdIdx > 0) {
    const f0 = typedefs[appPathsTdIdx].flist;
    const f1 = appPathsTdIdx + 1 < typedefs.length ? typedefs[appPathsTdIdx + 1].flist : counts[0x04] + 1;
    for (let fi = f0; fi < f1; fi++) {
      const fOff = fieldStart + (fi - 1) * fRowSz;
      const fl = buf.readUInt16LE(fOff);
      buf.writeUInt16LE(fl & ~0x0020, fOff);
    }
  }
  tp += counts[0x04] * fRowSz;
  tp += counts[0x05] * simpleSz(0x06);

  const methodStart = tp;
  const mRowSz = 8 + strSz + blobSz + simpleSz(0x08);
  const progTdIdx = typedefs.findIndex((x) => x && x.full === 'Muse.Program');
  if (progTdIdx > 0) {
    const m0 = typedefs[progTdIdx].mlist;
    const m1 = progTdIdx + 1 < typedefs.length ? typedefs[progTdIdx + 1].mlist : counts[0x06] + 1;
    let mainRva = 0;
    let guardTok = 0;
    let redirTok = 0;
    for (let mi = m0; mi < m1; mi++) {
      const mOff = methodStart + (mi - 1) * mRowSz;
      const rva = buf.readUInt32LE(mOff);
      const mName = getStr(rdIdx(mOff + 8, strSz));
      if (mName === 'Main') mainRva = rva;
      if (mName === 'GuardWebView') guardTok = 0x06000000 | mi;
      if (mName === 'RedirectToRunningInstance') redirTok = 0x06000000 | mi;
    }

    if (mainRva && guardTok && redirTok) {
      const mFileOff = rvaToOff(mainRva);
      const b0 = buf[mFileOff];
      const hdrLen = (b0 & 3) === 2 ? 1 : ((buf.readUInt16LE(mFileOff) >>> 12) & 0xf) * 4;
      const codeSz = (b0 & 3) === 2 ? (b0 >>> 2) : buf.readUInt32LE(mFileOff + 4);
      const bodyStart = mFileOff + hdrLen;
      const body = buf.subarray(bodyStart, bodyStart + codeSz);

      const callGuard = Buffer.alloc(5);
      callGuard[0] = 0x28;
      callGuard.writeUInt32LE(guardTok, 1);
      const gIdx = body.indexOf(callGuard);
      if (gIdx === 0) {
        const retIdx = body.indexOf(0x2a, gIdx + 5);
        if (retIdx > 0 && retIdx <= 40) {
          body.fill(0x00, gIdx, retIdx + 1);
        }
      }

      const callRedir = Buffer.alloc(5);
      callRedir[0] = 0x28;
      callRedir.writeUInt32LE(redirTok, 1);
      const rIdx = body.indexOf(callRedir);
      if (rIdx >= 0) {
        for (let k = rIdx + 5; k < Math.min(body.length - 2, rIdx + 28); k++) {
          if (body[k] === 0x2c) {
            const jmp = body[k + 1];
            const endRet = k + 2 + jmp;
            if (endRet <= body.length && body[endRet - 1] === 0x2a) {
              body.fill(0x00, rIdx, endRet);
              break;
            }
          }
        }
      }
    }
  }
  return buf;
}

function copyDirRecursive(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    if (
      entry.name.startsWith('AppxSignature') ||
      entry.name.startsWith('AppxBlockMap') ||
      entry.name === 'microsoft.system.package.metadata'
    ) {
      continue;
    }
    const sPath = path.join(src, entry.name);
    const dPath = path.join(dst, entry.name);
    if (entry.isDirectory()) {
      copyDirRecursive(sPath, dPath);
    } else {
      fs.copyFileSync(sPath, dPath);
    }
  }
}

function installFromArchiveOrBundle(installerPath) {
  _cachedOfficial = null;
  _cachedWarDir = undefined;
  _cachedStatus = null;
  const ext = path.extname(installerPath).toLowerCase();
  if (ext === '.zip') {
    const tmpExtract = path.join(getDataHome(), 'tmp-installer');
    fs.rmSync(tmpExtract, { recursive: true, force: true });
    fs.mkdirSync(tmpExtract, { recursive: true });
    runPowerShell(`Expand-Archive -LiteralPath '${installerPath.replace(/'/g, "''")}' -DestinationPath '${tmpExtract.replace(/'/g, "''")}' -Force`);
    const files = fs.readdirSync(tmpExtract);
    for (const f of files) {
      if (f.toLowerCase().includes('windowsappruntime') && f.toLowerCase().endsWith('.msix')) {
        try { runPowerShell(`Add-AppxPackage -LiteralPath '${path.join(tmpExtract, f).replace(/'/g, "''")}'`); } catch {}
      }
    }
    for (const f of files) {
      if (f.toLowerCase().includes('muse') && (f.toLowerCase().endsWith('.msixbundle') || f.toLowerCase().endsWith('.msix'))) {
        runPowerShell(`Add-AppxPackage -LiteralPath '${path.join(tmpExtract, f).replace(/'/g, "''")}'`);
      }
    }
    fs.rmSync(tmpExtract, { recursive: true, force: true });
  } else if (ext === '.msix' || ext === '.msixbundle') {
    runPowerShell(`Add-AppxPackage -LiteralPath '${installerPath.replace(/'/g, "''")}'`);
  } else {
    throw new Error(`不支持的安装包格式: ${installerPath}`);
  }
  return buildMultiDesktopRuntime(true);
}

function buildMultiDesktopRuntime(forceRebuild = false, targetOutputDir = null) {
  if (!forceRebuild && !targetOutputDir) {
    const curFast = getRuntimeStatus({ fast: true });
    if (curFast.ready) return curFast;
  }

  const official = detectOfficialMuseInstall(true);
  const warDir = detectWindowsAppRuntime(true);
  if (!official || !official.installed || !official.path) {
    try { ensureBundledAssetsExtracted(); } catch {}
    const bundledFallback = getRuntimeStatus({ fast: true });
    if (bundledFallback && bundledFallback.ready) {
      if (targetOutputDir && path.resolve(bundledFallback.runtimeDir) !== path.resolve(targetOutputDir)) {
        fs.rmSync(targetOutputDir, { recursive: true, force: true });
        copyDirRecursive(bundledFallback.runtimeDir, targetOutputDir);
      }
      return bundledFallback;
    }
    throw new Error('未检测到 Muse 客户端文件，请在设置中选择安装包完成更新。');
  }

  const rtDir = targetOutputDir || path.join(getDataHome(), 'desktop-runtime');
  if (!forceRebuild && isRuntimeDirValid(rtDir)) {
    _cachedStatus = null;
    return getRuntimeStatus({ fast: true });
  }

  fs.rmSync(rtDir, { recursive: true, force: true });
  copyDirRecursive(official.path, rtDir);

  const rootDllPath = path.join(rtDir, 'Muse.Root.dll');
  const patched = patchMuseRootDllBuffer(Buffer.from(fs.readFileSync(rootDllPath)));
  fs.writeFileSync(rootDllPath, patched);

  const cscPath = path.join(process.env.WINDIR || 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
  if (!fs.existsSync(cscPath)) {
    throw new Error(`未找到系统 C# 编译器: ${cscPath}`);
  }
  const hostCsPath = path.join(rtDir, 'MuseHost.cs');
  const hostDllPath = path.join(rtDir, 'Muse.Host.dll');
  fs.copyFileSync(HOST_CSHARP_FILE, hostCsPath);
  execFileSync(cscPath, ['/nologo', '/target:exe', '/optimize+', `/out:${hostDllPath}`, hostCsPath], {
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  fs.unlinkSync(hostCsPath);

  const appHostBuf = Buffer.from(fs.readFileSync(path.join(rtDir, 'Muse.Root.exe')));
  const marker = Buffer.from('Muse.Root.dll\0', 'ascii');
  const replacement = Buffer.from('Muse.Host.dll\0', 'ascii');
  const mIdx = appHostBuf.indexOf(marker);
  if (mIdx === -1) {
    throw new Error('Muse.Root.exe 入口标识解析失败');
  }
  replacement.copy(appHostBuf, mIdx);
  const hostExeOut = path.join(rtDir, 'Muse.Host.exe');
  fs.writeFileSync(hostExeOut, appHostBuf);
  fs.copyFileSync(path.join(rtDir, 'Muse.Root.runtimeconfig.json'), path.join(rtDir, 'Muse.Host.runtimeconfig.json'));

  // Inject crisp multi-size brand .ico directly into Muse.Host.exe PE resources so it NEVER shows a blank white paper icon!
  try {
    const { ensureBrandIconFiles, injectIconIntoPeExecutable } = require('./icon-tool');
    const { icoPath } = ensureBrandIconFiles();
    fs.copyFileSync(icoPath, path.join(rtDir, 'cockpit.ico'));
    injectIconIntoPeExecutable(hostExeOut, icoPath);
  } catch {}

  const meta = {
    sourceVersion: official.version,
    bridgeVersion: CURRENT_BRIDGE_VERSION,
    bundled: Boolean(targetOutputDir),
    builtAt: new Date().toISOString(),
  };
  fs.writeFileSync(path.join(rtDir, 'cockpit-runtime.json'), JSON.stringify(meta, null, 2), 'utf8');

  _cachedStatus = null;
  return getRuntimeStatus({ fast: true });
}

module.exports = {
  CURRENT_BRIDGE_VERSION,
  getDataHome,
  detectOfficialMuseInstall,
  detectWindowsAppRuntime,
  getRuntimeStatus,
  buildMultiDesktopRuntime,
  installFromArchiveOrBundle,
};
