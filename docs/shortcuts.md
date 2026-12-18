# Shortcuts & Viewport Controls

Global shortcuts are handled in `frontend/src/App.tsx` (inactive while text inputs/selects or the Save dialog are focused).

## Keyboard Shortcuts

| Shortcut | Action |
|---|---|
| `Ctrl+O` / `Cmd+O` | Open local `.TP`, `.LS`, or `.ccm` file |
| `Ctrl+S` / `Cmd+S` | Overwrite active server `.TP` (or open Save As when opened locally) |
| `Ctrl+Shift+S` / `Cmd+Shift+S` | Open Save `.TP` As dialog |
| `Ctrl+Shift+C` / `Cmd+Shift+C` | Open Save `.ccm` Project dialog |
| `Ctrl+Z` / `Cmd+Z` | Undo last edit |
| `Ctrl+Shift+Z` / `Ctrl+Y` | Redo edit |
| `Space` | Play / Pause simulation |
| `Up` / `Left` | Step to previous program line |
| `Down` / `Right` | Step to next program line |
| `G` | Activate 3D Translate gizmo |
| `R` | Activate 3D Rotate gizmo |
| `Esc` | Turn off 3D gizmo |
| `O` | Toggle Orthographic / Perspective projection |
| `F` | Fit camera to entire trajectory |

## 3D Viewport & ViewCube Controls

- **Orbit / Pan / Zoom:** Standard Three.js `OrbitControls` in Z-up world coordinates (`Right-drag` / `Middle-drag` / `Left-drag` depending on tool state; scroll to zoom).
- **ViewCube:**
  - Click any cube face, edge, or corner preset (`ISO`, `Top`, `Bottom`, `Front`, `Back`, `Left`, `Right`) to snap the camera.
  - Click the 4 surrounding cardinal arrows (`up`, `down`, `left`, `right`) to rotate 90 degrees toward adjacent faces.
  - Drag directly on the ViewCube (`> 4 px` threshold) to orbit smoothly.
- **Plane Normal Alignment:** In the Datum (`Düzlem`) inspector tab, **Look Perpendicular (`Düzleme Dik Bak`)** aligns the camera along the fitted weld plane normal.
- **Shift Preview (`Öteleme`):** Toggles rendering of the real vs. virtual shifted path overlay when inspecting tool offset compensation.
