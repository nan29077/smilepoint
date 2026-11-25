@echo off
chcp 65001 >nul
title 스마일포인트 미리보기 서버
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 goto :nonode

set "PORT=3070"
if exist ".env" (
  for /f "tokens=1,* delims==" %%a in ('findstr /b /c:"PORT=" ".env"') do set "PORT=%%b"
)
set "CTL=powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0tools\server-control.ps1""

rem 포트 상태: 0 비어 있음 / 2 스마일포인트 서버가 이미 실행 중 / 3 다른 프로그램이 사용 중
%CTL% -Action status -Port %PORT%
set "STATE=%errorlevel%"
if "%STATE%"=="2" goto :running
if "%STATE%"=="3" goto :busy
goto :start

:running
echo.
echo 미리보기 서버가 이미 다른 창이나 백그라운드에서 실행 중입니다.
echo   [R] 기존 서버를 끄고 이 창에서 다시 실행 - 최신 코드 반영, 5초 뒤 자동 선택
echo   [O] 브라우저만 열기
choice /c RO /t 5 /d R /n /m "선택하세요 [R/O]: "
if errorlevel 2 goto :openonly
echo.
%CTL% -Action stop -Port %PORT%
if errorlevel 1 goto :stopfail
goto :start

:start
echo.
echo ==============================================
echo   스마일포인트 미리보기 : http://localhost:%PORT%
echo   종료: 이 창에서 Ctrl+C, 창 닫기, 또는 서버종료.bat
echo ==============================================
start "" /min powershell -NoProfile -WindowStyle Hidden -Command "Start-Sleep -Seconds 2; Start-Process 'http://localhost:%PORT%'"
node server.mjs
echo.
echo 서버가 종료되었습니다.
pause
exit /b 0

:openonly
start "" "http://localhost:%PORT%"
exit /b 0

:busy
echo.
echo [안내] 포트 %PORT% 를 스마일포인트가 아닌 다른 프로그램이 쓰고 있어 서버를 시작할 수 없습니다.
echo   서버종료.bat 으로 종료하거나, .env 파일에 PORT=3071 처럼 다른 포트를 지정해 주세요.
pause
exit /b 1

:stopfail
echo.
echo [안내] 기존 서버를 끄지 못해 새로 시작하지 않았습니다. 위 안내를 확인해 주세요.
pause
exit /b 1

:nonode
echo [오류] Node.js가 설치되어 있지 않습니다. https://nodejs.org 에서 22 이상 버전을 설치해 주세요.
pause
exit /b 1
