@echo off
cd /d "%~dp0"
if exist "runtime\node.exe" set "PATH=%~dp0runtime;%PATH%"
node scripts\restart.mjs %*
if errorlevel 1 pause
