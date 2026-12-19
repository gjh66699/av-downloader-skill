@echo off
setlocal
chcp 65001 >nul
set "SDL_DIR=%~dp0"
if not exist "%SDL_DIR%bin\node.exe" goto install
if not exist "%SDL_DIR%bin\yt-dlp.exe" goto install
if not exist "%SDL_DIR%bin\ffmpeg.exe" goto install
goto run
:install
powershell -NoProfile -ExecutionPolicy Bypass -File "%SDL_DIR%scripts\bootstrap.ps1"
if errorlevel 1 exit /b 1
:run
"%SDL_DIR%bin\node.exe" "%SDL_DIR%scripts\sdl.mjs" %*
exit /b %ERRORLEVEL%
