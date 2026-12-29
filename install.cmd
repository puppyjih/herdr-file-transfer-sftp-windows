@echo off
setlocal EnableExtensions DisableDelayedExpansion
rem Night Desk + Files. Per-user install, no PowerShell or elevation.
set "src=%~dp0"
set "dst=%HERDR_APP_HOME%"
if not defined dst set "dst=%USERPROFILE%\.config\herdr-app"
for %%D in ("%dst%") do set "dst=%%~fD"
set "HERDR_APP_HOME=%dst%"
set "copytool=%SystemRoot%\System32\robocopy.exe"
set "app=%LOCALAPPDATA%\Programs\herdr-app\herdr-app.exe"
if not exist "%app%" set "app=%ProgramFiles%\herdr-app\herdr-app.exe"
if not exist "%app%" for %%E in (herdr-app.exe) do set "app=%%~$PATH:E"
set "modules=files-transfer-windows night-desk-activity night-desk-brand night-desk-pane night-desk-spaces night-desk-status night-desk-switcher night-desk-projects night-desk-tabs night-desk-menu night-desk-new-menu night-desk-picker"
set "backup="
set "activate=yes"
set "filesOnly="
set "pauseOnError=yes"

:options
if "%~1"=="" goto validate
if /i "%~1"=="--no-activate" (
    set "activate="
    set "pauseOnError="
) else if /i "%~1"=="--files-only" (
    set "modules=files-transfer-windows"
    set "filesOnly=yes"
    set "activate="
) else if /i "%~1"=="--help" (
    echo Usage: install.cmd [--no-activate] [--files-only]
    echo Default: Install or update Night Desk and Files for this Windows user.
    echo --no-activate   Do not switch layouts or pause on errors.
    echo --files-only    Update an existing Files module, keeping the current layout.
    exit /b 0
) else (
    echo Unknown option. Run install.cmd --help.
    exit /b 2
)
shift
goto options

:validate
echo Night Desk ^| Herdr Desktop
echo Target: "%dst%"
if not exist "%copytool%" (
    echo ERROR: Windows Robocopy is unavailable.
    goto failed
)
if not exist "%dst%\layouts\main.json" (
    echo ERROR: Start Herdr Desktop once as this Windows user, then run install.cmd again.
    goto failed
)
if defined filesOnly if not exist "%dst%\mods\files-transfer-windows\mod.json" (
    echo ERROR: Files is not installed here. Run install.cmd without --files-only first.
    goto failed
)
for %%M in (%modules%) do (
    if not exist "%src%mods\%%M\main.js" goto incomplete
    if not exist "%src%mods\%%M\mod.json" goto incomplete
)
for %%F in (explorer.js browser.js transfers.js icons.js ssh.js windows.js windows.ps1 windows-remote.ps1 archive.js archive.ps1 archive.py ui\zip.svg icons\folder.svg) do (
    if not exist "%src%mods\files-transfer-windows\%%F" goto incomplete
)
if not defined filesOnly (
    if not exist "%src%layouts\night-desk.json" goto incomplete
    if not exist "%src%themes\night-desk.json" goto incomplete
    for %%F in (sessions.py tools.js monitor.js recover.ps1 inbox.js) do (
        if not exist "%src%mods\night-desk-status\%%F" goto incomplete
    )
    if not exist "%src%mods\night-desk-projects\model.js" goto incomplete
    for %%F in (portraits\0.png scene.js board.js office.js characters.js) do (
        if not exist "%src%mods\night-desk-activity\%%F" goto incomplete
    )
)
for %%D in ("%src%.") do if /i "%%~fD"=="%dst%" (
    echo ERROR: Extract the download outside the Herdr settings folder.
    goto failed
)

rem Back up all existing modules before replacing any. No mirrors or deletes.
set "backup=%dst%\data\night-desk-installer\backup-cmd-%RANDOM%-%RANDOM%"
if exist "%backup%" goto failed
for %%M in (%modules%) do if exist "%dst%\mods\%%M\" (
    call :backupModule %%M
    if errorlevel 1 goto failed
)
if exist "%backup%\" echo Backup: "%backup%"

echo Installing modules...
for %%M in (%modules%) do (
    call :installModule %%M
    if errorlevel 1 goto failed
)
if defined filesOnly goto done
rem Keep existing panel sizes, local customizations and shortcut overrides.
for %%D in (themes layouts) do (
    if not exist "%dst%\%%D\" mkdir "%dst%\%%D"
    if not exist "%dst%\%%D\" goto failed
    if not exist "%dst%\%%D\night-desk.json" (
        copy /b /y "%src%%%D\night-desk.json" "%dst%\%%D\night-desk.json" >nul
        if errorlevel 1 goto failed
    )
)

:done
echo Installation complete.
if not defined activate exit /b 0
if defined app if exist "%app%" (
    "%app%" do layout.switch --name night-desk >nul 2>&1
    if not errorlevel 1 (
        echo Night Desk is active.
        exit /b 0
    )
)
echo Open Herdr Desktop and choose Settings ^> Look ^> night-desk.
pause
exit /b 0

:backupModule
"%copytool%" "%dst%\mods\%~1" "%backup%\mods\%~1" /E /XJ /R:1 /W:1 /NFL /NDL /NJH /NJS /NP
if errorlevel 8 exit /b 1
exit /b 0

:installModule
echo   %~1
"%copytool%" "%src%mods\%~1" "%dst%\mods\%~1" /E /XJ /IS /IT /R:1 /W:1 /NFL /NDL /NJH /NJS /NP /XD __pycache__ /XF *.pyc *.d.ts jsconfig.json
if errorlevel 8 exit /b 1
if defined app if exist "%app%" (
    "%app%" check "%dst%\mods\%~1"
    if errorlevel 1 exit /b 1
)
exit /b 0

:incomplete
echo ERROR: Missing package files. Extract the entire ZIP before running install.cmd.
:failed
if defined backup if exist "%backup%\" echo Backup: "%backup%"
echo Installation did not finish. Check the paths and errors above.
if defined pauseOnError pause
exit /b 1
