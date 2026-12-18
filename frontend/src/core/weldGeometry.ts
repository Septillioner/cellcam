import { DATUM_CONSTANTS, SIM_CONSTANTS, WELD_VIEW_CONSTANTS } from "../config/constants";
import type {
  EvaluatedWeldDatum,
  PointDatumDeviation,
  TpCartesianPosition,
  TpProgram,
  TrajectoryData,
  Vec3,
  VirtualWeldDatum,
} from "../types/fanuc";
import {
  basisToEulerDeg,
  computeToolBasis,
  mulBases,
  vecAdd,
  vecCross,
  vecDot,
  vecLen,
  vecScale,
  vecSub,
  type BasisMatrix,
} from "./kinematics";
import { evaluateAtTime } from "./trajectory";

const ZERO_VEC: Vec3 = { x: 0, y: 0, z: 0 };

function normalizeOrFallback(v: Vec3, fallback: Vec3): Vec3 {
  const len = vecLen(v);
  return len > 1e-9 ? vecScale(v, 1 / len) : fallback;
}

function jacobiEigen3x3(
  cxx: number,
  cyy: number,
  czz: number,
  cxy: number,
  cxz: number,
  cyz: number
): { value: number; vector: Vec3 }[] {
  const a: number[][] = [
    [cxx, cxy, cxz],
    [cxy, cyy, cyz],
    [cxz, cyz, czz],
  ];
  const v: number[][] = [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ];

  for (let iter = 0; iter < 30; iter++) {
    let p = 0;
    let q = 1;
    let maxVal = Math.abs(a[0][1]);
    if (Math.abs(a[0][2]) > maxVal) {
      maxVal = Math.abs(a[0][2]);
      p = 0;
      q = 2;
    }
    if (Math.abs(a[1][2]) > maxVal) {
      maxVal = Math.abs(a[1][2]);
      p = 1;
      q = 2;
    }
    if (maxVal < 1e-12) break;

    const theta = 0.5 * Math.atan2(2 * a[p][q], a[q][q] - a[p][p]);
    const c = Math.cos(theta);
    const s = Math.sin(theta);

    for (let k = 0; k < 3; k++) {
      if (k === p || k === q) continue;
      const akp = a[k][p];
      const akq = a[k][q];
      a[k][p] = a[p][k] = c * akp - s * akq;
      a[k][q] = a[q][k] = s * akp + c * akq;
    }

    const app = a[p][p];
    const aqq = a[q][q];
    const apq = a[p][q];
    a[p][p] = c * c * app - 2 * s * c * apq + s * s * aqq;
    a[q][q] = s * s * app + 2 * s * c * apq + c * c * aqq;
    a[p][q] = a[q][p] = 0;

    for (let k = 0; k < 3; k++) {
      const vkp = v[k][p];
      const vkq = v[k][q];
      v[k][p] = c * vkp - s * vkq;
      v[k][q] = s * vkp + c * vkq;
    }
  }

  const pairs = [0, 1, 2].map((i) => ({
    value: a[i][i],
    vector: { x: v[0][i], y: v[1][i], z: v[2][i] },
  }));
  pairs.sort((x, y) => x.value - y.value);
  return pairs;
}

function buildTangentBasis(normal: Vec3, hintAxis?: Vec3): { uAxis: Vec3; vAxis: Vec3 } {
  const candidate =
    hintAxis ??
    (Math.abs(normal.z) < 0.9 ? { x: 0, y: 0, z: 1 } : { x: 1, y: 0, z: 0 });
  const proj = vecSub(candidate, vecScale(normal, vecDot(candidate, normal)));
  const uAxis = normalizeOrFallback(
    proj,
    normalizeOrFallback(vecCross({ x: 0, y: 1, z: 0 }, normal), { x: 1, y: 0, z: 0 })
  );
  const vAxis = normalizeOrFallback(vecCross(normal, uAxis), { x: 0, y: 1, z: 0 });
  return { uAxis, vAxis };
}

function computeAverageToolZ(points: TpCartesianPosition[]): Vec3 {
  let sum: Vec3 = { ...ZERO_VEC };
  for (const pt of points) {
    const basis = computeToolBasis(pt.w, pt.p, pt.r);
    sum = vecAdd(sum, basis.zAxis);
  }
  return normalizeOrFallback(sum, { x: 0, y: 0, z: 1 });
}

function fitCircle2d(uvs: { u: number; v: number }[]): { uc: number; vc: number; radius: number } | null {
  if (uvs.length < 3) return null;
  let suu = 0;
  let svv = 0;
  let suv = 0;
  let bu = 0;
  let bv = 0;

  for (const { u, v } of uvs) {
    const r2 = u * u + v * v;
    suu += u * u;
    svv += v * v;
    suv += u * v;
    bu += u * r2;
    bv += v * r2;
  }

  const det = suu * svv - suv * suv;
  if (Math.abs(det) < 1e-6) return null;

  const uc = (svv * bu - suv * bv) / (2 * det);
  const vc = (-suv * bu + suu * bv) / (2 * det);

  let rSum = 0;
  for (const { u, v } of uvs) {
    rSum += Math.hypot(u - uc, v - vc);
  }
  const radius = rSum / uvs.length;
  if (!Number.isFinite(radius) || radius <= 0.5 || radius > DATUM_CONSTANTS.AUTO_CIRCLE_MAX_RADIUS_MM) {
    return null;
  }
  return { uc, vc, radius };
}

export function extractAutoWeldDatums(program: TpProgram | null, namePrefix = "Kaynak"): VirtualWeldDatum[] {
  if (!program) return [];
  const seams: number[][] = [];
  let current: number[] | null = null;
  let weldActive = false;

  const pushUnique = (list: number[], id: number) => {
    if (!list.includes(id)) list.push(id);
  };

  for (const line of program.lines) {
    if (line.kind !== "motion" || line.commented || line.posType !== "P" || !line.posIndex) continue;
    const pos = program.positions[String(line.posIndex)];
    if (!pos || pos.kind !== "cartesian") continue;

    if (line.weldAction === "start") {
      if (current && current.length > 0) seams.push(current);
      current = [pos.id];
      weldActive = true;
      continue;
    }

    if (line.weldAction === "end") {
      if (!current) current = [];
      pushUnique(current, pos.id);
      seams.push(current);
      current = null;
      weldActive = false;
      continue;
    }

    if (weldActive || line.motionType === "A") {
      if (!current) current = [];
      pushUnique(current, pos.id);
    } else if (current && current.length > 0) {
      seams.push(current);
      current = null;
    }
  }

  if (current && current.length > 0) seams.push(current);

  const colors = DATUM_CONSTANTS.DEFAULT_COLORS;
  return seams
    .filter((pts) => pts.length >= 2)
    .map((pointIds, idx) => ({
      id: `auto-seam-${idx + 1}`,
      name: `${namePrefix} ${idx + 1}`,
      source: "auto" as const,
      pointIds,
      centerMode: "auto" as const,
      visible: true,
      showPlane: true,
      showCenter: true,
      showCircle: true,
      planeScale: DATUM_CONSTANTS.DEFAULT_PLANE_SCALE,
      color: colors[idx % colors.length],
    }));
}

export function evaluateWeldDatum(datum: VirtualWeldDatum, program: TpProgram | null): EvaluatedWeldDatum {
  const points: TpCartesianPosition[] = [];
  if (program) {
    for (const pid of datum.pointIds) {
      const pos = program.positions[String(pid)];
      if (pos && pos.kind === "cartesian") points.push(pos);
    }
  }

  if (points.length === 0) {
    return {
      datum,
      valid: false,
      pointCount: 0,
      fitKind: "centroid",
      center: { ...ZERO_VEC },
      centroid: { ...ZERO_VEC },
      normal: { x: 0, y: 0, z: 1 },
      uAxis: { x: 1, y: 0, z: 0 },
      vAxis: { x: 0, y: 1, z: 0 },
      tiltDeg: 0,
      radiusMm: null,
      diameterMm: null,
      planeSizeMm: DATUM_CONSTANTS.MIN_PLANE_SIZE_MM,
      planeRmsMm: 0,
      planeMaxDevMm: 0,
      radialRmsMm: null,
      radialMaxDevMm: null,
      deviations: [],
    };
  }

  const n = points.length;
  let sx = 0;
  let sy = 0;
  let sz = 0;
  for (const p of points) {
    sx += p.x;
    sy += p.y;
    sz += p.z;
  }
  const centroid: Vec3 = { x: sx / n, y: sy / n, z: sz / n };
  const avgToolZ = computeAverageToolZ(points);

  if (n < 3) {
    let hintAxis: Vec3 | undefined;
    if (n === 2) {
      const delta = vecSub(points[1], points[0]);
      if (vecLen(delta) > 1e-4) hintAxis = normalizeOrFallback(delta, { x: 1, y: 0, z: 0 });
    }
    const normal = avgToolZ.z < 0 && vecDot(avgToolZ, { x: 0, y: 0, z: 1 }) === 0 ? { x: 0, y: 0, z: 1 } : avgToolZ;
    const { uAxis, vAxis } = buildTangentBasis(normal, hintAxis);
    const tiltDeg = Math.acos(Math.min(1, Math.abs(normal.z))) * SIM_CONSTANTS.RAD_TO_DEG;
    const span = n === 2 ? vecLen(vecSub(points[1], points[0])) : 0;

    return {
      datum,
      valid: true,
      pointCount: n,
      fitKind: "centroid",
      center: centroid,
      centroid,
      normal,
      uAxis,
      vAxis,
      tiltDeg,
      radiusMm: null,
      diameterMm: null,
      planeSizeMm: Math.max(DATUM_CONSTANTS.MIN_PLANE_SIZE_MM, span * datum.planeScale),
      planeRmsMm: 0,
      planeMaxDevMm: 0,
      radialRmsMm: null,
      radialMaxDevMm: null,
      deviations: points.map((p) => ({ posId: p.id, planeDevMm: 0, radialDevMm: null })),
    };
  }

  let cxx = 0;
  let cyy = 0;
  let czz = 0;
  let cxy = 0;
  let cxz = 0;
  let cyz = 0;
  const centered = points.map((p) => vecSub(p, centroid));

  for (const d of centered) {
    cxx += d.x * d.x;
    cyy += d.y * d.y;
    czz += d.z * d.z;
    cxy += d.x * d.y;
    cxz += d.x * d.z;
    cyz += d.y * d.z;
  }

  const eigs = jacobiEigen3x3(cxx, cyy, czz, cxy, cxz, cyz);
  let normal = normalizeOrFallback(eigs[0].vector, avgToolZ);
  const alignDot = vecDot(normal, avgToolZ);
  if (Math.abs(alignDot) > 1e-4) {
    if (alignDot < 0) normal = vecScale(normal, -1);
  } else if (normal.z < 0) {
    normal = vecScale(normal, -1);
  }

  const { uAxis, vAxis } = buildTangentBasis(normal, eigs[2].vector);
  const tiltDeg = Math.acos(Math.min(1, Math.abs(normal.z))) * SIM_CONSTANTS.RAD_TO_DEG;

  const uvs: { u: number; v: number }[] = [];
  const planeDevs: number[] = [];
  let minU = Infinity;
  let maxU = -Infinity;
  let minV = Infinity;
  let maxV = -Infinity;

  for (const d of centered) {
    const u = vecDot(d, uAxis);
    const v = vecDot(d, vAxis);
    const pDev = vecDot(d, normal);
    uvs.push({ u, v });
    planeDevs.push(pDev);
    if (u < minU) minU = u;
    if (u > maxU) maxU = u;
    if (v < minV) minV = v;
    if (v > maxV) maxV = v;
  }

  const circle = fitCircle2d(uvs);
  const idSet = new Set(datum.pointIds);
  const hasArcMotion = Boolean(
    program?.lines.some(
      (l) => l.kind === "motion" && !l.commented && l.motionType === "A" && l.posIndex && idSet.has(l.posIndex)
    )
  );

  let circleRadialDevs: number[] | null = null;
  let circleRadialMax = 0;
  let circleRadialRms = 0;
  if (circle) {
    circleRadialDevs = uvs.map(({ u, v }) => Math.hypot(u - circle.uc, v - circle.vc) - circle.radius);
    let sqSum = 0;
    for (const rDev of circleRadialDevs) {
      sqSum += rDev * rDev;
      circleRadialMax = Math.max(circleRadialMax, Math.abs(rDev));
    }
    circleRadialRms = Math.sqrt(sqSum / n);
  }

  const autoWantsCircle = Boolean(
    circle && (hasArcMotion || circleRadialMax / circle.radius <= DATUM_CONSTANTS.AUTO_CIRCLE_MAX_REL_ERR)
  );

  const useCircle =
    circle !== null &&
    (datum.centerMode === "circle" || (datum.centerMode === "auto" && autoWantsCircle));

  const fitKind: "circle" | "centroid" = useCircle ? "circle" : "centroid";
  const center =
    useCircle && circle
      ? vecAdd(centroid, vecAdd(vecScale(uAxis, circle.uc), vecScale(vAxis, circle.vc)))
      : centroid;

  let pSqSum = 0;
  let pMax = 0;
  for (const pd of planeDevs) {
    pSqSum += pd * pd;
    pMax = Math.max(pMax, Math.abs(pd));
  }
  const planeRmsMm = Math.sqrt(pSqSum / n);

  const spanInPlane = Math.max(maxU - minU, maxV - minV, useCircle && circle ? circle.radius * 2 : 0);
  const planeSizeMm = Math.max(DATUM_CONSTANTS.MIN_PLANE_SIZE_MM, spanInPlane * datum.planeScale);

  const deviations: PointDatumDeviation[] = points.map((pt, i) => ({
    posId: pt.id,
    planeDevMm: planeDevs[i],
    radialDevMm: useCircle && circleRadialDevs ? circleRadialDevs[i] : null,
  }));

  return {
    datum,
    valid: true,
    pointCount: n,
    fitKind,
    center,
    centroid,
    normal,
    uAxis,
    vAxis,
    tiltDeg,
    radiusMm: useCircle && circle ? circle.radius : null,
    diameterMm: useCircle && circle ? circle.radius * 2 : null,
    planeSizeMm,
    planeRmsMm,
    planeMaxDevMm: pMax,
    radialRmsMm: useCircle ? circleRadialRms : null,
    radialMaxDevMm: useCircle ? circleRadialMax : null,
    deviations,
  };
}

export interface TorchOrientationParams {
  workAngleDeg: number;
  travelAngleDeg: number;
  rollDeg: number;
}

export interface MeasuredTorchAngles {
  pushAngleDeg: number | null;
  torchAngleDeg: number;
  datumName: string | null;
}

export interface WeldAngleVectors extends MeasuredTorchAngles {
  torchZ: Vec3;
  planeNormal: Vec3;
  planeProjDir: Vec3;
  abDir: Vec3 | null;
  acDir: Vec3 | null;
  centerDistInPlane: number;
}

export interface AngleTimeSample {
  timeSec: number;
  pushAngleDeg: number | null;
  torchAngleDeg: number;
  weldOn: boolean;
  lineNumber: number;
}

export function resolvePoseReferenceDatum(
  evaluatedDatums: EvaluatedWeldDatum[],
  selectedDatumId: string | null,
  posIndex?: number
): EvaluatedWeldDatum | null {
  return (
    (posIndex !== undefined
      ? evaluatedDatums.find((d) => d.valid && d.datum.pointIds.includes(posIndex))
      : undefined) ??
    evaluatedDatums.find((d) => d.valid && d.datum.id === selectedDatumId) ??
    evaluatedDatums.find((d) => d.valid) ??
    null
  );
}

function buildLocalWeldFrame(point: Vec3, evaluated: EvaluatedWeldDatum): BasisMatrix {
  const d = vecSub(point, evaluated.center);
  const dPlane = vecSub(d, vecScale(evaluated.normal, vecDot(d, evaluated.normal)));
  const rInit = vecLen(dPlane) > 1e-4 ? normalizeOrFallback(dPlane, evaluated.uAxis) : evaluated.uAxis;
  const tAxis = normalizeOrFallback(vecCross(evaluated.normal, rInit), evaluated.vAxis);
  const rAxis = normalizeOrFallback(vecCross(tAxis, evaluated.normal), evaluated.uAxis);

  return {
    xAxis: rAxis,
    yAxis: tAxis,
    zAxis: evaluated.normal,
  };
}

export function computeTorchAnglesForDatum(
  point: TpCartesianPosition,
  evaluated: EvaluatedWeldDatum,
  params: TorchOrientationParams
): { w: number; p: number; r: number } {
  const baseBasis = buildLocalWeldFrame(point, evaluated);
  const rWork = computeToolBasis(0, params.workAngleDeg, 0);
  const rTravel = computeToolBasis(-params.travelAngleDeg, 0, 0);
  const rRoll = computeToolBasis(0, 0, params.rollDeg);
  const rTool = mulBases(baseBasis, mulBases(rWork, mulBases(rTravel, rRoll)));
  const euler = basisToEulerDeg(rTool, point);

  return {
    w: Number(euler.w.toFixed(3)),
    p: Number(euler.p.toFixed(3)),
    r: Number(euler.r.toFixed(3)),
  };
}

export function computeWeldAngleVectors(
  pose: { pos: Vec3; w: number; p: number; r: number },
  evaluated: EvaluatedWeldDatum | null
): WeldAngleVectors {
  const torchBasis = computeToolBasis(pose.w, pose.p, pose.r);
  const torchZ = torchBasis.zAxis;
  const hasDatum = Boolean(evaluated && evaluated.valid);
  const planeNormal = hasDatum && evaluated ? evaluated.normal : { x: 0, y: 0, z: 1 };

  const zDotN = Math.max(-1, Math.min(1, vecDot(torchZ, planeNormal)));
  const zParallel = Math.sqrt(Math.max(0, 1 - zDotN * zDotN));
  const torchAngleDeg = Math.atan2(zDotN, zParallel) * SIM_CONSTANTS.RAD_TO_DEG;

  const localFrame = hasDatum && evaluated ? buildLocalWeldFrame(pose.pos, evaluated) : null;
  const fallbackTangent = Math.abs(planeNormal.z) < 0.9 ? { x: 0, y: 0, z: 1 } : { x: 1, y: 0, z: 0 };
  const fallbackProj = vecSub(fallbackTangent, vecScale(planeNormal, vecDot(fallbackTangent, planeNormal)));
  const rawPlaneProj = vecSub(torchZ, vecScale(planeNormal, zDotN));
  const planeProjDir =
    vecLen(rawPlaneProj) > 1e-4
      ? vecScale(rawPlaneProj, 1 / vecLen(rawPlaneProj))
      : localFrame
        ? localFrame.xAxis
        : normalizeOrFallback(fallbackProj, { x: 1, y: 0, z: 0 });

  let pushAngleDeg: number | null = null;
  let abDir: Vec3 | null = null;
  let acDir: Vec3 | null = null;
  let centerDistInPlane = 0;

  if (hasDatum && evaluated) {
    // AC: from torch tip A to circle/plane center C projected onto weld plane.
    const toCenter = vecSub(evaluated.center, pose.pos);
    const acProj = vecSub(toCenter, vecScale(planeNormal, vecDot(toCenter, planeNormal)));
    centerDistInPlane = vecLen(acProj);

    if (centerDistInPlane > 1e-4) {
      acDir = vecScale(acProj, 1 / centerDistInPlane);
      // AB: forward aiming vector of the torch (-torchZ) projected onto weld plane.
      const aimDir = vecScale(torchZ, -1);
      const aimProj = vecSub(aimDir, vecScale(planeNormal, vecDot(aimDir, planeNormal)));
      const aimLen = vecLen(aimProj);
      abDir = aimLen > 1e-4 ? vecScale(aimProj, 1 / aimLen) : acDir;

      const sinAngle = vecDot(planeNormal, vecCross(acDir, abDir));
      const cosAngle = vecDot(acDir, abDir);
      pushAngleDeg = Math.atan2(sinAngle, cosAngle) * SIM_CONSTANTS.RAD_TO_DEG;
    }
  }

  return {
    torchZ,
    planeNormal,
    planeProjDir,
    abDir,
    acDir,
    centerDistInPlane,
    pushAngleDeg,
    torchAngleDeg,
    datumName: hasDatum && evaluated ? evaluated.datum.name : null,
  };
}

export function measureTorchAnglesForDatum(
  pose: { pos: Vec3; w: number; p: number; r: number },
  evaluated: EvaluatedWeldDatum | null
): MeasuredTorchAngles {
  const { pushAngleDeg, torchAngleDeg, datumName } = computeWeldAngleVectors(pose, evaluated);
  return { pushAngleDeg, torchAngleDeg, datumName };
}

export function sampleTrajectoryAngles(
  trajectory: TrajectoryData,
  evaluatedDatums: EvaluatedWeldDatum[],
  selectedDatumId: string | null
): AngleTimeSample[] {
  const total = trajectory.totalDuration;
  if (total <= 0 || trajectory.segments.length === 0) return [];

  const timeSet = new Set<number>([0, total]);
  const uniformCount = WELD_VIEW_CONSTANTS.TIMELINE_SAMPLE_COUNT;
  for (let i = 1; i < uniformCount; i++) {
    timeSet.add((i / uniformCount) * total);
  }
  const eps = WELD_VIEW_CONSTANTS.TIMELINE_EPS_SEC;
  for (const seg of trajectory.segments) {
    if (seg.duration > eps * 4) {
      timeSet.add(seg.startTime + eps);
      timeSet.add(seg.endTime - eps);
    } else {
      timeSet.add(seg.startTime + seg.duration * 0.5);
    }
  }

  const sortedTimes = Array.from(timeSet).sort((a, b) => a - b);
  const samples: AngleTimeSample[] = [];
  for (const t of sortedTimes) {
    const pose = evaluateAtTime(trajectory, t);
    if (!pose) continue;
    const refDatum = resolvePoseReferenceDatum(evaluatedDatums, selectedDatumId, pose.line.posIndex);
    const measured = measureTorchAnglesForDatum(pose, refDatum);
    samples.push({
      timeSec: t,
      pushAngleDeg: measured.pushAngleDeg,
      torchAngleDeg: measured.torchAngleDeg,
      weldOn: pose.weldOn,
      lineNumber: pose.line.lineNumber,
    });
  }
  return samples;
}
