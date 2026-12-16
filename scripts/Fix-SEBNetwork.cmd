@echo off
setlocal

set "FIX_SCRIPT=%~dp0Fix-SEBNetwork.ps1"
set "FIX_LAUNCHER=%~f0"

if not exist "%FIX_SCRIPT%" (
    echo ERROR: Fix-SEBNetwork.ps1 must be in the same folder as this file.
    pause
    exit /b 1
)

powershell.exe -NoProfile -Command "$principal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent()); if ($principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { exit 0 } else { exit 1 }"
if errorlevel 1 goto :elevate
goto :run

:elevate
echo Requesting Administrator permission...
powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "try { Start-Process -FilePath $env:FIX_LAUNCHER -Verb RunAs -ErrorAction Stop; exit 0 } catch { Write-Host 'Administrator permission was not granted.'; exit 1 }"
if errorlevel 1 (
    echo The repair was not started.
    pause
    exit /b 1
)
exit /b 0

:run
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%FIX_SCRIPT%"
set "RESULT=%ERRORLEVEL%"
if not "%RESULT%"=="0" echo The repair did not complete successfully.
pause
exit /b %RESULT%
