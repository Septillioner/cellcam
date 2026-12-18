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

python -u "%SERVER_PY%" --open-browser %*
if errorlevel 1 (
  echo CellCAM stopped with error code %errorlevel%.
  pause
  exit /b %errorlevel%
)
