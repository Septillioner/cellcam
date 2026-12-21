# Project Map

## Overview
**CellCAM** — generic CAM host. Rust command engine + embedded FANUC/CNC/welding plugins. React/Three.js UI is an execute/inspect consumer.

## Stack
- Host/engine/plugins: Rust Cargo workspace (`crates/engine`, `crates/plugin`, `crates/host`, `plugins/fanuc`, `plugins/cnc`, `plugins/welding`)
- Frontend: React 19, TypeScript, Vite, Three.js

## Directory Structure
- `crates/engine`: CamSession, CamDocument, generic IR, commands, undo, `.ccm` envelope
- `crates/plugin`: plugin.json contract, Plugin trait, importer/exporter registry
- `crates/host`: HTTP, dialogs, AppData, static UI, desktop window
- `plugins/fanuc`: TP/LS codec, WPR, Arc Mate machine, program tree slot
- `plugins/cnc`: ISO 3-axis mill, G-code parse/edit, mill machine, G-code tree
- `plugins/welding`: weld geometry, compensation, datum/tool overlays
- `frontend/src`: host shell (viewport, layout, i18n, store as session view)

## Key Decisions
- Host does not know FANUC, WPR, or Weld Start. Those live in plugins.
- App starts on the project screen. `file.new` requires `machineId`. `.TP`/`.LS` load only into an open project and keep its `machineId`. `file.close` clears the document.
- `.ccm` v2 stores machineId + document; v1 opens as FANUC + welding.
- UI calls `/api/execute` and `/api/inspect`. Playback stays local after one trajectory snapshot.
- Python backend removed.

## Known Pitfalls
- FANUC LZSS pre-fills the 4096-byte ring with `0x00`; initial write index is `4078`.
- `.TP` integers and floats are big-endian.
- Disabling a plugin removes its formats and panels; the host stays up.
