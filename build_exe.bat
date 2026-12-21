@echo off
setlocal
set "ROOT=%~dp0"
set "FRONTEND_DIR=%ROOT%frontend"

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

pushd "%ROOT%"
cargo build -p cellcam-host --release
set "BUILD_EXIT=%errorlevel%"
popd

if not "%BUILD_EXIT%"=="0" (
  echo CellCAM build failed with error code %BUILD_EXIT%.
  pause
  exit /b %BUILD_EXIT%
)

if not exist "%ROOT%dist" mkdir "%ROOT%dist"
copy /Y "%ROOT%target\release\cellcam.exe" "%ROOT%dist\CellCAM.exe" >nul
echo Built "%ROOT%dist\CellCAM.exe"
exit /b 0
