@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"

set "PORTABLE_EXE=%~dp0dist\MuseCockpit-win32-x64\MuseCockpit.exe"

if exist "%PORTABLE_EXE%" (
    start "" "%PORTABLE_EXE%"
    exit /b 0
)

echo [Muse Cockpit] 首次运行，正在自动初始化免安装桌面环境（全程自动完成，无需手动配置）...

set "NODE_BIN="
where node.exe >nul 2>nul
if not errorlevel 1 (
    set "NODE_BIN=node"
)

if "%NODE_BIN%"=="" (
    set "PORTABLE_NODE_DIR=%~dp0dist\.node-portable"
    set "PORTABLE_NODE_EXE=%~dp0dist\.node-portable\node-v22.14.0-win-x64\node.exe"
    if not exist "%~dp0dist\.node-portable\node-v22.14.0-win-x64\node.exe" (
        echo [Muse Cockpit] 本机未安装 Node.js，正在自动获取免安装便携运行组件...
        if not exist "%~dp0dist\.node-portable" mkdir "%~dp0dist\.node-portable"
        "%SystemRoot%\System32\curl.exe" -fSL --retry 2 "https://nodejs.org/dist/v22.14.0/node-v22.14.0-win-x64.zip" -o "%~dp0dist\.node-portable\node.zip"
        if errorlevel 1 (
            "%SystemRoot%\System32\curl.exe" -fSL --retry 2 "https://npmmirror.com/mirrors/node/v22.14.0/node-v22.14.0-win-x64.zip" -o "%~dp0dist\.node-portable\node.zip"
        )
        if exist "%~dp0dist\.node-portable\node.zip" (
            "%SystemRoot%\System32\tar.exe" -xf "%~dp0dist\.node-portable\node.zip" -C "%~dp0dist\.node-portable"
            del /f /q "%~dp0dist\.node-portable\node.zip" >nul 2>nul
        )
    )
    if exist "%~dp0dist\.node-portable\node-v22.14.0-win-x64\node.exe" (
        set "NODE_BIN=%~dp0dist\.node-portable\node-v22.14.0-win-x64\node.exe"
    )
)

if "%NODE_BIN%"=="" (
    echo [提示] 自动获取运行组件失败，请检查网络连接，或直接从 GitHub Releases 下载便携压缩包解压双击 MuseCockpit.exe 使用。
    pause
    exit /b 1
)

"%NODE_BIN%" "%~dp0scripts\build-portable.js"
if errorlevel 1 (
    echo [错误] 初始化便携环境失败，请查看上方提示信息。
    pause
    exit /b 1
)

echo [Muse Cockpit] 初始化完成，正在启动主程序...
start "" "%PORTABLE_EXE%"
exit /b 0
