@echo off
setlocal
title StageTrellis
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo  Node.js is not installed yet.
  echo  Opening the download page. Install the version marked LTS,
  echo  then double-click this file again.
  echo.
  start "" https://nodejs.org
  pause
  exit /b 1
)

echo %~dp0 | find /i "OneDrive" >nul
if not errorlevel 1 (
  echo.
  echo  Note: this folder is inside OneDrive, which can break the first-time setup.
  echo  If setup fails, move the stagetrellis folder to somewhere like C:\Users\YourName and try again.
  echo.
)

if not exist "node_modules\atem-connection" (
  echo.
  echo  First-time setup: downloading the ATEM library. This takes about a minute...
  echo.
  call npm install --omit=dev --no-audit --no-fund
  if errorlevel 1 (
    echo.
    echo  Setup did not finish. Check your internet connection and try again.
    echo  If this folder is in OneDrive or Downloads, move it to C:\Users\YourName first.
    echo.
    pause
    exit /b 1
  )
)

call npm start
if errorlevel 1 (
  echo.
  echo  StageTrellis stopped unexpectedly. The message above says why.
  echo  Press any key to close this window.
  pause >nul
)
exit /b 0
