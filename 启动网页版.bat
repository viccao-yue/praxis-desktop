@echo off
chcp 65001 >nul
setlocal enableextensions

rem Pure ASCII on purpose: Windows cmd.exe corrupts UTF-8 byte offsets in .bat files.
rem All Chinese UI, checks, sync, and single-Ctrl+C exit live in scripts\start-launcher.mjs.

set "ROOT=%~dp0"
cd /d "%ROOT%"

rem Change PORT below if 39077 is busy. Keep BIND on 127.0.0.1 (loopback only).
set "PORT=39077"
set "BIND=127.0.0.1"

where node >nul 2>nul
if errorlevel 1 goto err_no_node

node "%ROOT%scripts\start-launcher.mjs" web --port %PORT% --bind %BIND% %*
exit /b %ERRORLEVEL%

:err_no_node
powershell -NoProfile -ExecutionPolicy Bypass -File "%ROOT%scripts\no-node-hint.ps1"
exit /b 1
