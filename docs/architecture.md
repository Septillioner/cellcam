# Architecture & Subsystems

## Directory Structure

```text
cellcam/
├── Cargo.toml                 # Workspace: engine, plugin, host, fanuc, cnc, welding
├── crates/
│   ├── engine/                # CamSession, generic IR, commands, undo, .ccm envelope
│   ├── plugin/                # plugin.json contract, Plugin trait, registry
│   └── host/                  # HTTP, native dialogs, AppData, static UI, --app window
├── plugins/
│   ├── fanuc/                 # TP/LS codec, WPR, Arc Mate machine, program tree slot
│   ├── cnc/                   # ISO 3-axis mill, G-code parse/edit, mill machine
│   └── welding/               # Weld geometry, compensation, datum/tool/analysis slots
├── frontend/                  # React/Three.js host shell
├── docs/
├── start_cellcam.bat          # Windows source launch
├── dev.bat                    # Windows host + Vite
├── build_exe.bat              # Windows release exe
└── .github/workflows/build-exe.yml  # Native Windows / macOS / Linux packages
```

## Runtime

CellCAM is a generic CAM host. The Rust process owns the session. The React UI calls `/api/execute` and `/api/inspect`. Playback stays in the viewport after one trajectory snapshot.

```text
React/Three UI  ->  Rust HTTP host  ->  command engine  ->  CamSession
                                                      ->  plugin host
                                                            -> fanuc
                                                            -> cnc
                                                            -> welding
```

Every user action is a dotted command (`file.new`, `file.open`, `fanuc.pose.set`, `welding.datum.update`, `edit.undo`). Commands do not open dialogs. Document mutations are undo steps; a failed command leaves the document unchanged.

## Host

- `CamDocument` stores machine id, workpiece, viewport, generic program IR, and plugin data.
- Generic IR uses XYZ plus an orientation basis. The host does not know WPR, `P[n]`, or Weld Start text.
- `file.new { machineId }` is required to start an empty project. `file.close` returns the session to the start screen.
- Program import (`.TP` / `.LS` or mill G-code) requires an open project. The start screen opens `.ccm` projects only.
- Open/Save extensions come from loaded importer/exporter plugins plus `.ccm`.
- Native Open/Save dialogs, loopback `fileId` handles, recent files, and AppData stay in the Rust host.
- Packaged builds ship the host binary next to `frontend/dist`. macOS stores config under `~/Library/Application Support/CellCAM` and logs under `~/Library/Logs/CellCAM`.

## Plugins

Embedded first-party plugins are in-process Rust crates with a `plugin.json` manifest and React UI slots.

- **fanuc:** `.TP` / `.LS` import-export, WPR conversion, Arc Mate machine definition, program tree.
- **cnc:** ISO 3-axis mill G-code (`.nc` / `.gcode` / `.tap` / `.cnc` / `.ngc`) import-export, G0/G1/G2/G3 path, mill machine, G-code tree.
- **welding:** torch compensation, weld datums, process meaning of weld start/end, overlays and inspector tabs.

Disabling a plugin hides its formats and panels. The host stays up.

## Project start

`MachineDefinition` carries vendor, controller plugin, process ids, program formats, and axis count. Welding UI appears only when the selected machine lists `welding`. The app opens on the project start screen. A new project binds the selected machine; loading a FANUC program keeps that machine id.

## `.ccm`

- v2: `cellcam-project` envelope with `machineId` and generic `document`.
- v1: legacy FANUC/welding workspace; opened as `fanuc.arc-mate` plus welding plugin data.
