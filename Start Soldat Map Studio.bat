@echo off
chcp 65001 >nul
title Soldat Map Studio
cd /d "%~dp0"

echo ============================================================
echo   SOLDAT MAP STUDIO
echo ============================================================

rem The download for Windows brings its own Node.js
if exist "runtime\node.exe" set "PATH=%~dp0runtime;%PATH%"

where node >nul 2>nul
if errorlevel 1 (
    echo [ERROR] Node.js not found. Install Node.js 22.13 or newer: https://nodejs.org
    pause
    exit /b 1
)

rem The map index database uses the built-in node:sqlite module (available without flags since Node 22.13)
node -e "require('node:sqlite')" >nul 2>nul
if errorlevel 1 (
    echo [ERROR] This Node.js version has no built-in node:sqlite module.
    echo         Install Node.js 22.13 or newer: https://nodejs.org
    pause
    exit /b 1
)

node scripts\needs-install.mjs
if errorlevel 1 (
    echo [1/3] Installing libraries...
    rem npm also ends with negative numbers, which "if errorlevel 1" does not see
    call npm.cmd install || (
        echo [ERROR] Installing the libraries failed.
        pause
        exit /b 1
    )
)

set NEED_BUILD=0
if "%~1"=="--rebuild" set NEED_BUILD=1
node scripts\needs-build.mjs || set NEED_BUILD=1

if "%NEED_BUILD%"=="1" (
    echo [2/3] Building the app interface ^(new sources detected^)...
    call npm.cmd run build || (
        echo [ERROR] Building the interface failed.
        pause
        exit /b 1
    )
)

echo [3/3] Starting Soldat Map Studio ...
node scripts\serve.mjs --open || pause
