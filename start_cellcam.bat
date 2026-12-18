@echo off
setlocal
set "ROOT=%~dp0"
set "FRONTEND_DIR=%ROOT%frontend"
set "SERVER_PY=%ROOT%backend\server.py"

if not exist "%FRONTEND_DIR%\dist\index.html" (
  if not exist "%FRONTEND_DIR%\node_modules" (
    pushd "%FRONTEND_DIR%"
    call npm install
    if errorlevel 1 (
      popd
      pause
      exit /b 1
    )
    popd
  )
  pushd "%FRONTEND_DIR%"
  call npm run build
  if errorlevel 1 (
    popd
    pause
    exit /b 1
  )
  popd
)

echo %* | findstr /i "\-\-port" >nul
if errorlevel 1 (
  start /b cmd /c "timeout /t 2 /nobreak >nul & start "" http://localhost:8888"
)

python -u "%SERVER_PY%" %*
if errorlevel 1 (
  echo CellCAM stopped with error code %errorlevel%.
  pause
  exit /b %errorlevel%
)
