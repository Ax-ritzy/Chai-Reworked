@echo off
setlocal enabledelayedexpansion
title Chai Lounge - Server Launcher
cd /d "%~dp0"

echo.
echo  =============================================
echo   Chai Lounge - Starting Backend ^& Frontend
echo  =============================================
echo.

where node >nul 2>&1
if errorlevel 1 (
  echo [ERROR] Node.js is not installed or not in PATH.
  echo         Install Node.js from https://nodejs.org/ and try again.
  pause
  exit /b 1
)

if not exist "node_modules" (
  echo [1/3] Installing dependencies...
  call npm install
  if errorlevel 1 (
    echo [ERROR] npm install failed.
    pause
    exit /b 1
  )
) else (
  echo [1/3] Dependencies OK.
)

if not exist ".env" (
  if exist ".env.example" (
    copy /y ".env.example" ".env" >nul
    echo [2/3] Created .env from .env.example.
  )
) else (
  echo [2/3] .env configuration found.
)

set "CHAI_PORT=3000"
if exist ".env" (
  for /f "usebackq tokens=1,* delims==" %%A in (".env") do (
    if /i "%%A"=="PORT" if not "%%B"=="" set "CHAI_PORT=%%B"
  )
)

netstat -ano -p tcp | findstr /R /C:":%CHAI_PORT% .*LISTENING" >nul 2>&1
if not errorlevel 1 (
  echo [WARN] Port %CHAI_PORT% is already in use.
  echo        Opening http://localhost:%CHAI_PORT%/ instead of launching a duplicate server.
  start "" "http://localhost:%CHAI_PORT%/"
  pause
  exit /b 0
)

echo [3/3] Starting Chai Lounge on http://localhost:%CHAI_PORT% ...
echo       Press Ctrl+C in this window to stop Chai Lounge.
echo.

start "" cmd /c "timeout /t 2 /nobreak >nul && start http://localhost:%CHAI_PORT%/"
node server.js
if errorlevel 1 (
  echo.
  echo [ERROR] Chai Lounge server exited with code %errorlevel%.
  pause
  exit /b %errorlevel%
)

echo.
echo Server stopped.
pause
