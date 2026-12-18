# Project Map

## Overview
**CellCAM** — CAM-grade FANUC `.TP` / `.LS` / `.ccm` web application (`React + TypeScript + Three.js`) served by a `0.0.0.0:8888` Python stdlib server with lossless `.TP` binary editing, 3D gizmo manipulation, orthographic/perspective CAD projection, virtual weld center & plane extraction/analysis, STL/OBJ workpiece loading, portable `.ccm` workspaces, and dual Real/Virtual tool-error compensation.

## Stack
- Backend: Python 3 stdlib (`http.server.ThreadingHTTPServer`, `struct`, `json`) — zero external Python dependencies
- Frontend: React 19, TypeScript, Vite, Three.js (`OrbitControls`, `TransformControls`, `STLLoader`, `OBJLoader`), `lucide-react`

## Directory Structure
- `c:\Users\Ege\Desktop\Ege\Sources\cellcam\` (project root): `.gitignore`, `.env.dev`, `README.md`, `start_cellcam.bat`, `dev.bat`, `build_exe.bat`, `PMAP.md`, `.github/workflows/`, `docs/`, `backend/`, `frontend/`, and optional sample `data/` (gitignored)
- `backend/`:
  - `app_paths.py`: Standard OS user directories (`%APPDATA%\CellCAM\config`, `%LOCALAPPDATA%\CellCAM\logs`, `~/Documents/CellCAM`) + legacy profile migration and bundled/frozen path resolution
  - `recent_files.py`: Persistent AppData MRU list (`recent_files.json`) and `lastDir` memory
  - `desktop_dialogs.py`: Thread-safe Python stdlib `tkinter` native OS Open / Save As dialogs
  - `tp_codec.py`: `.TP` LZSS codec, instruction/position decoder, and full line/position binary re-encoder
  - `tool_profiles.py`: Persistent JSON store (`tool_profiles.json` in `config_dir`) for virtual torch error profiles
  - `ccm_project.py`: Schema validator and atomic reader/writer for `.ccm` (`cellcam-project` v1) portable workspace JSON files
  - `server.py`: `0.0.0.0:8888` HTTP server, Edge/Chrome `--app` desktop window launcher, loopback-restricted file-handle / native OS dialog endpoints (`/api/capabilities`, `/api/dialog/*`, `/api/recent-files`, `/api/file`, `/api/save-tp`, `/api/save-ccm`, `/api/tool-profiles`), and `cellcam.log` rotating logging
- `frontend/src/`:
  - `types/fanuc.ts`, `config/constants.ts`: Domain DTO interfaces (`ProjectionMode`, `VirtualWeldDatum`, `EvaluatedWeldDatum`, `CcmProjectFile`) and centralized CAD/SIM/DATUM constants
  - `i18n/`: `translations.ts` (strongly-typed `tr` / `en` dictionaries) and `I18nContext.tsx` (`I18nProvider`, `useI18n`, `localStorage` persistence under `cellcam.lang`)
  - `core/`: `kinematics.ts` (extrinsic XYZ & Tool/User Frame math), `trajectory.ts` (3-point circular arc), `weldGeometry.ts` (3D Jacobi PCA plane fit, Kåsa 2D circle center, live push/torch angle measurement & timeline sampling), `analyzer.ts`, `lsExporter.ts`
  - `services/apiClient.ts`, `store/useCamStore.ts`: API client, Undo/Redo, Real/Virtual mode isolation, virtual datum management, `.ccm` package save/load, decoupled playback state
  - `viewport/`: `CamViewport.tsx` (Orthographic default + Perspective switching, `mode="plane"` orthogonal view alignment, internal `rAF` playback clock, dual-scale CAD grid, ViewCube sync), `torchBuilder.ts`, `pathBuilder.ts` (crisp 1px `THREE.Line` paths with pre-allocated `setDrawRange` and screen-space `worldPerPx` vertex/label scaling), `datumBuilder.ts` (translucent datum plane, best-fit circle, center crosshair & normal cone), `weldAngleBuilder.ts` (3D color-coded push & torch angle arcs at TCP), `workpieceLoader.ts`, `ViewCube.tsx`
  - `components/`: `TopToolbar.tsx` (Menu Bar + Document Tab Strip + Ribbon incl. `Kaynak Görünümü`), `SaveDialog.tsx`, `UnsavedDialog.tsx`, `ProgramTreePanel.tsx`, `InspectorPanel.tsx` (5-tab PropertyManager including `Düzlem`), `AngleTimelineChart.tsx` (interactive Push/Torch angle vs. time chart), `PlaybackBar.tsx`, `ViewportHud.tsx`, `StatusBar.tsx`

## Key Decisions and Reasons
- Portable `.ccm` format (`cellcam-project` v1): JSON envelope embedding `source` (raw `.TP` base64 or `.LS` text), `realProgram`, `envMode`, tool offset config, `virtualObjects`, optional base64 workpiece geometry, and viewport state; `/api/file` returns `rawBase64` for `.tp` files so workspace `.TP` files remain embeddable.
- Virtual weld plane & circle center (`weldGeometry.ts`): Auto-extracted from contiguous `Weld Start/End` & `A` arc seams and customizable via manual `P[n]` selection; uses 3×3 Jacobi eigen-decomposition for least-squares plane normal (aligned with average torch `+Z`) and 2D Kåsa circle fit in plane tangent coordinates.
- Desktop window & file isolation: `server.py` launches Edge/Chrome `--app` desktop window when run packaged or via `--open-browser`; native OS dialogs (`tkinter.filedialog`) and AppData recent-files are restricted to loopback (`127.0.0.1`/`::1`) and grant opaque session `fileId` handles instead of trusting arbitrary filesystem paths over HTTP. User settings/profiles live in OS AppData (`%APPDATA%\CellCAM\config`), logs in `%LOCALAPPDATA%\CellCAM\logs`, while `.TP`/`.LS`/`.ccm` files open and save anywhere on disk.
- Source isolated under `cellcam/` (`backend/` + `frontend/`), keeping optional local sample files inside gitignored `data/`.
- Frozen Windows packaging (`.github/workflows/build-exe.yml`): `server.py` separates bundled read-only `BUNDLE_DIR` (`sys._MEIPASS` -> `frontend/dist`) from persistent `EXEC_DIR` (`sys.executable` dir), auto-opening `--app` window unless `--no-browser` is passed.
- Orthographic camera (`"ortho"`) as default CAD projection with frustum-matched seamless switching to/from Perspective (`"persp"`), paired with a CSS 3D ViewCube driven directly by `activeCam.matrixWorldInverse`.
- Weld trajectories rendered as standard 1px `THREE.Line` segments with pre-allocated `BufferAttribute` + `setDrawRange` active-weld highlighting; waypoint spheres, shadow dots, labels, and datum center markers scale by `worldPerPx` for constant pixel size.
- Separate `Gerçek Ortam` vs `Sanal Ortam` state: Keeps original `.TP` files untouched in `Gerçek Ortam`; `Sanal Ortam` strips tool error (`-offset`) for editing and re-adds (`+offset`) on compile/save.
- Three.js r172 `TransformControls`: Uses `transform.getHelper()` added to `scene` and disables `OrbitControls` while dragging.

## Known Pitfalls
- FANUC LZSS pre-fills the 4096-byte ring buffer with `0x00` (not `0x20`); initial write index is `4078`.
- `.TP` integers and floats are big-endian; secondary group blocks (e.g. `GP=0x05` / GP3 8-byte tail) follow the 36-byte GP1 cartesian block.
- Tool `+Z` axis points up/outward along the MIG torch body from TCP wire tip; Three.js camera uses `camera.up.set(0, 0, 1)` (Z-up) and `rotation.order = 'ZYX'` for FANUC extrinsic XYZ.
