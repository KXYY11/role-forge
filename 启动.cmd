@echo off
setlocal
cd /d "%~dp0"

rem Optional machine-local override, gitignored: launch.local.cmd
if exist "launch.local.cmd" (
  call "launch.local.cmd"
  exit /b
)

set "NODE=node"
if defined ROLEFORGE_NODE set "NODE=%ROLEFORGE_NODE%"
if /i not "%NODE%"=="node" if not exist "%NODE%" goto :nonode
"%NODE%" -e "process.exit(0)" >nul 2>nul
if errorlevel 1 goto :nonode

start "role-forge server" "%NODE%" server.mjs
"%NODE%" -e "setTimeout(()=>process.exit(0),1500)"
if not defined ROLEFORGE_NO_BROWSER start "" "http://127.0.0.1:7810/"
echo.
echo role-forge started. If the browser did not open, use the address printed above.
echo Close the "role-forge server" window to stop the service.
endlocal
exit /b 0

:nonode
echo.
echo   [role-forge] Node.js not found.
echo   Running from source needs Node.js 22 or newer: https://nodejs.org/
echo   If it is installed but still fails, set ROLEFORGE_NODE to the full path of node.exe.
echo   Or use the portable zip from Releases: unzip and double-click, nothing to install.
echo.
pause
exit /b 1