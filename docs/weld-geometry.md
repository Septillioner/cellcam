# Virtual Weld Geometry & Torch Orientation

CellCAM models virtual weld datums inside `frontend/src/core/weldGeometry.ts` and renders them via `frontend/src/viewport/datumBuilder.ts`.

## Datum Sources

- **Automatic (`source: "auto"`):** Extracted from contiguous `Weld Start` / `Weld End` spans or continuous `A` (arc) motion segments in the active program.
- **Manual (`source: "manual"`):** Created by selecting custom `P[n]` cartesian waypoints in the **Datum (`Düzlem`)** inspector tab.

## Least-Squares Plane & Circle Center (`evaluateWeldDatum`)

1. **Centroid & Covariance:** Computes the geometric centroid of all valid cartesian points in the datum and builds the 3x3 covariance matrix.
2. **Plane Normal (3x3 Jacobi PCA):** Solves eigenvalues/eigenvectors iteratively (up to 30 sweeps) and selects the smallest-variance eigenvector as the plane normal.
3. **Normal Sign Alignment:** Aligns the plane normal so its dot product with the average torch `+Z` vector (`computeAverageToolZ`) across the datum points is positive (`>= 0`). Plane tilt relative to world `+Z` is reported as `tiltDeg`.
4. **2D Kasa Circle Fit:** Projects points into local tangent coordinates `(uAxis, vAxis)` and fits a 2D circle (`uc, vc, radius`).
   - `centerMode: "auto"` uses the Kasa circle center when arc motion (`A`) is present or when max radial deviation relative to radius is within `DATUM_CONSTANTS.AUTO_CIRCLE_MAX_REL_ERR`; otherwise it falls back to the centroid.
   - `centerMode: "circle"` or `"centroid"` forces the selected fit mode.
5. **Deviation Metrics:** Calculates signed plane deviation (`planeDevMm`), `planeRmsMm`, `planeMaxDevMm`, radial deviation (`radialDevMm`), `radialRmsMm`, and `radialMaxDevMm` per point.

## Center Weld to Origin (`centerWeldToOrigin`)

When triggering **Center Weld** on a valid evaluated datum `(Cx, Cy, Cz)`:

- Creates or updates a saved **`User Frame`** `ToolProfile` named `<program>_Merkez` with `frame: "user"`, `scope: "weld"`, `dx = Cx`, `dy = Cy`, `dz = Cz`, `dw = 0`, `dp = 0`, `dr = 0`.
- Switches the application into **Virtual Mode** (`envMode = "virtual"`), stripping `(Cx, Cy, Cz)` from weld-scoped coordinates so the virtual weld center sits at `(0, 0, 0)`.

## Torch Orientation (`computeTorchAnglesForDatum`)

Computes FANUC `W, P, R` Euler angles relative to the datum's `center` and `normal`:

1. **Local Reference Frame:**
   - Radial axis `rInit`: Normalized vector from `center` to waypoint projected onto the weld plane.
   - Tangent axis `tAxis`: `normal x rInit`.
   - Orthonormalized radial axis `rAxis`: `tAxis x normal`.
   - Base basis aligns torch `+Z` with `normal` (`0°` perpendicular to the weld plane).
2. **Configurable Tilt & Twist (`TorchOrientationParams`):**
   - `workAngleDeg`: Pitch toward/away from center (`0°` normal to plane, `45°` fillet, `90°` radial into center).
   - `travelAngleDeg`: Push/drag tilt along the tangent direction.
   - `rollDeg`: Axial rotation around the torch axis.
3. **Result:** Converts `baseBasis * R_work * R_travel * R_roll` back into continuous FANUC `W, P, R` angles via `basisToEulerDeg` and applies the update either to the selected waypoint or across the entire seam in a single undo step.
