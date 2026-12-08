@echo off
setlocal enableextensions
title praxis neo web

rem ============================================================
rem  Web front door only (no Desktop). ASCII only: a batch file
rem  with non-ASCII text corrupts cmd's own file parsing on a
rem  non-UTF-8 console.
rem
rem    start-web.bat          ensure env (pnpm install) + start the Web front door
rem    start-web.bat check    environment check only
rem    start-web.bat build    rebuild workdsh-bundle first, then start
rem
rem  Desktop dev mode: start-desktop.bat. Shared steps: start-common.bat.
rem  Requires Node.js >= 24.9.0, pnpm 11.28.5, and the member-host
rem  installation at apps\desktop\build\workdsh-runtime\profiles\kaiwu.
rem ============================================================

set "ROOT=%~dp0"
cd /d "%ROOT%"
set "COMMON=%ROOT%start-common.bat"
set "PORT=39077"
set "BIND=127.0.0.1"
set "URL=http://%BIND%:%PORT%/"
set "HEALTH=%URL%health"
set "MODE=%~1"

echo.
echo === praxis neo web ===
echo repo: %ROOT%
echo.

echo [1/3] environment
call "%COMMON%" env
if errorlevel 1 exit /b 1
if /i "%MODE%"=="check" (
  echo.
  echo environment OK. run start-web.bat to launch the Web front door.
  exit /b 0
)

echo.
echo [2/3] dependencies
if /i "%MODE%"=="build" (
  call "%COMMON%" build_bundle
  if errorlevel 1 exit /b 1
)
call "%COMMON%" install
if errorlevel 1 exit /b 1
call "%COMMON%" need_installation
if errorlevel 1 exit /b 1

echo.
echo [3/3] starting the Web front door at %URL%
echo.

node -e "fetch('%HEALTH%').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))" >nul 2>nul
if not errorlevel 1 goto already_running

node -e "const s=require('node:net').connect({port:%PORT%,host:'%BIND%'});s.on('connect',()=>process.exit(0));s.on('error',()=>process.exit(1))" >nul 2>nul
if not errorlevel 1 goto err_port_busy

if not "%PRAXIS_NO_OPEN%"=="1" start "" /b powershell -NoProfile -ExecutionPolicy Bypass -Command "for($i=0;$i -lt 120;$i++){try{$r=Invoke-WebRequest '%HEALTH%' -UseBasicParsing -TimeoutSec 2;if($r.StatusCode -eq 200){Start-Process '%URL%';exit}}catch{};Start-Sleep -Milliseconds 500}"

call "%PNPM%" --filter workdsh-web run start --port %PORT% --bind %BIND%
set "CODE=%ERRORLEVEL%"
echo.
echo front door exited (code %CODE%). Ctrl+C is a normal stop; member hosts end with it.
if not "%CODE%"=="0" pause
exit /b %CODE%

:already_running
echo the front door is already running at %URL% - opening the browser.
if not "%PRAXIS_NO_OPEN%"=="1" start "" "%URL%"
exit /b 0

:err_port_busy
echo.
echo [error] port %PORT% is taken by something that is not the praxis front door.
echo         Change PORT at the top of start-web.bat, or stop that process first.
pause
exit /b 1
