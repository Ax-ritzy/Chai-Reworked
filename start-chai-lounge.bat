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

echo [3/3] Starting Chai Lounge on http://localhost:3000 ...
echo       Press Ctrl+C in this window to stop Chai Lounge.
echo.

start "" cmd /c "timeout /t 2 /nobreak >nul && start http://localhost:3000/"
node server.js

echo.
echo Server stopped.
pause
