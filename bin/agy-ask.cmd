@echo off
setlocal
if exist "%~dp0..\runtime\node.exe" goto bundled
node "%~dp0..\lib\zk.mjs" gemini %*
exit /b %ERRORLEVEL%
:bundled
"%~dp0..\runtime\node.exe" "%~dp0..\lib\zk.mjs" gemini %*
exit /b %ERRORLEVEL%
