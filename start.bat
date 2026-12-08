@echo off
setlocal EnableExtensions

cd /d "%~dp0"

rem A machine-wide Rust install earlier on PATH would bypass rust-toolchain.toml.
rem rustup's shims honor the pin, so they go first when present.
if exist "%USERPROFILE%\.cargo\bin\rustup.exe" set "PATH=%USERPROFILE%\.cargo\bin;%PATH%"

where node.exe >nul 2>&1 || (
  echo Node.js is required to bootstrap pnpm. Install any current release from https://nodejs.org/.
  goto :failed
)
where cargo.exe >nul 2>&1 || (
  echo Rust is required. Install rustup from https://rustup.rs/.
  goto :failed
)

rem package.json pins the exact pnpm release; pnpm then downloads the project's
rem pinned Node runtime (devEngines), so the machine-wide Node only runs npx.
for /f "usebackq delims=" %%V in (`node -p "require('./package.json').packageManager.split('@')[1]"`) do set "PNPM=%%V"
if not defined PNPM (
  echo package.json must declare packageManager as pnpm@version.
  goto :failed
)

echo Installing the locked dependencies with pnpm %PNPM%...
call npx --yes pnpm@%PNPM% install --frozen-lockfile || goto :failed

rem The installed LanDrop owns TCP 29171. A development build started beside it
rem cannot receive until the installed app is closed from its tray menu.
echo Starting LanDrop...
call npx --yes pnpm@%PNPM% desktop:dev
set "EXIT_CODE=%ERRORLEVEL%"
echo.
echo LanDrop stopped with exit code %EXIT_CODE%.
pause
exit /b %EXIT_CODE%

:failed
echo.
pause
exit /b 1
