'use strict';
/**
 * Builds a standalone Windows x64 Portable Desktop distribution:
 *   dist/MuseCockpit-win32-x64/
 *     ├── MuseCockpit.exe
 *     ├── muse-cockpit-cli.cmd
 *     └── resources/
 *         ├── icon.ico
 *         └── app/ (package.json + src/)
 *
 * Reuses local Electron cache (%LOCALAPPDATA%\electron\Cache\electron-*-win32-x64.zip)
 * if available for instant offline packaging, or downloads from Electron GitHub Releases in CI.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const https = require('https');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const DIST_DIR = path.join(ROOT, 'dist', 'MuseCockpit-win32-x64');

function copyDir(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const ent of fs.readdirSync(src, { withFileTypes: true })) {
    const sp = path.join(src, ent.name);
    const dp = path.join(dst, ent.name);
    if (ent.isDirectory()) copyDir(sp, dp);
    else fs.copyFileSync(sp, dp);
  }
}

function findCachedElectronZip() {
  const candidates = [];
  const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  const cacheRoot = path.join(localAppData, 'electron', 'Cache');
  if (fs.existsSync(cacheRoot)) {
    const walk = (dir) => {
      for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, ent.name);
        if (ent.isDirectory()) walk(p);
        else if (/^electron-v[\d.]+-win32-x64\.zip$/i.test(ent.name)) {
          candidates.push(p);
        }
      }
    };
    walk(cacheRoot);
  }
  candidates.sort();
  return candidates.length ? candidates[candidates.length - 1] : null;
}

function downloadFile(url, dest) {
  return new Promise((resolve, reject) => {
    const follow = (u) => {
      https.get(u, { headers: { 'User-Agent': 'MuseCockpit-Builder/1.0' } }, (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          return follow(res.headers.location);
        }
        if (res.statusCode !== 200) {
          return reject(new Error(`Download failed HTTP ${res.statusCode}`));
        }
        const out = fs.createWriteStream(dest);
        res.pipe(out);
        out.on('finish', () => out.close(resolve));
      }).on('error', reject);
    };
    follow(url);
  });
}

const { ensureBrandIconFiles, injectIconIntoPeExecutable } = require('./icon-tool');

async function main() {
  const { icoPath, pngPath } = ensureBrandIconFiles();
  let zipPath = findCachedElectronZip();
  if (!zipPath) {
    const dlDir = path.join(ROOT, 'dist', '.cache');
    fs.mkdirSync(dlDir, { recursive: true });
    zipPath = path.join(dlDir, 'electron-v35.1.5-win32-x64.zip');
    if (!fs.existsSync(zipPath)) {
      const url = 'https://github.com/electron/electron/releases/download/v35.1.5/electron-v35.1.5-win32-x64.zip';
      console.log(`Downloading Electron runtime from ${url} ...`);
      await downloadFile(url, zipPath);
    }
  } else {
    console.log(`Using cached Electron runtime: ${zipPath}`);
  }

  const brandExe = path.join(DIST_DIR, 'MuseCockpit.exe');
  if (!fs.existsSync(brandExe)) {
    fs.rmSync(DIST_DIR, { recursive: true, force: true });
    fs.mkdirSync(DIST_DIR, { recursive: true });

    console.log(`Extracting Electron runtime into ${DIST_DIR} ...`);
    if (process.platform === 'win32') {
      const sysTar = path.join(process.env.SystemRoot || process.env.WINDIR || 'C:\\Windows', 'System32', 'tar.exe');
      execFileSync(
        fs.existsSync(sysTar) ? sysTar : 'tar.exe',
        ['-xf', zipPath, '-C', DIST_DIR],
        { stdio: 'inherit', windowsHide: true }
      );
    } else {
      execFileSync('unzip', ['-q', zipPath, '-d', DIST_DIR], { stdio: 'inherit' });
    }

    const origExe = path.join(DIST_DIR, 'electron.exe');
    if (fs.existsSync(origExe)) {
      fs.renameSync(origExe, brandExe);
    }
  } else {
    console.log(`Updating existing portable directory incrementally: ${DIST_DIR}`);
  }

  // Copy high-DPI multi-size brand icon into resources/ (used by BrowserWindow icon, setIcon, and shortcuts;
  // never run EndUpdateResourceW on Electron v41 binary so its 222MB Chromium PE overlay stays 100% bit-exact!)
  fs.mkdirSync(path.join(DIST_DIR, 'resources'), { recursive: true });
  fs.copyFileSync(icoPath, path.join(DIST_DIR, 'resources', 'icon.ico'));
  fs.copyFileSync(pngPath, path.join(DIST_DIR, 'resources', 'icon.png'));

  // Remove default_app.asar and bundle our application into resources/app
  const defaultAsar = path.join(DIST_DIR, 'resources', 'default_app.asar');
  if (fs.existsSync(defaultAsar)) fs.unlinkSync(defaultAsar);

  const appDir = path.join(DIST_DIR, 'resources', 'app');
  fs.rmSync(appDir, { recursive: true, force: true });
  fs.mkdirSync(appDir, { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'package.json'), path.join(appDir, 'package.json'));
  fs.copyFileSync(path.join(ROOT, 'LICENSE'), path.join(appDir, 'LICENSE'));
  if (fs.existsSync(path.join(ROOT, 'README.md'))) {
    fs.copyFileSync(path.join(ROOT, 'README.md'), path.join(appDir, 'README.md'));
  }
  if (fs.existsSync(path.join(ROOT, 'docs'))) {
    copyDir(path.join(ROOT, 'docs'), path.join(appDir, 'docs'));
  }
  copyDir(path.join(ROOT, 'src'), path.join(appDir, 'src'));

  // Ensure any offline bundled chunks in resources/bundled-assets are extracted first (works on clean machines & GitHub Actions CI!)
  const { ensureBundledAssetsExtracted } = require(path.join(ROOT, 'src', 'core', 'bundled-assets'));
  try {
    ensureBundledAssetsExtracted();
  } catch {}

  // Bundle ready-to-run Muse Desktop runtime + WinAppSDK right inside resources/ so end users need ZERO manual setup
  const rb = require(path.join(ROOT, 'src', 'core', 'runtime-builder'));
  let rtInfo = null;
  try {
    const bundledRtDir = path.join(DIST_DIR, 'resources', 'muse-runtime');
    console.log('Bundling built-in Muse Desktop runtime into resources/muse-runtime ...');
    rtInfo = rb.buildMultiDesktopRuntime(true, bundledRtDir);
  } catch (e) {
    const repoRtSrc = path.join(ROOT, 'resources', 'muse-runtime');
    const bundledRtDir = path.join(DIST_DIR, 'resources', 'muse-runtime');
    if (fs.existsSync(path.join(repoRtSrc, 'Muse.Host.exe')) && !fs.existsSync(path.join(bundledRtDir, 'Muse.Host.exe'))) {
      copyDir(repoRtSrc, bundledRtDir);
    } else {
      console.warn('[WARN] Built-in runtime already active or skipped:', e.message);
    }
  }

  try {
    const repoWarSrc = path.join(ROOT, 'resources', 'winappsdk');
    const warSrc =
      (fs.existsSync(path.join(repoWarSrc, 'Microsoft.ui.xaml.dll')) ? repoWarSrc : null) ||
      rb.detectWindowsAppRuntime(true) ||
      (rtInfo && rtInfo.meta && rtInfo.meta.windowsAppRuntimeDir);
    const warDst = path.join(DIST_DIR, 'resources', 'winappsdk');
    if (warSrc && fs.existsSync(warSrc) && !fs.existsSync(path.join(warDst, 'Microsoft.ui.xaml.dll'))) {
      console.log('Bundling WindowsAppRuntime dependencies into resources/winappsdk ...');
      fs.mkdirSync(warDst, { recursive: true });
      for (const ent of fs.readdirSync(warSrc, { withFileTypes: true })) {
        if (
          ent.name.startsWith('AppxSignature') ||
          ent.name.startsWith('AppxBlockMap') ||
          ent.name === 'microsoft.system.package.metadata'
        ) {
          continue;
        }
        const sp = path.join(warSrc, ent.name);
        const dp = path.join(warDst, ent.name);
        if (ent.isDirectory()) copyDir(sp, dp);
        else fs.copyFileSync(sp, dp);
      }
    }
  } catch (e) {
    console.warn('[WARN] WinAppSDK bundling skipped:', e.message);
  }

  // Bundle open-source multi-protocol proxy cores (xray.exe & sing-box.exe) into resources/proxy-core
  const proxyCoreDst = path.join(DIST_DIR, 'resources', 'proxy-core');
  fs.mkdirSync(proxyCoreDst, { recursive: true });
  for (const binName of ['xray.exe', 'sing-box.exe']) {
    const candidates = [
      path.join(ROOT, 'resources', 'proxy-core', binName),
      path.join(os.homedir(), '.muse-cockpit', 'proxy-core', binName),
    ];
    const srcBin = candidates.find((p) => fs.existsSync(p));
    if (srcBin && path.resolve(srcBin) !== path.resolve(path.join(proxyCoreDst, binName))) {
      console.log(`Bundling built-in multi-protocol core ${binName} into resources/proxy-core ...`);
      fs.copyFileSync(srcBin, path.join(proxyCoreDst, binName));
    }
  }

  // Sanitize any local build-machine paths from bundled runtime metadata before shipping portable zip
  const rtMetaPath = path.join(DIST_DIR, 'resources', 'muse-runtime', 'cockpit-runtime.json');
  if (fs.existsSync(rtMetaPath)) {
    try {
      const m = JSON.parse(fs.readFileSync(rtMetaPath, 'utf8'));
      fs.writeFileSync(
        rtMetaPath,
        JSON.stringify(
          {
            sourceVersion: m.sourceVersion || '6.39.200.0',
            bridgeVersion: m.bridgeVersion || 26,
            bundled: true,
          },
          null,
          2
        ) + '\n',
        'utf8'
      );
    } catch {}
  }
  const endoPath = path.join(DIST_DIR, 'resources', 'muse-runtime', 'ChromeBridge', 'com.meta.muse.endo.json');
  if (fs.existsSync(endoPath)) {
    try {
      const endo = JSON.parse(fs.readFileSync(endoPath, 'utf8'));
      endo.path = 'Muse.ChromeHost.exe';
      fs.writeFileSync(endoPath, JSON.stringify(endo, null, 2) + '\n', 'utf8');
    } catch {}
  }

  // Create companion CLI & MCP launchers
  const cliCmd = `@echo off\r\nset ELECTRON_RUN_AS_NODE=1\r\n"%~dp0MuseCockpit.exe" "%~dp0resources\\app\\src\\cli\\index.js" %*\r\n`;
  fs.writeFileSync(path.join(DIST_DIR, 'muse-cockpit-cli.cmd'), cliCmd, 'utf8');

  const mcpCmd = `@echo off\r\nset ELECTRON_RUN_AS_NODE=1\r\n"%~dp0MuseCockpit.exe" "%~dp0resources\\app\\src\\mcp\\stdio-server.js" %*\r\n`;
  fs.writeFileSync(path.join(DIST_DIR, 'muse-cockpit-mcp.cmd'), mcpCmd, 'utf8');

  const readmeTxt =
    `Muse Cockpit 便携版 (v1.0.0)\r\n\r\n` +
    `1. 双击 MuseCockpit.exe 直接打开软件（已自带完整桌面运行环境，无需额外下载安装）。\r\n` +
    `2. 命令行控制可使用 muse-cockpit-cli.cmd。\r\n` +
    `3. 外部 AI 工具可通过 muse-cockpit-mcp.cmd 或 http://127.0.0.1:18990/mcp 直接连接。\r\n`;
  fs.writeFileSync(path.join(DIST_DIR, '使用说明.txt'), readmeTxt, 'utf8');

  console.log(`[OK] Portable executable built at: ${brandExe}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
