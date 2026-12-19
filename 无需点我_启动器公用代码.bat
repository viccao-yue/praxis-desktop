@echo off
chcp 65001 >nul
setlocal enableextensions

rem Pure ASCII on purpose: Windows cmd.exe corrupts UTF-8 byte offsets in .bat files.
rem Shared launcher logic lives in scripts\start-launcher.mjs.

set "ROOT=%~dp0"
cd /d "%ROOT%"

where node >nul 2>nul
if errorlevel 1 goto err_no_node

if "%~1"=="" goto direct_run
node "%ROOT%scripts\start-launcher.mjs" %*
exit /b %ERRORLEVEL%

:direct_run
node "%ROOT%scripts\start-launcher.mjs" direct-common
exit /b %ERRORLEVEL%

:err_no_node
powershell -NoProfile -ExecutionPolicy Bypass -File "%ROOT%scripts\no-node-hint.ps1"
exit /b 1
