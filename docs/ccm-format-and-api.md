# `.ccm` Format, REST API & Server Configuration

## Server Configuration (`crates/host`)

| Setting | Environment Variable | CLI Flag | Default |
|---|---|---|---|
| Bind address | `TP_HOST` | `--host` | `0.0.0.0` |
| Bind port | `TP_PORT` | `--port` | `8888` |
| Config directory | `CELLCAM_CONFIG_DIR` / `CELLCAM_APPDATA_DIR` | — | OS app data `/CellCAM/config` |
| Log directory | `CELLCAM_LOG_DIR` | — | OS local state `/CellCAM/logs` |
| Workspace folder | `TP_DATA_DIR` | `--dir` | `<repo_root>/data` |
| Open desktop window | — | `--open-browser` | off unless passed |
| Disable window | — | `--no-browser` | `false` |

## REST API

| Method & Path | Description |
|---|---|
| `GET /api/health` | `{ "status": "ok" }` |
| `GET /api/commands` | Lists registered commands |
| `POST /api/execute` | Runs `{ command, params }` and returns inspect |
| `GET /api/inspect` | Session, plugins, trajectory, machine catalog |
| `GET /api/capabilities` | Desktop/recent-file flags |
| `GET /api/recent-files` | Loopback recent files |
| `POST /api/dialog/open-program` | Native open dialog |
| `POST /api/parse-tp` | Legacy TP parse delegated to the FANUC importer |
| `POST /api/save-tp` / `/api/save-ccm` | Legacy save routes delegated to exporters |

## `.ccm` v2

```json
{
  "format": "cellcam-project",
  "version": 2,
  "machineId": "fanuc.arc-mate",
  "document": {}
}
```

v1 files remain readable and open as FANUC + welding.
