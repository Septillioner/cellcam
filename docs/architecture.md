# Architecture & Subsystems

## Directory Structure

```text
cellcam/
├── .gitignore                 # Excludes .tp/.ls/.ccm/.stl/.obj, tool_profiles.json, and data/
├── PMAP.md                    # Agent project memory map
├── README.md                  # Quick start and documentation index
├── start_cellcam.bat          # Windows launcher (auto-builds dist/ and starts backend)
├── data/                      # Git-ignored runtime directory (.TP, .LS, .ccm, tool_profiles.json)
├── docs/                      # Detailed documentation
├── backend/
│   ├── server.py              # ThreadingHTTPServer serving frontend/dist/ and /api/*
│   ├── tp_codec.py            # FANUC .TP LZSS codec and section parser/encoder
│   ├── ccm_project.py         # .ccm (cellcam-project v1) schema validator and atomic store
│   └── tool_profiles.py       # Persistent tool_profiles.json store
└── frontend/
    ├── package.json
    ├── vite.config.ts         # Dev proxy (/api -> http://127.0.0.1:8888)
    └── src/
        ├── App.tsx            # Root layout, modals, and global keyboard bindings
        ├── main.tsx           # React entry wrapped in I18nProvider
        ├── config/constants.ts
        ├── core/
        │   ├── kinematics.ts  # Extrinsic XYZ (Rz(R)*Ry(P)*Rx(W)) and Tool/User frame math
        │   ├── trajectory.ts  # Linear, Joint, and 3-point Arc path sampling
        │   ├── weldGeometry.ts# PCA plane fit, Kasa circle center, and W/P/R orientation
        │   ├── analyzer.ts    # Cycle time, weld/air length, and path diagnostics
        │   └── lsExporter.ts  # ASCII FANUC .LS program generator
        ├── i18n/              # Strongly-typed tr / en translations (persisted in localStorage)
        ├── services/apiClient.ts
        ├── store/useCamStore.ts
        ├── types/fanuc.ts
        ├── viewport/
        │   ├── CamViewport.tsx
        │   ├── ViewCube.tsx
        │   ├── pathBuilder.ts
        │   ├── torchBuilder.ts
        │   ├── datumBuilder.ts
        │   └── workpieceLoader.ts
        └── components/
            ├── TopToolbar.tsx
            ├── SaveDialog.tsx
            ├── ProgramTreePanel.tsx
            ├── InspectorPanel.tsx
            ├── PlaybackBar.tsx
            ├── ViewportHud.tsx
            └── StatusBar.tsx
```

## Backend (`backend/`)

- **`tp_codec.py`:** Implements FANUC `.TP` decompression and re-compression from scratch using Python's standard library.
  - Pre-fills the 4096-byte LZSS ring buffer with `0x00` and initial write position `4078`.
  - Parses `/ATTR`, `/MN`, `/POS`, and `/APPL` binary sections using big-endian integers and floats, preserving secondary position group blocks (such as `GP=0x05` / 8-byte GP3 tail after the 36-byte GP1 cartesian block).
  - Re-encodes edited `P[n]` coordinates and motion instructions back into valid binary `.TP` containers.
- **`tool_profiles.py`:** Stores named virtual torch error profiles (`id`, `name`, `frame`, `scope`, `dx`, `dy`, `dz`, `dw`, `dp`, `dr`, `updatedAt`) inside `tool_profiles.json` in `data_dir` via atomic temp-file writes (`os.replace`).
- **`ccm_project.py`:** Validates and atomically writes `.ccm` workspace files.
- **`server.py`:** Serves built assets from `frontend/dist/` and exposes REST endpoints under `/api/`. All filenames pass `SAFE_FILENAME_RE` and `os.path.realpath` sandbox checks inside `data_dir`.

## Real vs. Virtual Environment Model

- **Real Mode (`envMode === "real"`):** Displays the unmodified source program (`realProgram`). Original `.TP` instructions and coordinates stay intact.
- **Virtual Mode (`envMode === "virtual"`):** Applies inverse tool error compensation (`-offset`) to matching waypoints (`scope`: `weld`, `all`, or `custom` `P[n]` selection) in either `Tool` frame or `User` frame so the user works in a compensated virtual space.
- **Compilation & Save:** When saving a `.TP` file from Virtual Mode, `useCamStore` derives positional/instruction diffs and sends them to `/api/save-tp` with the error re-applied (`+offset`) onto the original binary bytes.

## 3D Viewport & Rendering

- **Coordinate System:** Three.js scene uses Z-up (`camera.up.set(0, 0, 1)`), and FANUC `W, P, R` Euler angles map to `rotation.order = "ZYX"` (`R = Rz(R) * Ry(P) * Rx(W)`). Tool `+Z` runs outward along the MIG torch body from the TCP wire tip.
- **Projections:** Starts in Orthographic mode (`"ortho"`) by default and switches cleanly to Perspective (`"persp"`) while matching the view frustum height at the current orbit target.
- **Screen-Space Consistency (`pathBuilder.ts`, `datumBuilder.ts`):** Weld trajectories render as crisp 1px `THREE.Line` segments with pre-allocated `BufferAttribute` + `setDrawRange` active-weld highlighting. Waypoint spheres, shift shadow dots, `P[n]` labels, and datum center markers scale each frame by `worldPerPx` so markers maintain a constant pixel size regardless of zoom.
- **Workpiece Support (`workpieceLoader.ts`):** Loads local `.STL` and `.OBJ` meshes via `STLLoader` / `OBJLoader` with transform (`x, y, z, rx, ry, rz, scale`), opacity, wireframe, and optional base64 embedding into `.ccm` files.
- **3D Gizmo:** Uses Three.js `TransformControls` (`transform.getHelper()`) and disables `OrbitControls` during drags.
