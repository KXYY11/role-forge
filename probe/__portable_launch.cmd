@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"
set "NODE=%~dp0runtime\node\node.exe"
if not exist "%NODE%" (
  echo [role-forge] Missing bundled runtime: runtime\node\node.exe
  pause
  exit /b 1
)
"%NODE%" "%~dp0runtime\pick-port.cjs" > "%~dp0runtime\current-port.txt"
if errorlevel 1 (
  echo [role-forge] No free port from 7810 to 7830.
  pause
  exit /b 1
)
set /p PORT=<"%~dp0runtime\current-port.txt"
if not defined PORT (
  echo [role-forge] Could not pick a port.
  pause
  exit /b 1
)
start "role-forge server" "%NODE%" server.mjs
"%NODE%" -e "setTimeout(()=>process.exit(0),1500)"
if not defined ROLEFORGE_NO_BROWSER start "" "http://127.0.0.1:%PORT%/"
echo role-forge: http://127.0.0.1:%PORT%/
echo Close the role-forge server window to stop.
endlocal
