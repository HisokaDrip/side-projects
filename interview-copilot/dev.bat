@echo off
setlocal
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo Node.js was not found on this PC.
  echo Install the LTS version from https://nodejs.org, then run dev.bat again.
  echo.
  pause
  exit /b 1
)

if not exist node_modules (
  echo Installing dependencies...
  call npm install
  if errorlevel 1 (
    echo.
    echo npm install failed. The first error above says why.
    pause
    exit /b 1
  )
)

call npm run dev
