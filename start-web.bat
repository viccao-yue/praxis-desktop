@echo off
setlocal enableextensions
title praxis neo

rem ============================================================
rem  praxis neo launcher (ASCII only: a batch file with non-ASCII
rem  text corrupts cmd's own file parsing on a non-UTF-8 console)
rem
rem    start-web.bat          ensure env (pnpm install) + start the Web front door
rem    start-web.bat check    environment check only
rem    start-web.bat build    rebuild workdsh-bundle first, then start
rem    start-web.bat desktop  ensure env + build and launch the Electron shell
rem
rem  Requires Node.js >= 24.9.0, pnpm 11.28.5, and the member-host
rem  installation at apps\desktop\build\workdsh-runtime\profiles\kaiwu.
rem ============================================================

set "ROOT=%~dp0"
cd /d "%ROOT%"
set "PORT=39077"
set "BIND=127.0.0.1"
set "URL=http://%BIND%:%PORT%/"
set "HEALTH=%URL%health"
set "INSTALLATION=%ROOT%apps\desktop\build\workdsh-runtime\profiles\kaiwu"
set "MODE=%~1"

echo.
echo === praxis neo ===
echo repo: %ROOT%
echo.

rem ---------- 1. environment ----------
echo [1/3] checking node and pnpm ...
where node >nul 2>nul
if errorlevel 1 goto err_no_node
node -e "const v=process.versions.node.split('.').map(Number);process.exit(v[0]>24||(v[0]===24&&v[1]>=9)?0:1)"
if errorlevel 1 goto err_old_node
for /f "delims=" %%v in ('node -v') do echo         node %%v

set "PNPM="
where pnpm >nul 2>nul && set "PNPM=pnpm"
if not defined PNPM if exist "%ROOT%node_modules\.bin\pnpm.cmd" set "PNPM=%ROOT%node_modules\.bin\pnpm.cmd"
if not defined PNPM goto err_no_pnpm
for /f "delims=" %%v in ('call "%PNPM%" -v 2^>nul') do echo         pnpm %%v

if /i "%MODE%"=="check" goto done_check
if /i "%MODE%"=="desktop" goto run_desktop
if /i "%MODE%"=="build" goto rebuild
goto ensure_deps

rem ---------- 2a. optional rebuild ----------
:rebuild
echo.
echo [2/3] rebuilding workdsh-bundle (tsc + client bundle) ...
call "%PNPM%" --filter workdsh-bundle build
if errorlevel 1 goto err_build

rem ---------- 2. dependencies ----------
:ensure_deps
echo.
echo [2/3] ensuring dependencies (pnpm install --frozen-lockfile) ...
call "%PNPM%" install --frozen-lockfile
if errorlevel 1 goto err_install

if not exist "%INSTALLATION%\profile-installation.json" goto err_no_installation

rem ---------- 3. Web front door ----------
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

rem ---------- branches ----------
:already_running
echo the front door is already running at %URL% - opening the browser.
if not "%PRAXIS_NO_OPEN%"=="1" start "" "%URL%"
exit /b 0

:done_check
echo.
echo environment OK. run start-web.bat to launch the Web front door.
exit /b 0

:run_desktop
echo.
echo [2/3] ensuring dependencies (pnpm install --frozen-lockfile) ...
call "%PNPM%" install --frozen-lockfile
if errorlevel 1 goto err_install
if not exist "%INSTALLATION%\profile-installation.json" goto err_no_installation
echo.
echo [3/3] building and launching the Electron shell (pnpm dev) ...
call "%PNPM%" dev
exit /b %ERRORLEVEL%

rem ---------- errors ----------
:err_no_node
echo.
echo [error] node.exe not found. Install Node.js 24 (^>= 24.9.0) and put it on PATH.
pause
exit /b 1

:err_old_node
echo.
echo [error] Node.js is too old. This repository needs ^>= 24.9.0.
pause
exit /b 1

:err_no_pnpm
echo.
echo [error] pnpm not found. Install 11.28.5 with: npm i -g pnpm@11.28.5
echo         Do not wrap it in corepack: it re-enters corepack in lifecycle
echo         scripts and trips the packageManager version gate.
pause
exit /b 1

:err_install
echo.
echo [error] pnpm install --frozen-lockfile failed; the output above says why.
echo         If you just edited a package.json, run pnpm install without
echo         --frozen-lockfile at the repository root first.
pause
exit /b 1

:err_build
echo.
echo [error] rebuilding workdsh-bundle failed; see the tsc / bundle output above.
pause
exit /b 1

:err_no_installation
echo.
echo [error] the member-host installation does not exist yet:
echo         %INSTALLATION%
echo.
echo Desktop builds it once and every Web start reuses it. First run, in order
echo (takes a while):
echo         pnpm run build:packages
echo         node apps/desktop/scripts/pack-workdsh-profile.mjs packages
echo         pnpm --filter dsh-plugin-desktop run prepare:workdsh-runtime
echo Full packaging including the installer: pnpm release:pack
pause
exit /b 1

:err_port_busy
echo.
echo [error] port %PORT% is taken by something that is not the praxis front door.
echo         Change PORT at the top of start-web.bat, or stop that process first.
pause
exit /b 1
