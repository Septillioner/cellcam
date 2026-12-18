# `.ccm` Format, REST API & Server Configuration

## Server Configuration (`backend/server.py`)

| Setting | Environment Variable | CLI Flag | Default |
|---|---|---|---|
| Bind address | `TP_HOST` | `--host` | `0.0.0.0` |
| Bind port | `TP_PORT` | `--port` | `8888` |
| Data directory | `TP_DATA_DIR` | `--dir` | `<repo_root>/data` |

- Maximum JSON request body size: `50 MB` (`MAX_BODY_BYTES`).
- On startup, `TpAppServer` creates `data_dir` automatically (`os.makedirs(..., exist_ok=True)`).

## Data Isolation & `.gitignore`

Runtime customer programs and generated workspace data belong inside `data/`. The root [`.gitignore`](../.gitignore) blocks version control tracking of:

- `*.tp`, `*.ls`, `*.ccm`, `*.stl`, `*.obj` (case-insensitive anywhere in the tree)
- `tool_profiles.json`
- `data/`
- Build/runtime artifacts (`__pycache__/`, `frontend/node_modules/`, `frontend/dist/`, `*.tmp`, `*.log`)

## REST API Endpoints

| Method & Path | Description |
|---|---|
| `GET /api/health` | Returns `200 {"status": "ok"}`. |
| `GET /api/files` | Lists `.tp`, `.ls`, and `.ccm` files in `data_dir` with `name`, `format`, `size`, and `modified`. |
| `GET /api/file?name=<file>` | Loads `.tp` (decoded `program` + `rawBase64`), `.ls` (`text`), or `.ccm` (`project`). |
| `POST /api/parse-tp` | Expects `{ "filename": string, "base64": string }`; returns decoded `program`. |
| `POST /api/save-tp` | Expects `{ "targetName", "overwrite", "edits", "sourceBase64" | "sourceName" }`; returns `{ "filename", "size", "program" }`. Returns `409` if file exists and `overwrite` is `false`. |
| `POST /api/save-ccm` | Expects `{ "targetName", "overwrite", "project" }`; validates schema, resolves server-side `tpBase64` if omitted for server `.TP` sources, writes atomically, returns `{ "filename", "size", "project" }`. |
| `GET /api/tool-profiles` | Returns `{ "profiles": ToolProfile[] }` from `tool_profiles.json`. |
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
