@echo off
setlocal
set "ROOT=%~dp0"
set "ENV_DEV=%ROOT%.env.dev"
set "FRONTEND_DIR=%ROOT%frontend"
set "SERVER_PY=%ROOT%backend\server.py"

if exist "%ENV_DEV%" (
  for /f "usebackq eol=# tokens=1,* delims==" %%A in ("%ENV_DEV%") do (
    if not "%%A"=="" set "%%A=%%B"
  )
)

if "%TP_HOST%"=="" set "TP_HOST=127.0.0.1"
if "%TP_PORT%"=="" set "TP_PORT=8888"
if "%VITE_PORT%"=="" set "VITE_PORT=5173"
if "%TP_DATA_DIR%"=="" set "TP_DATA_DIR=%ROOT%data"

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

start "CellCAM Backend (:%TP_PORT%)" cmd /k "python -u "%SERVER_PY%" --host %TP_HOST% --port %TP_PORT% --no-browser"

for /f "delims=" %%B in ('where msedge chrome 2^>nul') do (
  set "APP_BROWSER=%%B"
  goto :open_dev_window
)
start /b cmd /c "timeout /t 2 /nobreak >nul & start "" http://localhost:%VITE_PORT%"
goto :run_vite

:open_dev_window
start /b cmd /c "timeout /t 2 /nobreak >nul & start "" "%APP_BROWSER%" --app=http://localhost:%VITE_PORT%"

:run_vite
pushd "%FRONTEND_DIR%"
call npm run dev -- --port %VITE_PORT%
set "VITE_EXIT=%errorlevel%"
popd
exit /b %VITE_EXIT%
