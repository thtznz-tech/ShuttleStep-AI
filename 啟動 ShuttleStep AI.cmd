@echo off
cd /d "%~dp0web" || (echo Cannot find ShuttleStep-AI & pause & exit /b 1)
node scripts\start-local.mjs %1
if errorlevel 1 pause
