@echo off
setlocal
cd /d "%~dp0"
title Mizan ERP - Build Offline Windows Installer (.exe)

echo ====================================================================
echo   Mizan ERP - Build Offline Windows x64 Installer (.exe)
echo ====================================================================
echo.

if not exist "package.json" (
  echo [ERROR] package.json was not found in:
  echo         %CD%
  echo.
  echo Extract the FULL "Mizan-ERP-Source-Package.zip" file first,
  echo open the "Mizan-ERP" folder, and double-click this file inside it.
  echo.
  pause
  exit /b 1
)

REM Auto-install Node.js 22 LTS if not present
where node >nul 2>nul
if errorlevel 1 (
  if exist "%ProgramFiles%\nodejs\node.exe" (
    set "PATH=%ProgramFiles%\nodejs;%PATH%"
  ) else (
    echo [INFO] Node.js not found. Installing Node.js 22 LTS automatically...
    echo.
    where winget >nul 2>nul
    if not errorlevel 1 (
      winget install --id OpenJS.NodeJS.LTS -e --accept-source-agreements --accept-package-agreements
    ) else (
      echo [INFO] Downloading Node.js 22 LTS installer via PowerShell...
      powershell -NoProfile -ExecutionPolicy Bypass -Command ^
        "Invoke-WebRequest -Uri 'https://nodejs.org/dist/v22.14.0/node-v22.14.0-x64.msi' -OutFile '%TEMP%\node22-setup.msi'; Start-Process msiexec.exe -Wait -ArgumentList '/i \"%TEMP%\node22-setup.msi\" /qb'"
    )

    if exist "%ProgramFiles%\nodejs\node.exe" (
      set "PATH=%ProgramFiles%\nodejs;%PATH%"
      echo [OK] Node.js installed successfully!
    ) else (
      echo [ERROR] Automatic Node.js install failed.
      echo Download Node.js 22 LTS manually from https://nodejs.org/
      pause
      exit /b 1
    )
  )
)

echo [INFO] Node.js version:
node -v
echo.

echo [1/4] Installing project dependencies...
call npm install --legacy-peer-deps --no-audit --no-fund
if errorlevel 1 goto :fail

echo [2/4] Installing Electron 35 (Node 22 + SQLite built-in) and electron-builder...
call npm install --legacy-peer-deps --no-audit --no-fund -D electron@35.7.5 electron-builder@25.1.8
if errorlevel 1 goto :fail

echo [3/4] Building React frontend and SQLite backend server...
call npm run build
if errorlevel 1 goto :fail

echo [4/4] Compiling Electron desktop launcher and packaging Windows x64 .exe...
call npx esbuild electron/main.ts --bundle --platform=node --format=cjs --external:electron --outfile=electron/dist/main.cjs
if errorlevel 1 goto :fail
call npx esbuild electron/preload.ts --bundle --platform=node --format=cjs --external:electron --outfile=electron/dist/preload.cjs
if errorlevel 1 goto :fail

REM Prevent Windows non-Admin winCodeSign macOS symlink error (exit status 2)
set "WCS_DIR=%LOCALAPPDATA%\electron-builder\Cache\winCodeSign\winCodeSign-2.6.0"
set "WCS_7Z=%TEMP%\winCodeSign-2.6.0.7z"
if not exist "%WCS_DIR%\rcedit-x64.exe" (
  echo [INFO] Preparing winCodeSign cache without macOS symlinks...
  if not exist "%LOCALAPPDATA%\electron-builder\Cache\winCodeSign" mkdir "%LOCALAPPDATA%\electron-builder\Cache\winCodeSign"
  if not exist "%WCS_7Z%" (
    powershell -NoProfile -ExecutionPolicy Bypass -Command "Invoke-WebRequest -Uri 'https://github.com/electron-userland/electron-builder-binaries/releases/download/winCodeSign-2.6.0/winCodeSign-2.6.0.7z' -OutFile '%WCS_7Z%'"
  )
  if exist "%CD%\node_modules\7zip-bin\win\x64\7za.exe" (
    if exist "%WCS_7Z%" (
      "%CD%\node_modules\7zip-bin\win\x64\7za.exe" x -y -bd "%WCS_7Z%" -o"%WCS_DIR%" -xr!darwin >nul
    )
  )
)

set "CSC_IDENTITY_AUTO_DISCOVERY=false"
call npx electron-builder --win nsis --x64 --publish never -c.win.signAndEditExecutable=false
if errorlevel 1 goto :fail

echo.
echo ====================================================================
echo   SUCCESS! 100%% OFFLINE Windows Installer (.exe) is ready:
echo   %CD%\release\Mizan-ERP-Setup-1.0.0-x64.exe
echo.
echo   Copy that single .exe file (USB / LAN) to Super Admin, Manager,
echo   and User PCs. It installs completely offline (NO browser, NO Node.js).
echo ====================================================================
explorer "%CD%\release"
pause
exit /b 0

:fail
echo.
echo [ERROR] Build failed. Check the message above and verify internet
echo         connection during this one-time build step.
pause
exit /b 1
