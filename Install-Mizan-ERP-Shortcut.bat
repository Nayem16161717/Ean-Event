@echo off
setlocal
title EAN Event - Instant Windows Desktop App Installer

echo ====================================================================
echo   EAN Event - Windows Desktop App Installer (Shared Cloud Database)
echo ====================================================================
echo.
set "APP_URL=https://ean-event.onrender.com"
set "EDGE=%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe"
if not exist "%EDGE%" set "EDGE=%ProgramFiles%\Microsoft\Edge\Application\msedge.exe"
if not exist "%EDGE%" set "EDGE=%ProgramFiles%\Google\Chrome\Application\chrome.exe"
if not exist "%EDGE%" set "EDGE=%ProgramFiles(x86)%\Google\Chrome\Application\chrome.exe"

if not exist "%EDGE%" (
  echo [INFO] Opening EAN Event in your default browser...
  start "" "%APP_URL%"
  echo Bookmark this URL or install Microsoft Edge / Chrome for standalone app mode.
  pause
  exit /b 0
)

powershell -NoProfile -ExecutionPolicy Bypass -Command ^
  "$shell = New-Object -ComObject WScript.Shell;" ^
  "$desktop = [Environment]::GetFolderPath('Desktop') + '\EAN Event.lnk';" ^
  "$startMenu = [Environment]::GetFolderPath('Programs') + '\EAN Event.lnk';" ^
  "foreach ($p in @($desktop, $startMenu)) {" ^
  "  $s = $shell.CreateShortcut($p);" ^
  "  $s.TargetPath = '%EDGE%';" ^
  "  $s.Arguments = '--app=%APP_URL%';" ^
  "  $s.Description = 'EAN Event Desktop Application (Shared Cloud Database)';" ^
  "  $s.Save();" ^
  "}"

echo [SUCCESS] EAN Event has been installed to:
echo   - Windows Desktop shortcut:  EAN Event
echo   - Windows Start Menu:        EAN Event
echo.
echo Launching EAN Event now...
start "" "%EDGE%" --app=%APP_URL%
timeout /t 3 >nul
exit /b 0
