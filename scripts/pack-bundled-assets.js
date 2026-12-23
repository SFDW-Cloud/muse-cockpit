'use strict';
/**
 * Packs `muse-runtime`, `winappsdk`, and `proxy-core` into <= 40MB chunks under `resources/bundled-assets/`
 * so the entire open-source repository pushes cleanly to GitHub without Git LFS or 50MB/100MB file size limits,
 * while remaining 100% ready-to-run out of the box after `git clone`.
 */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const DIST_RES = path.join(ROOT, 'dist', 'MuseCockpit-win32-x64', 'resources');
const REPO_RES = path.join(ROOT, 'resources');
const BUNDLE_DIR = path.join(REPO_RES, 'bundled-assets');
const CHUNK_BYTES = 20 * 1024 * 1024; // 20 MB per chunk (< GitHub 25MB web upload limit & 50MB/100MB Git limit)

function copyDir(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const ent of fs.readdirSync(src, { withFileTypes: true })) {
    const sp = path.join(src, ent.name);
    const dp = path.join(dst, ent.name);
    if (ent.isDirectory()) copyDir(sp, dp);
    else fs.copyFileSync(sp, dp);
  }
}

function main() {
  const dirsToPack = ['muse-runtime', 'winappsdk', 'proxy-core'];
  fs.mkdirSync(REPO_RES, { recursive: true });

  for (const d of dirsToPack) {
    const repoSub = path.join(REPO_RES, d);
    const distSub = path.join(DIST_RES, d);
    let preferRepo = false;
    if (d === 'muse-runtime' && fs.existsSync(path.join(repoSub, 'cockpit-runtime.json')) && fs.existsSync(path.join(distSub, 'cockpit-runtime.json'))) {
      try {
        const rm = JSON.parse(fs.readFileSync(path.join(repoSub, 'cockpit-runtime.json'), 'utf8'));
        const dm = JSON.parse(fs.readFileSync(path.join(distSub, 'cockpit-runtime.json'), 'utf8'));
        if (Number(rm.bridgeVersion || 0) >= Number(dm.bridgeVersion || 0)) preferRepo = true;
      } catch {}
    }
    if (!preferRepo && fs.existsSync(distSub)) {
      console.log(`Syncing ${d} from dist/resources into resources/${d} ...`);
      fs.rmSync(repoSub, { recursive: true, force: true });
      copyDir(distSub, repoSub);
    }
    if (!fs.existsSync(repoSub)) {
      throw new Error(`Missing required directory to pack: ${repoSub}`);
    }
  }

  const rtMetaPath = path.join(REPO_RES, 'muse-runtime', 'cockpit-runtime.json');
  let rtMeta = fs.existsSync(rtMetaPath) ? JSON.parse(fs.readFileSync(rtMetaPath, 'utf8')) : {};
  // Strip any build-machine paths from bundled runtime metadata BEFORE archiving for open-source distribution
  rtMeta = {
    sourceVersion: rtMeta.sourceVersion || '6.39.200.0',
    bridgeVersion: rtMeta.bridgeVersion || 28,
    bundled: true,
  };
  fs.writeFileSync(rtMetaPath, JSON.stringify(rtMeta, null, 2) + '\n', 'utf8');

  const endoPath = path.join(REPO_RES, 'muse-runtime', 'ChromeBridge', 'com.meta.muse.endo.json');
  if (fs.existsSync(endoPath)) {
    const endo = JSON.parse(fs.readFileSync(endoPath, 'utf8'));
    endo.path = 'Muse.ChromeHost.exe';
    fs.writeFileSync(endoPath, JSON.stringify(endo, null, 2) + '\n', 'utf8');
  }

  fs.rmSync(BUNDLE_DIR, { recursive: true, force: true });
  fs.mkdirSync(BUNDLE_DIR, { recursive: true });

  const tmpTarGz = path.join(REPO_RES, '.pack-temp.tar.gz');
  if (fs.existsSync(tmpTarGz)) fs.unlinkSync(tmpTarGz);

  console.log('Compressing built-in runtime + WinAppSDK + proxy cores into tar.gz ...');
  const sysTar = path.join(process.env.SystemRoot || process.env.WINDIR || 'C:\\Windows', 'System32', 'tar.exe');
  execFileSync(fs.existsSync(sysTar) ? sysTar : 'tar.exe', ['-czf', tmpTarGz, '-C', REPO_RES, ...dirsToPack], {
    stdio: 'inherit',
    windowsHide: true,
  });

  const totalBytes = fs.statSync(tmpTarGz).size;
  console.log(`Compressed archive size: ${(totalBytes / 1048576).toFixed(1)} MB. Splitting into <=40MB chunks ...`);

  const inFd = fs.openSync(tmpTarGz, 'r');
  const parts = [];
  const buf = Buffer.allocUnsafe(4 * 1024 * 1024);
  let partIdx = 1;
  let remainingInChunk = 0;
  let outFd = null;

  try {
    let bytesRead = 0;
    while ((bytesRead = fs.readSync(inFd, buf, 0, buf.length, null)) > 0) {
      let offset = 0;
      while (offset < bytesRead) {
        if (outFd === null || remainingInChunk <= 0) {
          if (outFd !== null) fs.closeSync(outFd);
          const partName = `runtime-pack.tar.gz.part${String(partIdx).padStart(2, '0')}`;
          parts.push(partName);
          outFd = fs.openSync(path.join(BUNDLE_DIR, partName), 'w');
          remainingInChunk = CHUNK_BYTES;
          partIdx++;
        }
        const toWrite = Math.min(remainingInChunk, bytesRead - offset);
        fs.writeSync(outFd, buf, offset, toWrite);
        offset += toWrite;
        remainingInChunk -= toWrite;
      }
    }
  } finally {
    if (outFd !== null) fs.closeSync(outFd);
    fs.closeSync(inFd);
    try { fs.unlinkSync(tmpTarGz); } catch {}
  }

  const manifest = {
    version: '1.0.0',
    bridgeVersion: rtMeta.bridgeVersion || 25,
    sourceMuseVersion: rtMeta.sourceVersion || '6.39.200.0',
    totalArchiveBytes: totalBytes,
    chunkMaxBytes: CHUNK_BYTES,
    parts,
    createdAt: new Date().toISOString(),
  };
  fs.writeFileSync(path.join(BUNDLE_DIR, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  console.log(`[OK] Created ${parts.length} GitHub-ready chunks under resources/bundled-assets/`);
}

main();
