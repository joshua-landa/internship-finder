@echo off
rem Demo mode: fictional postings and profile; uploads and application tracking disabled.
cd /d "%~dp0"
where node >nul 2>nul || (echo Node.js 22.13 or newer is required: https://nodejs.org & pause & exit /b 1)
start "" cmd /c "timeout /t 2 >nul & start http://127.0.0.1:4318"
node server.js --demo
pause
