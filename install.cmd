@echo off
rem Installs enderpearl, or updates it to this source. Safe to run again at any time.
rem The old version keeps running until the new one has been built.
setlocal
cd /d "%~dp0"
if defined CARGO_HOME (set "BIN=%CARGO_HOME%\bin") else (set "BIN=%USERPROFILE%\.cargo\bin")

echo [1/4] Building
cargo build --release --locked || goto failed

echo [2/4] Stopping the running version, if there is one
target\release\enderpearl.exe --quit
ping -n 3 127.0.0.1 >nul

echo [3/4] Installing into %BIN%
cargo install --path . --locked --force --quiet || goto failed

echo [4/4] Adding enderpearl to the Start menu
powershell -NoProfile -Command "$s = (New-Object -ComObject WScript.Shell).CreateShortcut([Environment]::GetFolderPath('Programs') + '\enderpearl.lnk'); $s.TargetPath = $env:BIN + '\enderpearl.exe'; $s.WorkingDirectory = $env:USERPROFILE; $s.Description = 'Jump between VS Code projects, files and tabs'; $s.Save()" || goto failed

start "" "%BIN%\enderpearl.exe" --tray
echo Done. enderpearl is in the tray. Alt+E opens it.
exit /b 0

:failed
echo.
echo enderpearl was NOT installed. The messages above say why.
exit /b 1
