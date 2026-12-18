import { SIM_CONSTANTS } from "../config/constants";
import type { ToolFrameMode, ToolOffset, Vec3 } from "../types/fanuc";

export interface BasisMatrix {
  xAxis: Vec3;
  yAxis: Vec3;
  zAxis: Vec3;
}

export interface PoseValues {
  x: number;
  y: number;
  z: number;
  w: number;
  p: number;
  r: number;
}

export function vecAdd(a: Vec3, b: Vec3): Vec3 {
  return { x: a.x + b.x, y: a.y + b.y, z: a.z + b.z };
}

export function vecSub(a: Vec3, b: Vec3): Vec3 {
  return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z };
}

export function vecScale(v: Vec3, s: number): Vec3 {
  return { x: v.x * s, y: v.y * s, z: v.z * s };
}

export function vecDot(a: Vec3, b: Vec3): number {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

export function vecCross(a: Vec3, b: Vec3): Vec3 {
  return {
    x: a.y * b.z - a.z * b.y,
    y: a.z * b.x - a.x * b.z,
    z: a.x * b.y - a.y * b.x,
  };
}

export function vecLen(v: Vec3): number {
  return Math.sqrt(vecDot(v, v));
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

export function lerpAngleDeg(a: number, b: number, t: number): number {
  const diff = ((b - a + 540) % 360) - 180;
  return a + diff * t;
}

export function normalizeAngleDeg(deg: number): number {
  const wrapped = (((deg + 180) % 360) + 360) % 360 - 180;
  return wrapped === -180 ? 180 : wrapped;
}

/* FANUC extrinsic XYZ rotation: R = Rz(R) * Ry(P) * Rx(W). */
export function computeToolBasis(wDeg: number, pDeg: number, rDeg: number): BasisMatrix {
  const rx = wDeg * SIM_CONSTANTS.DEG_TO_RAD;
  const ry = pDeg * SIM_CONSTANTS.DEG_TO_RAD;
  const rz = rDeg * SIM_CONSTANTS.DEG_TO_RAD;
  const cx = Math.cos(rx);
  const sx = Math.sin(rx);
  const cy = Math.cos(ry);
  const sy = Math.sin(ry);
  const cz = Math.cos(rz);
  const sz = Math.sin(rz);

  return {
    xAxis: { x: cz * cy, y: sz * cy, z: -sy },
    yAxis: { x: cz * sy * sx - sz * cx, y: sz * sy * sx + cz * cx, z: cy * sx },
    zAxis: { x: cz * sy * cx + sz * sx, y: sz * sy * cx - cz * sx, z: cy * cx },
  };
}

export function localToWorld(origin: Vec3, basis: BasisMatrix, lx: number, ly: number, lz: number): Vec3 {
  return vecAdd(
    origin,
    vecAdd(
      vecScale(basis.xAxis, lx),
      vecAdd(vecScale(basis.yAxis, ly), vecScale(basis.zAxis, lz))
    )
  );
}

export function mulBases(a: BasisMatrix, b: BasisMatrix): BasisMatrix {
  const zero: Vec3 = { x: 0, y: 0, z: 0 };
  return {
    xAxis: localToWorld(zero, a, b.xAxis.x, b.xAxis.y, b.xAxis.z),
    yAxis: localToWorld(zero, a, b.yAxis.x, b.yAxis.y, b.yAxis.z),
    zAxis: localToWorld(zero, a, b.zAxis.x, b.zAxis.y, b.zAxis.z),
  };
}

export function transposeBasis(b: BasisMatrix): BasisMatrix {
  return {
    xAxis: { x: b.xAxis.x, y: b.yAxis.x, z: b.zAxis.x },
    yAxis: { x: b.xAxis.y, y: b.yAxis.y, z: b.zAxis.y },
    zAxis: { x: b.xAxis.z, y: b.yAxis.z, z: b.zAxis.z },
  };
}

export function basisToEulerDeg(b: BasisMatrix, fallback: { w: number; p: number; r: number }): { w: number; p: number; r: number } {
  const cosP = Math.hypot(b.xAxis.x, b.xAxis.y);
  const p = Math.atan2(-b.xAxis.z, cosP) * SIM_CONSTANTS.RAD_TO_DEG;
  let w: number;
  let r: number;
  if (cosP > 1e-6) {
    w = Math.atan2(b.yAxis.z, b.zAxis.z) * SIM_CONSTANTS.RAD_TO_DEG;
    r = Math.atan2(b.xAxis.y, b.xAxis.x) * SIM_CONSTANTS.RAD_TO_DEG;
  } else {
    w = fallback.w;
    r = Math.atan2(-b.yAxis.x, b.yAxis.y) * SIM_CONSTANTS.RAD_TO_DEG;
  }
  return {
    w: normalizeAngleDeg(w),
    p: normalizeAngleDeg(p),
    r: normalizeAngleDeg(r),
  };
}

export function angularDistanceDeg(a: { w: number; p: number; r: number }, b: { w: number; p: number; r: number }): number {
  const ra = computeToolBasis(a.w, a.p, a.r);
  const rb = computeToolBasis(b.w, b.p, b.r);
  const trace =
    vecDot(ra.xAxis, rb.xAxis) +
    vecDot(ra.yAxis, rb.yAxis) +
    vecDot(ra.zAxis, rb.zAxis);
  const cosTheta = Math.max(-1, Math.min(1, (trace - 1) * 0.5));
  return Math.acos(cosTheta) * SIM_CONSTANTS.RAD_TO_DEG;
}

export function hasNonZeroOffset(off: ToolOffset): boolean {
  return off.dx !== 0 || off.dy !== 0 || off.dz !== 0 || off.dw !== 0 || off.dp !== 0 || off.dr !== 0;
}

/* Applies (+1) or removes (-1) tool offset in Tool or User frame with exact round-trip inverse. */
export function transformPoseWithOffset(
  pos: PoseValues,
  offset: ToolOffset,
  frameMode: ToolFrameMode,
  dir: 1 | -1
): PoseValues {
  if (frameMode === "user") {
    return {
      x: pos.x + dir * offset.dx,
      y: pos.y + dir * offset.dy,
      z: pos.z + dir * offset.dz,
      w: normalizeAngleDeg(pos.w + dir * offset.dw),
      p: normalizeAngleDeg(pos.p + dir * offset.dp),
      r: normalizeAngleDeg(pos.r + dir * offset.dr),
    };
  }

  const rCur = computeToolBasis(pos.w, pos.p, pos.r);
  const hasRot = offset.dw !== 0 || offset.dp !== 0 || offset.dr !== 0;
  const rDelta = hasRot ? computeToolBasis(offset.dw, offset.dp, offset.dr) : null;
  let rNext = rCur;
  let tNext: Vec3;

  if (dir > 0) {
    if (rDelta) rNext = mulBases(rCur, rDelta);
    const addShift = localToWorld({ x: 0, y: 0, z: 0 }, rCur, offset.dx, offset.dy, offset.dz);
    tNext = vecAdd(pos, addShift);
  } else {
    if (rDelta) rNext = mulBases(rCur, transposeBasis(rDelta));
    const remShift = localToWorld({ x: 0, y: 0, z: 0 }, rNext, offset.dx, offset.dy, offset.dz);
    tNext = vecSub(pos, remShift);
  }

  const angles = hasRot ? basisToEulerDeg(rNext, pos) : { w: pos.w, p: pos.p, r: pos.r };
  return { x: tNext.x, y: tNext.y, z: tNext.z, w: angles.w, p: angles.p, r: angles.r };
}
