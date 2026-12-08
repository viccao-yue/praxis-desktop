@echo off
setlocal enableextensions
title praxis neo desktop

rem ============================================================
rem  Dev-mode Desktop (Electron) only: runs "pnpm dev", no packaging.
rem    start-desktop.bat          ensure env + launch
rem    start-desktop.bat check    environment check only
rem  Shared steps live in start-common.bat. ASCII only.
rem ============================================================

set "ROOT=%~dp0"
cd /d "%ROOT%"
set "COMMON=%ROOT%start-common.bat"

echo.
echo === praxis neo desktop (dev) ===
echo.

echo [1/3] environment
call "%COMMON%" env
if errorlevel 1 exit /b 1
if /i "%~1"=="check" (
  echo.
  echo environment OK.
  exit /b 0
)

echo.
echo [2/3] dependencies
call "%COMMON%" install
if errorlevel 1 exit /b 1
call "%COMMON%" need_installation
if errorlevel 1 exit /b 1

echo.
echo [3/3] launching the Electron shell (pnpm dev) ...
call "%PNPM%" dev
exit /b %ERRORLEVEL%
