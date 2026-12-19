@echo off
title Mythos
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo  Node.js is not installed. Please install the LTS version from https://nodejs.org
  echo  then double-click this file again.
  echo.
  pause
  exit /b 1
)
for /f "tokens=1 delims=." %%v in ('node -v') do set NODEMAJOR=%%v
set NODEMAJOR=%NODEMAJOR:v=%
if %NODEMAJOR% LSS 22 (
  echo.
  echo  Mythos needs Node.js 22 or newer. You have:
  node -v
  echo  Please install the current LTS from https://nodejs.org
  echo.
  pause
  exit /b 1
)
node --disable-warning=ExperimentalWarning server\index.js
echo.
echo Mythos has stopped.
pause
