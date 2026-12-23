'use strict';
/**
 * Muse Cockpit — Self-Contained Offline Bundled Assets Extractor.
 *
 * Allows the GitHub repository to ship the complete Muse Desktop Runtime,
 * Windows App Runtime (WinAppSDK), and Multi-Protocol Proxy Cores (`xray.exe`, `sing-box.exe`)
 * split into <40MB chunks (`resources/bundled-assets/`) so:
 *   1. `git push` succeeds cleanly on standard GitHub repositories (zero >50MB warnings, zero 100MB blocks, zero Git LFS needed).
 *   2. Anyone who `git clone`s or downloads the repository gets 100% offline, zero-setup execution on first launch
 *      without installing Official Muse, WinAppSDK, .NET, or downloading external proxy cores.
 */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

function resolveWindowsBsdtar() {
  const sysRoot = process.env.SystemRoot || process.env.WINDIR || 'C:\\Windows';
  const sysTar = path.join(sysRoot, 'System32', 'tar.exe');
  return fs.existsSync(sysTar) ? sysTar : 'tar.exe';
}

function getRepoResourcesDir() {
  return path.resolve(__dirname, '..', '..', 'resources');
}

function isAlreadyExtracted(resDir) {
  return (
    fs.existsSync(path.join(resDir, 'muse-runtime', 'Muse.Host.exe')) &&
    fs.existsSync(path.join(resDir, 'muse-runtime', 'Muse.Root.dll')) &&
    fs.existsSync(path.join(resDir, 'winappsdk', 'Microsoft.ui.xaml.dll')) &&
    fs.existsSync(path.join(resDir, 'proxy-core', 'xray.exe'))
  );
}

function ensureBundledAssetsExtracted() {
  // Fast path (< 0.05ms): if running inside packaged portable app (process.resourcesPath already has muse-runtime)
  if (
    process.resourcesPath &&
    fs.existsSync(path.join(process.resourcesPath, 'muse-runtime', 'Muse.Host.exe'))
  ) {
    return { ready: true, resourcesDir: process.resourcesPath, source: 'portable_resources' };
  }

  const resDir = getRepoResourcesDir();
  if (isAlreadyExtracted(resDir)) {
    return { ready: true, resourcesDir: resDir, source: 'repo_extracted' };
  }

  const bundleDir = path.join(resDir, 'bundled-assets');
  const manifestPath = path.join(bundleDir, 'manifest.json');
  if (!fs.existsSync(manifestPath)) {
    return { ready: false, resourcesDir: resDir, reason: 'no_bundled_manifest' };
  }

  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  } catch {
    return { ready: false, resourcesDir: resDir, reason: 'invalid_manifest' };
  }

  const parts = Array.isArray(manifest.parts) ? manifest.parts : [];
  if (!parts.length) {
    return { ready: false, resourcesDir: resDir, reason: 'empty_parts' };
  }
  for (const partName of parts) {
    if (!fs.existsSync(path.join(bundleDir, partName))) {
      return { ready: false, resourcesDir: resDir, reason: `missing_part:${partName}` };
    }
  }

  const tmpArchive = path.join(resDir, `.tmp-bundle-${process.pid}.tar.gz`);
  try {
    const outFd = fs.openSync(tmpArchive, 'w');
    const copyBuf = Buffer.allocUnsafe(4 * 1024 * 1024);
    try {
      for (const partName of parts) {
        const partPath = path.join(bundleDir, partName);
        const inFd = fs.openSync(partPath, 'r');
        try {
          let bytesRead = 0;
          while ((bytesRead = fs.readSync(inFd, copyBuf, 0, copyBuf.length, null)) > 0) {
            fs.writeSync(outFd, copyBuf, 0, bytesRead);
          }
        } finally {
          fs.closeSync(inFd);
        }
      }
    } finally {
      fs.closeSync(outFd);
    }

    execFileSync(resolveWindowsBsdtar(), ['-xzf', tmpArchive, '-C', resDir], {
      windowsHide: true,
      stdio: 'ignore',
    });
  } finally {
    try {
      if (fs.existsSync(tmpArchive)) fs.unlinkSync(tmpArchive);
    } catch {}
  }

  return {
    ready: isAlreadyExtracted(resDir),
    resourcesDir: resDir,
    source: 'extracted_from_chunks',
  };
}

module.exports = {
  getRepoResourcesDir,
  ensureBundledAssetsExtracted,
};
