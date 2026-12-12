@echo off
setlocal
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo Node.js was not found on this PC.
  echo Install the LTS version from https://nodejs.org, then run build.bat again.
  echo.
  pause
  exit /b 1
)

for /f "tokens=1 delims=." %%v in ('node -p "process.versions.node"') do set NODE_MAJOR=%%v
if %NODE_MAJOR% LSS 20 (
  echo.
  echo Node.js 20 or newer is required. This PC has:
  node --version
  echo Install the LTS version from https://nodejs.org, then run build.bat again.
  echo.
  pause
  exit /b 1
)

echo Installing dependencies...
call npm install
if errorlevel 1 goto failed

echo.
echo Building the Windows installer...
call npm run build:win
if errorlevel 1 goto failed

echo.
echo Done. The installer is in the dist folder.
start "" "%~dp0dist"
pause
exit /b 0

:failed
echo.
echo The build failed. The first error above says why.
pause
exit /b 1
