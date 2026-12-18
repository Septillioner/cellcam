# `.ccm` Format, REST API & Server Configuration

## Server Configuration (`backend/server.py`)

| Setting | Environment Variable | CLI Flag | Default |
|---|---|---|---|
| Bind address | `TP_HOST` | `--host` | `0.0.0.0` |
| Bind port | `TP_PORT` | `--port` | `8888` |
| Config directory | `CELLCAM_CONFIG_DIR` / `CELLCAM_APPDATA_DIR` | — | `%APPDATA%\CellCAM\config` |
| Log directory | `CELLCAM_LOG_DIR` | — | `%LOCALAPPDATA%\CellCAM\logs` |
| Log verbosity | `CELLCAM_LOG_LEVEL` | — | `INFO` (`DEBUG` in `.env.dev`) |
| Workspace folder (optional) | `TP_DATA_DIR` | `--dir` | `<repo_root>/data` (or `<exe_dir>/data`) |
| Open desktop window | — | `--open-browser` | Enabled automatically in frozen `.exe` |
| Disable window | — | `--no-browser` | `false` |

- Maximum JSON request body size: `50 MB` (`MAX_BODY_BYTES`).
- On startup, `TpAppServer` creates AppData `config` and `logs` directories (`app_paths.ensure_standard_dirs`) and migrates any legacy `data/tool_profiles.json`.
- **Standard Directories vs. User Files:** Settings (`tool_profiles.json`, `recent_files.json`) live in `%APPDATA%\CellCAM\config` and rotating logs (`cellcam.log`) live in `%LOCALAPPDATA%\CellCAM\logs`. Robot programs (`.TP`, `.LS`) and `.ccm` projects are opened and saved anywhere on disk via native OS dialogs (defaulting to the last used folder or `~/Documents/CellCAM`).

## Building `CellCAM.exe` (CI & Manual)

- **Local Manual Build:** Run [`build_exe.bat`](../build_exe.bat) at the repository root (builds `frontend/dist/`, ensures `pyinstaller` is installed, and writes `dist/CellCAM.exe`).
- **GitHub Actions CI:** [`.github/workflows/build-exe.yml`](../.github/workflows/build-exe.yml) runs on `windows-latest` for every push to `main`, push to `v*` tags, and manual `workflow_dispatch`:

1. Builds `frontend/dist/` via `npm ci` + `npm run build` (Node 22).
2. Packages `backend/server.py` and bundled `frontend/dist/` into a single `dist/CellCAM.exe` with PyInstaller (`--onefile`, Python 3.13).
3. Smoke-tests `CellCAM.exe --host 127.0.0.1 --port 18888 --no-browser` against `/api/health` and `/`.
4. Uploads `CellCAM-win64-exe` as a workflow artifact and attaches `CellCAM.exe` to a GitHub Release on `v*` tags.

## Data Isolation & `.gitignore`

Runtime customer programs and generated workspace data belong inside `data/`. The root [`.gitignore`](../.gitignore) blocks version control tracking of:

- `*.tp`, `*.ls`, `*.ccm`, `*.stl`, `*.obj` (case-insensitive anywhere in the tree)
- `tool_profiles.json`
- `data/`
- Build/runtime artifacts (`__pycache__/`, `frontend/node_modules/`, `frontend/dist/`, `*.tmp`, `*.log`)

## REST API Endpoints

| Method & Path | Description |
|---|---|
| `GET /api/capabilities` | Reports `{ desktopMode, recentFilesSupported, configStore }`. |
| `GET /api/recent-files` | Loopback-only: returns sanitized MRU recent files from AppData. |
| `DELETE /api/recent-files` | Loopback-only: clears MRU recent files list. |
| `POST /api/open-recent` | Loopback-only: opens a recent file by `id` and grants a session `fileId`. |
| `POST /api/dialog/open-program` | Loopback-only: native OS file picker for `.TP`/`.LS`/`.ccm`. |
| `POST /api/dialog/open-workpiece` | Loopback-only: native OS file picker for `.STL`/`.OBJ`. |
| `POST /api/dialog/save-tp` | Loopback-only: native OS Save As for `.TP`. |
| `POST /api/dialog/save-ccm` | Loopback-only: native OS Save As for `.ccm`. |
| `POST /api/dialog/export-ls` | Loopback-only: native OS Save As for `.LS`. |
| `GET /api/health` | Returns `200 {"status": "ok"}`. |
| `GET /api/files` | Lists sample/workspace `.tp`, `.ls`, and `.ccm` files inside `data_dir`. |
| `GET /api/file?name=<file>\|fileId=<id>` | Loads `.TP`, `.LS`, or `.ccm` from workspace filename or loopback `fileId`. |
| `POST /api/parse-tp` | Expects `{ "filename": string, "base64": string }`; returns decoded `program`. |
| `POST /api/save-tp` | Expects `{ "targetFileId" \| "targetName", "overwrite", "edits", ... }`; writes `.TP` (losslessly from source or synthesized via `encode_new_tp`) and returns `{ "filename", "size", "program" }`. |
| `POST /api/export-tp` | Compiles edits into `.TP` binary (with optional `.TP` source or `.LS`-only synthesis) and returns `{ "filename", "size", "base64" }` for browser export. |
| `POST /api/save-ccm` | Validates and atomically writes `.ccm` via `targetFileId` or workspace `targetName`. |
| `GET /api/tool-profiles` | Returns `{ "profiles": ToolProfile[] }` from AppData `tool_profiles.json`. |
| `POST /api/tool-profiles` | Validates (`1-64` char name, `frame` in `tool|user`, `scope` in `weld|all|custom`, finite offsets) and upserts profile (max `100` profiles). |
| `DELETE /api/tool-profiles?id=<id>` | Deletes profile by `id` and returns updated `profiles`. |

## `.ccm` Schema (`cellcam-project` v1)

Validated by `backend/ccm_project.py`:

```json
{
  "format": "cellcam-project",
  "version": 1,
  "savedAt": "YYYY-MM-DD HH:MM:SS",
  "source": {
    "filename": "program.TP",
    "format": "tp",
    "tpBase64": "<base64-or-null>",
    "lsText": "<ls-text-or-null>"
  },
  "program": {
    "realProgram": { "header": {}, "lines": [], "positions": {}, "warnings": [] },
    "envMode": "real"
  },
  "tool": {
    "selectedProfileId": "",
    "offset": { "frame": "tool", "dx": 0, "dy": 0, "dz": 0, "dw": 0, "dp": 0, "dr": 0 },
    "scope": "weld",
    "customPointIds": {}
  },
  "virtualObjects": [],
  "workpiece": {
    "config": null,
    "embeddedBase64": null
  },
  "viewport": {
    "projectionMode": "ortho",
    "showTorch": true,
    "showLabels": true,
    "showGrid": true,
    "showShadow": true,
    "showVirtualObjects": true,
    "playbackRate": 1,
    "loopPlayback": false
  }
}
```
