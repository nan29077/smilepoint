@echo off
chcp 65001 >nul
title 스마일포인트 서버 종료
cd /d "%~dp0"

set "PORT=3070"
if exist ".env" (
  for /f "tokens=1,* delims==" %%a in ('findstr /b /c:"PORT=" ".env"') do set "PORT=%%b"
)

rem 포트를 쓰는 프로세스를 모두 종료하고 실제로 꺼졌는지 확인 (권한이 부족하면 관리자 권한으로 다시 시도)
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0tools\server-control.ps1" -Action stop -Port %PORT%
if errorlevel 1 (
  pause
  exit /b 1
)
timeout /t 3 >nul
