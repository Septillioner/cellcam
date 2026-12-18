# CellCAM

Web-based CAM application for FANUC robot welding programs (`.TP`, `.LS`) and portable workspace projects (`.ccm`), providing 3D simulation, lossless binary `.TP` editing, virtual torch offset compensation, and weld plane/center analysis.

## Highlights

- **Lossless `.TP` Binary Codec:** Decodes LZSS-compressed FANUC `.TP` programs, edits positions/instructions, and re-encodes back to `.TP` without external Python dependencies.
- **Portable `.ccm` Workspaces:** Bundles source `.TP`/`.LS` data, Real/Virtual state, torch error profile, virtual weld datums, optional embedded `.STL`/`.OBJ` workpiece, and viewport toggles in a single `cellcam-project` (`v1`) file.
- **CAD/CAM 3D Viewport:** Default Orthographic projection with frustum-matched Perspective toggle (`O`), CSS 3D ViewCube, 3D translate/rotate gizmo (`G` / `R`), crisp 1px trajectories, and live DRO readout.
- **Real / Virtual Tool Compensation:** Strips tool error (`Tool` or `User` frame) in Virtual Mode for clean editing and re-applies the offset on `.TP` compile/save, with Shift Preview (`Öteleme`) comparison.
- **Weld Plane, Center & Torch Orientation:** Extracts PCA weld planes and Kasa circle centers, shifts weld center to `(0, 0, 0)` via a generated `User Frame` profile, and computes `W, P, R` torch angles relative to center/normal.
- **Standard Desktop Workflow:** Uses native OS Open / Save As dialogs, stores profiles and recent files under `%APPDATA%\CellCAM\`, writes rotating logs to `%LOCALAPPDATA%\CellCAM\logs\`, opens in a frameless Edge/Chrome `--app` desktop window, supports open document tabs (`Ctrl+W`) with unsaved-changes prompts, and provides drag-resizable side panels.
- **Multi-Language UI:** Turkish (`tr`, default) and English (`en`).

## Tech Stack & Requirements

- **Backend:** Python 3 stdlib (`ThreadingHTTPServer`, `struct`, `json`) — verified on Python 3.13
- **Frontend:** React 19, TypeScript 5.7, Vite 6, Three.js (`0.172`), `lucide-react` — verified on Node v22

## Quick Start

### Windows (Standalone `.exe` or Batch)

- **Standalone Executable (`CellCAM.exe`):** Download `CellCAM.exe` from GitHub Actions artifacts or GitHub Releases (`v*` tags), or build it locally by running [build_exe.bat](build_exe.bat) (`dist\CellCAM.exe`). Double-click `CellCAM.exe` to open CellCAM in a desktop app window and open/save `.TP`, `.LS`, or `.ccm` files anywhere on your PC.
- **From Source (`start_cellcam.bat`):** Run [start_cellcam.bat](start_cellcam.bat) to build `frontend/dist/` if needed, start the server on `0.0.0.0:8888`, and launch the desktop window.
- **Development Mode (`dev.bat` + `.env.dev`):** Run [dev.bat](dev.bat) to load [.env.dev](.env.dev), start `backend/server.py` (`--no-browser`) alongside the Vite hot-reload server, and open the live dev desktop window.

### Manual Build & Development

```powershell
# Build frontend production bundle
cd frontend
npm install
npm run build
cd ..

# Option A: Start Python server directly (defaults: 0.0.0.0:8888, data dir: ./data)
python -u backend/server.py

# Option B: Build standalone Windows dist\CellCAM.exe locally
pip install pyinstaller
python -m PyInstaller --noconfirm --clean --onefile --name CellCAM --paths backend --add-data "frontend\dist;frontend/dist" backend/server.py
```

For Vite hot-reload development (proxies `/api` to `127.0.0.1:8888`):

```powershell
# Terminal 1
python -u backend/server.py

# Terminal 2
cd frontend
npm run dev
```

## Documentation

- [Architecture & Subsystems](docs/architecture.md) — Directory layout, `.TP` binary codec, Real/Virtual kinematics, and 3D viewport design
- [Virtual Weld Geometry & Orientation](docs/weld-geometry.md) — PCA plane fitting, Kasa circle center extraction, Center Weld to Origin, and `W, P, R` calculation
- [`.ccm` Format, REST API & Configuration](docs/ccm-format-and-api.md) — Server flags/env vars, HTTP endpoints, `cellcam-project` v1 schema, and `data/` + `.gitignore` isolation
- [Shortcuts & Viewport Controls](docs/shortcuts.md) — Keyboard shortcuts, gizmo controls, and ViewCube navigation
