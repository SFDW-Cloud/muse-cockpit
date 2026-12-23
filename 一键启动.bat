@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"

set "PORTABLE_EXE=%~dp0dist\MuseCockpit-win32-x64\MuseCockpit.exe"

if exist "%PORTABLE_EXE%" (
    start "" "%PORTABLE_EXE%"
    exit /b 0
)

echo [Muse Cockpit] 首次运行，正在从内置组件包初始化免安装便携环境（全程无需手动配置）...
where node.exe >nul 2>nul
if errorlevel 1 (
    echo [提示] 未检测到 Node.js，请直接从 GitHub Releases 下载免安装便携版压缩包解压双击 MuseCockpit.exe 即可使用；
    echo        若从源码构建，请先安装 Node.js 20+ 后再次双击本脚本。
    pause
    exit /b 1
)

node "%~dp0scripts\build-portable.js"
if errorlevel 1 (
    echo [错误] 构建便携版失败，请查看上方提示信息。
    pause
    exit /b 1
)

start "" "%PORTABLE_EXE%"
exit /b 0
