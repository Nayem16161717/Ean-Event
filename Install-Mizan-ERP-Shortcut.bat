@echo off
setlocal
title Mizan ERP - Instant Windows Desktop App Installer

echo ====================================================================
echo   Mizan ERP - Windows Desktop App Installer (NO Node.js Required!)
echo ====================================================================
echo.
set "APP_URL=https://ais-pre-y35gsgniqeoutulmlu2wzk-304719728709.europe-west1.run.app"
set "EDGE=%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe"
if not exist "%EDGE%" set "EDGE=%ProgramFiles%\Microsoft\Edge\Application\msedge.exe"
if not exist "%EDGE%" set "EDGE=%ProgramFiles%\Google\Chrome\Application\chrome.exe"
if not exist "%EDGE%" set "EDGE=%ProgramFiles(x86)%\Google\Chrome\Application\chrome.exe"

if not exist "%EDGE%" (
  echo [INFO] Opening Mizan ERP in your default browser...
  start "" "%APP_URL%"
  echo.
  echo Bookmark this URL or install Microsoft Edge / Chrome for standalone app mode.
  pause
  exit /b 0
)

powershell -NoProfile -ExecutionPolicy Bypass -Command ^
  "$shell = New-Object -ComObject WScript.Shell;" ^
  "$desktop = [Environment]::GetFolderPath('Desktop') + '\Mizan ERP.lnk';" ^
  "$startMenu = [Environment]::GetFolderPath('Programs') + '\Mizan ERP.lnk';" ^
  "foreach ($p in @($desktop, $startMenu)) {" ^
  "  $s = $shell.CreateShortcut($p);" ^
  "  $s.TargetPath = '%EDGE%';" ^
  "  $s.Arguments = '--app=%APP_URL%';" ^
  "  $s.Description = 'Mizan ERP Desktop Application';" ^
  "  $s.Save();" ^
  "}"

echo [SUCCESS] Mizan ERP has been installed to:
echo   - Windows Desktop shortcut:  Mizan ERP
echo   - Windows Start Menu:        Mizan ERP
echo.
echo Works on Super Admin, Manager, and all User PCs (Windows 10 / 11).
echo Launching Mizan ERP now...
start "" "%EDGE%" --app=%APP_URL%
timeout /t 3 >nul
exit /b 0
