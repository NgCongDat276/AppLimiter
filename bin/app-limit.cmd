@echo off
setlocal EnableDelayedExpansion

set "NVM_DIR=%NVM_HOME%"
if "%NVM_DIR%"=="" set "NVM_DIR=%LOCALAPPDATA%\nvm"

set "NODE22_DIR="
if exist "%NVM_DIR%" (
  for /f "delims=" %%D in ('dir /b /ad /o-n "%NVM_DIR%\v22.*" 2^>nul') do (
    if not defined NODE22_DIR set "NODE22_DIR=%NVM_DIR%\%%D"
  )
)

if defined NODE22_DIR (
  set "NODE_EXE=%NODE22_DIR%\node.exe"
) else (
  set "NODE_EXE=node"
)

set "CLI_JS=%~dp0..\dist\cli.js"
if not exist "%CLI_JS%" (
  echo [Error] Built CLI not found at "%CLI_JS%".
  echo Run "bin\node22.cmd npm run build" first.
  endlocal & exit /b 1
)

"%NODE_EXE%" "%CLI_JS%" %*
set "EXIT_CODE=%ERRORLEVEL%"
endlocal & exit /b %EXIT_CODE%
