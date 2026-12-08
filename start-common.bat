@echo off
rem ============================================================
rem  Shared helpers for start-web.bat and start-desktop.bat.
rem  Not meant to be run directly. Usage:
rem    call "%~dp0start-common.bat" <step>
rem  Steps: env | install | build_bundle | need_installation
rem  Sets PNPM in the caller. On failure it prints why, pauses and
rem  returns exit code 1. No setlocal here on purpose: the variables
rem  must survive in the caller. ASCII only, see start-web.bat.
rem ============================================================
if "%~1"=="" exit /b 2
if not defined ROOT set "ROOT=%~dp0"
if not defined INSTALLATION set "INSTALLATION=%ROOT%apps\desktop\build\workdsh-runtime\profiles\kaiwu"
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

:build_bundle
echo rebuilding workdsh-bundle (tsc + client bundle) ...
call "%PNPM%" --filter workdsh-bundle build
if errorlevel 1 goto err_build
exit /b 0

:need_installation
if exist "%INSTALLATION%\profile-installation.json" exit /b 0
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
