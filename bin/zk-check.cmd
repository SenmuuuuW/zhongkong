@echo off
setlocal
node "%~dp0..\lib\zk-check.mjs" %*
exit /b %ERRORLEVEL%
