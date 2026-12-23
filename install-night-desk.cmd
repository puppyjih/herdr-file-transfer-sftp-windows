@echo off
powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File "%~dp0install-night-desk.ps1" %*
exit /b %errorlevel%
