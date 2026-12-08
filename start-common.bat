@echo off
rem ============================================================
rem  Shared helpers for start-web.bat and start-desktop.bat.
rem  Not meant to be run directly. Usage:
rem    call "%~dp0start-common.bat" <step>
rem  Steps: env | install | sync
rem  Sets PNPM in the caller. On failure it prints why, pauses and
rem  returns exit code 1. No setlocal here on purpose: the variables
rem  must survive in the caller. ASCII only, see start-web.bat.
rem ============================================================
if "%~1"=="" exit /b 2
if not defined ROOT set "ROOT=%~dp0"
goto %~1

:env
echo checking node and pnpm ...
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
exit /b 0

:install
echo ensuring dependencies (pnpm install --frozen-lockfile) ...
call "%PNPM%" install --frozen-lockfile
if errorlevel 1 goto err_install
exit /b 0

:sync
rem Rebuilds only what changed; the first run builds everything (minutes).
echo syncing the installation root with the sources (pnpm runtime) ...
node "%ROOT%scripts\sync-runtime.mjs"
if errorlevel 1 goto err_sync
exit /b 0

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

:err_sync
echo.
echo [error] the installation root could not be synced; the line above says why.
pause
exit /b 1
