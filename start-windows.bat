@echo off
title College Starter Activities Server
echo ==================================================
echo   College Starter Activities (Self-Contained)
echo ==================================================
echo.
where node >nul 2>nul
if %ERRORLEVEL% NEQ 0 (
  echo [ERROR] Node.js 22+ is required to run the live classroom server.
  echo Download from https://nodejs.org/ ^(LTS 22+^) and re-run this script.
  echo.
  echo Tip: For single-browser GUI testing with zero install, just double-click index.html!
  pause
  exit /b 1
)

echo Starting server on port 3000...
echo Teacher Console: http://localhost:3000/teacher
echo Classroom Board: http://localhost:3000/board/DEMO
echo Simulator Hub:   http://localhost:3000/
echo.
echo For student phones on the same Wi-Fi, find your IPv4 address below:
ipconfig | findstr /i "IPv4"
echo.
start "" http://localhost:3000/
node server.mjs
pause
