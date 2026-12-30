@echo off
setlocal EnableDelayedExpansion

if "%~1"=="" (
  echo Usage: node22 ^<command^> [args...]
  echo Example: node22 npm test
  echo          node22 npm run build
  endlocal & exit /b 1
)

set "NVM_DIR=%NVM_HOME%"
if "%NVM_DIR%"=="" set "NVM_DIR=%LOCALAPPDATA%\nvm"

set "NODE22_DIR="
if exist "%NVM_DIR%" (
  for /f "delims=" %%D in ('dir /b /ad /o-n "%NVM_DIR%\v22.*" 2^>nul') do (
    if not defined NODE22_DIR set "NODE22_DIR=%NVM_DIR%\%%D"
  )
)

if not defined NODE22_DIR (
  echo [Error] Node.js v22.x not found in "%NVM_DIR%".
  endlocal & exit /b 1
)

set "PATH=%NODE22_DIR%;%PATH%"
call %*
set "EXIT_CODE=%ERRORLEVEL%"
endlocal & exit /b %EXIT_CODE%
