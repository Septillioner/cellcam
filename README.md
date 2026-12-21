# CellCAM

Generic CAM host with a Rust command engine and embedded FANUC, CNC, and welding plugins. The React + Three.js shell opens, edits, simulates, and saves robot programs, mill G-code, and `.ccm` projects.

## Highlights

- **Rust host:** session, commands, HTTP, native dialogs, AppData, and the desktop `--app` window.
- **Plugin contract:** embedded `fanuc`, `cnc`, and `welding` crates register importers, exporters, commands, and UI slots.
- **Machine-first projects:** the app opens on a project start screen. `file.new` requires a machine. Catalog entries are FANUC Arc Mate and an ISO 3-axis mill.
- **Lossless `.TP` codec:** FANUC binary decode/encode lives in the FANUC plugin.
- **`.ccm` v2 envelope:** generic document plus plugin data. v1 files still open as FANUC + welding.
- **Studio flow:** open a `.ccm` project, load a machine program (`.TP` / `.LS` or mill G-code), edit, simulate, and save.

## Tech Stack

- **Host / engine:** Rust (Cargo workspace)
- **Frontend:** React 19, TypeScript 5.7, Vite 6, Three.js

Python is not required.

## Quick Start

### Windows

- **From source:** [start_cellcam.bat](start_cellcam.bat) builds `frontend/dist/` if needed, starts the Rust host, and opens the desktop window.
- **Development:** [dev.bat](dev.bat) starts the host and Vite.
- **Executable:** [build_exe.bat](build_exe.bat) writes `dist\CellCAM.exe`.

### macOS / Linux

Build the UI, then start the host:

```bash
cd frontend
npm install
npm run build
cd ..
cargo run -p cellcam-host -- --open-browser
```

Linux native dialogs need GTK 3 development packages (`libgtk-3-dev`).

### Manual

```powershell
cd frontend
npm install
npm run build
cd ..
cargo run -p cellcam-host -- --open-browser
```

Vite development proxies `/api` to `127.0.0.1:8888`:

```powershell
cargo run -p cellcam-host -- --host 127.0.0.1 --port 8888 --no-browser
cd frontend
npm run dev
```

### CI packages

GitHub Actions builds native packages on Windows, macOS, and Linux. Each archive contains the host binary and `frontend/dist/`:

- `CellCAM-windows-x64.zip`
- `CellCAM-macos-arm64.tar.gz`
- `CellCAM-linux-x64.tar.gz`

## HTTP

- `GET /api/health`
- `GET /api/commands`
- `POST /api/execute` `{ "command": "file.new", "params": { "machineId": "fanuc.arc-mate" } }`
- `GET /api/inspect`

Legacy desktop routes (`/api/dialog/*`, `/api/parse-tp`, `/api/save-tp`, `/api/save-ccm`) still work and delegate to the same session.

## Documentation

- [Architecture](docs/architecture.md)
- [Virtual weld geometry](docs/weld-geometry.md)
- [`.ccm` format and API](docs/ccm-format-and-api.md)
- [Shortcuts](docs/shortcuts.md)
