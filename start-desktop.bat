@echo off
rem Launch the kaiwu Desktop (Electron) shell: same as "start-web.bat desktop".
rem ASCII only, see start-web.bat.
call "%~dp0start-web.bat" desktop
exit /b %ERRORLEVEL%
