@echo off
setlocal
set "ROOT=%~dp0"
set "FRONTEND_DIR=%ROOT%frontend"
set "SERVER_PY=%ROOT%backend\server.py"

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

python -m PyInstaller --version >nul 2>&1
if errorlevel 1 (
  python -m pip install pyinstaller
  if errorlevel 1 (
    echo Failed to install PyInstaller.
    pause
    exit /b 1
  )
)

pushd "%ROOT%"
python -m PyInstaller ^
  --noconfirm ^
  --clean ^
  --onefile ^
  --name CellCAM ^
  --paths "%ROOT%backend" ^
  --add-data "frontend\dist;frontend/dist" ^
  "%SERVER_PY%"
set "BUILD_EXIT=%errorlevel%"
popd

if not "%BUILD_EXIT%"=="0" (
  echo CellCAM.exe build failed with error code %BUILD_EXIT%.
  pause
  exit /b %BUILD_EXIT%
)

echo Built "%ROOT%dist\CellCAM.exe"
exit /b 0
