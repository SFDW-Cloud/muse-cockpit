'use strict';
/**
 * Muse Cockpit — High-DPI Multi-Size .ICO Generator & Non-Destructive Win32 PE Icon Resource Injector.
 * Uses `BeginUpdateResourceW(exePath, false)` so existing PE Manifest, VersionInfo, and .NET AppHost
 * headers remain 100% intact while embedding crisp 16/32/48/64/256px PNG icon frames!
 */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ASSETS_DIR = path.resolve(__dirname, '..', 'assets');
const ICON_ICO_PATH = path.join(ASSETS_DIR, 'icon.ico');
const ICON_PNG_PATH = path.join(ASSETS_DIR, 'icon.png');

function ensureBrandIconFiles() {
  fs.mkdirSync(ASSETS_DIR, { recursive: true });
  if (fs.existsSync(ICON_ICO_PATH) && fs.existsSync(ICON_PNG_PATH) && fs.statSync(ICON_ICO_PATH).size > 2000) {
    return { icoPath: ICON_ICO_PATH, pngPath: ICON_PNG_PATH };
  }

  const ps = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing

function Draw-BrandPngBytes([int]$sz) {
  $bmp = New-Object System.Drawing.Bitmap($sz, $sz, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
  $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
  $g.Clear([System.Drawing.Color]::Transparent)

  $pad = [float]($sz * 0.06)
  $box = $sz - ($pad * 2)
  $rad = [float]($sz * 0.22)

  $gp = New-Object System.Drawing.Drawing2D.GraphicsPath
  $d = $rad * 2
  $gp.AddArc($pad, $pad, $d, $d, 180, 90)
  $gp.AddArc($pad + $box - $d, $pad, $d, $d, 270, 90)
  $gp.AddArc($pad + $box - $d, $pad + $box - $d, $d, $d, 0, 90)
  $gp.AddArc($pad, $pad + $box - $d, $d, $d, 90, 90)
  $gp.CloseFigure()

  $bgBrush = New-Object System.Drawing.Drawing2D.LinearGradientBrush(
    (New-Object System.Drawing.PointF(0, 0)),
    (New-Object System.Drawing.PointF($sz, $sz)),
    [System.Drawing.Color]::FromArgb(255, 17, 24, 39),
    [System.Drawing.Color]::FromArgb(255, 11, 15, 25)
  )
  $g.FillPath($bgBrush, $gp)

  $borderBrush = New-Object System.Drawing.Drawing2D.LinearGradientBrush(
    (New-Object System.Drawing.PointF(0, 0)),
    (New-Object System.Drawing.PointF($sz, $sz)),
    [System.Drawing.Color]::FromArgb(255, 59, 130, 246),
    [System.Drawing.Color]::FromArgb(255, 16, 185, 129)
  )
  $borderPen = New-Object System.Drawing.Pen($borderBrush, [Math]::Max(1.5, [float]($sz * 0.045)))
  $g.DrawPath($borderPen, $gp)

  $wPen1 = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(230, 56, 189, 248), [Math]::Max(1.2, [float]($sz * 0.032)))
  $backRect = New-Object System.Drawing.RectangleF([float]($sz * 0.30), [float]($sz * 0.21), [float]($sz * 0.48), [float]($sz * 0.36))
  $backFill = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(235, 20, 30, 50))
  $g.FillRectangle($backFill, $backRect)
  $g.DrawRectangle($wPen1, $backRect.X, $backRect.Y, $backRect.Width, $backRect.Height)

  $frontRect = New-Object System.Drawing.RectangleF([float]($sz * 0.20), [float]($sz * 0.36), [float]($sz * 0.52), [float]($sz * 0.42))
  $frontFill = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 22, 33, 54))
  $wPen2 = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(255, 59, 130, 246), [Math]::Max(1.4, [float]($sz * 0.038)))
  $g.FillRectangle($frontFill, $frontRect)
  $g.DrawRectangle($wPen2, $frontRect.X, $frontRect.Y, $frontRect.Width, $frontRect.Height)

  $mPen = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(255, 248, 250, 252), [Math]::Max(1.6, [float]($sz * 0.055)))
  $mPen.StartCap = [System.Drawing.Drawing2D.LineCap]::Round
  $mPen.EndCap = [System.Drawing.Drawing2D.LineCap]::Round
  $mPen.LineJoin = [System.Drawing.Drawing2D.LineJoin]::Round
  $pts = @(
    (New-Object System.Drawing.PointF([float]($sz * 0.30), [float]($sz * 0.69))),
    (New-Object System.Drawing.PointF([float]($sz * 0.30), [float]($sz * 0.48))),
    (New-Object System.Drawing.PointF([float]($sz * 0.46), [float]($sz * 0.61))),
    (New-Object System.Drawing.PointF([float]($sz * 0.62), [float]($sz * 0.48))),
    (New-Object System.Drawing.PointF([float]($sz * 0.62), [float]($sz * 0.69)))
  )
  $g.DrawLines($mPen, $pts)

  $dotSz = [Math]::Max(2.5, [float]($sz * 0.11))
  $dotBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 16, 185, 129))
  $g.FillEllipse($dotBrush, [float]($sz * 0.72), [float]($sz * 0.70), $dotSz, $dotSz)

  $ms = New-Object System.IO.MemoryStream
  $bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
  $bytes = $ms.ToArray()
  $ms.Dispose()
  $g.Dispose()
  $bmp.Dispose()
  return ,$bytes
}

$sizes = @(16, 32, 48, 64, 256)
$frames = @()
foreach ($s in $sizes) {
  $b = Draw-BrandPngBytes $s
  $frames += ,@{ size = $s; bytes = $b }
  if ($s -eq 256) {
    [System.IO.File]::WriteAllBytes($env:MC_PNG, $b)
  }
}

$icoStream = New-Object System.IO.MemoryStream
$bw = New-Object System.IO.BinaryWriter($icoStream)
$bw.Write([uint16]0)
$bw.Write([uint16]1)
$bw.Write([uint16]$frames.Count)

$offset = 6 + (16 * $frames.Count)
foreach ($f in $frames) {
  $dimByte = if ($f.size -ge 256) { [byte]0 } else { [byte]$f.size }
  $bw.Write($dimByte)
  $bw.Write($dimByte)
  $bw.Write([byte]0)
  $bw.Write([byte]0)
  $bw.Write([uint16]1)
  $bw.Write([uint16]32)
  $bw.Write([uint32]$f.bytes.Length)
  $bw.Write([uint32]$offset)
  $offset += $f.bytes.Length
}
foreach ($f in $frames) {
  $bw.Write($f.bytes)
}
$bw.Flush()
[System.IO.File]::WriteAllBytes($env:MC_ICO, $icoStream.ToArray())
$bw.Dispose()
$icoStream.Dispose()
`;

  execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', ps], {
    env: { ...process.env, MC_ICO: ICON_ICO_PATH, MC_PNG: ICON_PNG_PATH },
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return { icoPath: ICON_ICO_PATH, pngPath: ICON_PNG_PATH };
}

function injectIconIntoPeExecutable(exePath, icoPath = ICON_ICO_PATH) {
  if (process.platform !== 'win32' || !fs.existsSync(exePath) || !fs.existsSync(icoPath)) return false;

  const icoBuf = fs.readFileSync(icoPath);
  const count = icoBuf.readUInt16LE(4);
  if (count < 1) return false;

  const grpBuf = Buffer.alloc(6 + count * 14);
  grpBuf.writeUInt16LE(0, 0);
  grpBuf.writeUInt16LE(1, 2);
  grpBuf.writeUInt16LE(count, 4);

  const iconFrames = [];
  for (let i = 0; i < count; i++) {
    const entOff = 6 + i * 16;
    const grpOff = 6 + i * 14;
    icoBuf.copy(grpBuf, grpOff, entOff, entOff + 12);
    const iconId = i + 1;
    grpBuf.writeUInt16LE(iconId, grpOff + 12);

    const imgLen = icoBuf.readUInt32LE(entOff + 8);
    const imgOff = icoBuf.readUInt32LE(entOff + 12);
    iconFrames.push({ id: iconId, data: icoBuf.subarray(imgOff, imgOff + imgLen) });
  }

  const workExePath = `${exePath}.icowork_${process.pid}.tmp`;
  fs.copyFileSync(exePath, workExePath);

  const tmpPayloadJson = path.join(
    path.dirname(icoPath),
    `.tmp_pe_ico_${process.pid}_${Date.now()}.json`
  );
  fs.writeFileSync(
    tmpPayloadJson,
    JSON.stringify({
      exePath: workExePath,
      groupB64: grpBuf.toString('base64'),
      frames: iconFrames.map((f) => ({ id: f.id, b64: f.data.toString('base64') })),
    }),
    'utf8'
  );

  const ps = `
$ErrorActionPreference = 'Stop'
Add-Type @"
using System;
using System.Runtime.InteropServices;
public static class PeRes {
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  public static extern IntPtr BeginUpdateResourceW(string pFileName, bool bDeleteExistingResources);
  [DllImport("kernel32.dll", SetLastError = true)]
  public static extern bool UpdateResourceW(IntPtr hUpdate, IntPtr lpType, IntPtr lpName, ushort wLanguage, byte[] lpData, uint cbData);
  [DllImport("kernel32.dll", SetLastError = true)]
  public static extern bool EndUpdateResourceW(IntPtr hUpdate, bool fDiscard);
}
"@
$cfg = Get-Content -LiteralPath $env:MC_PE_JSON -Raw | ConvertFrom-Json
$h = [PeRes]::BeginUpdateResourceW($cfg.exePath, $false)
if ($h -eq [IntPtr]::Zero) { throw "BeginUpdateResourceW failed" }
foreach ($fr in $cfg.frames) {
  $bytes = [Convert]::FromBase64String($fr.b64)
  [PeRes]::UpdateResourceW($h, [IntPtr]3, [IntPtr]([int]$fr.id), 1033, $bytes, [uint32]$bytes.Length) | Out-Null
}
$grp = [Convert]::FromBase64String($cfg.groupB64)
foreach ($gid in @(1, 32512)) {
  [PeRes]::UpdateResourceW($h, [IntPtr]14, [IntPtr]$gid, 1033, $grp, [uint32]$grp.Length) | Out-Null
}
if (-not [PeRes]::EndUpdateResourceW($h, $false)) { throw "EndUpdateResourceW failed: $([System.Runtime.InteropServices.Marshal]::GetLastWin32Error())" }
`;

  try {
    execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', ps], {
      env: { ...process.env, MC_PE_JSON: tmpPayloadJson },
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let replaced = false;
    for (let attempt = 0; attempt < 8; attempt++) {
      try {
        fs.renameSync(workExePath, exePath);
        replaced = true;
        break;
      } catch (e) {
        if (attempt === 7) throw e;
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 450);
      }
    }
    return replaced;
  } finally {
    try { if (fs.existsSync(tmpPayloadJson)) fs.unlinkSync(tmpPayloadJson); } catch {}
    try { if (fs.existsSync(workExePath)) fs.unlinkSync(workExePath); } catch {}
  }
}

module.exports = {
  ICON_ICO_PATH,
  ICON_PNG_PATH,
  ensureBrandIconFiles,
  injectIconIntoPeExecutable,
};
