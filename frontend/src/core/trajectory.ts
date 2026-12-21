import { SIM_CONSTANTS } from "../config/constants";
import type {
  EvaluatedPose,
  TpCartesianPosition,
  TpLine,
  TpProgram,
  TrajectoryData,
  TrajectorySegment,
  Vec3,
  WaypointNode,
} from "../types/fanuc";
import { lerp, lerpAngleDeg, vecAdd, vecCross, vecDot, vecLen, vecScale, vecSub } from "./kinematics";

function sampleThreePointArc(
  pA: Vec3,
  pB: Vec3,
  pC: Vec3,
  takeFirstHalf: boolean,
  steps: number
): Vec3[] {
  const r1 = vecSub(pB, pA);
  const r2 = vecSub(pC, pA);
  const n = vecCross(r1, r2);
  const nLenSq = vecDot(n, n);
  if (nLenSq < 1e-3) {
    const s = takeFirstHalf ? pA : pB;
    const e = takeFirstHalf ? pB : pC;
    const fallback: Vec3[] = [];
    for (let i = 0; i <= steps; i++) {
      const u = i / steps;
      fallback.push({ x: lerp(s.x, e.x, u), y: lerp(s.y, e.y, u), z: lerp(s.z, e.z, u) });
    }
    return fallback;
  }

  const r1Sq = vecDot(r1, r1);
  const r2Sq = vecDot(r2, r2);
  const term1 = vecScale(vecCross(n, r1), r2Sq);
  const term2 = vecScale(vecCross(r2, n), r1Sq);
  const centerOffset = vecScale(vecAdd(term1, term2), 1 / (2 * nLenSq));
  const center = vecAdd(pA, centerOffset);
  const radius = vecLen(centerOffset);
  const nHat = vecScale(n, 1 / Math.sqrt(nLenSq));
  const e1 = vecScale(vecSub(pA, center), 1 / radius);
  const e2 = vecCross(nHat, e1);

  const angleOf = (pt: Vec3): number => {
    const d = vecSub(pt, center);
    const ang = Math.atan2(vecDot(d, e2), vecDot(d, e1));
    return ang < 0 ? ang + Math.PI * 2 : ang;
  };

  const angB = angleOf(pB);
  const angC = angleOf(pC);
  const a0 = takeFirstHalf ? 0 : angB;
  let a1 = takeFirstHalf ? angB : angC;
  if (a1 < a0) a1 += Math.PI * 2;

  const pts: Vec3[] = [];
  for (let k = 0; k <= steps; k++) {
    const theta = lerp(a0, a1, k / steps);
    const dir = vecAdd(vecScale(e1, Math.cos(theta)), vecScale(e2, Math.sin(theta)));
    pts.push(vecAdd(center, vecScale(dir, radius)));
  }
  return pts;
}

function computeSegmentDuration(distMm: number, line: TpLine): number {
  if (distMm < 0.01) return SIM_CONSTANTS.MIN_SEGMENT_DURATION_SEC;
  let speedMmSec: number = SIM_CONSTANTS.DEFAULT_LINEAR_MM_PER_SEC;
  if (line.motionType === "J") {
    speedMmSec = SIM_CONSTANTS.DEFAULT_JOINT_MM_PER_SEC * Math.max(0.1, (line.speed || 100) / 100);
  } else if (line.speedUnit === "WELD_SPEED") {
    speedMmSec = SIM_CONSTANTS.DEFAULT_WELD_MM_PER_SEC;
  } else if (line.speedUnit === "cm/min" && line.speed && line.speed > 0) {
    speedMmSec = (line.speed * 10) / 60;
  } else if (line.speedUnit === "mm/min" && line.speed && line.speed > 0) {
    speedMmSec = line.speed / 60;
  } else if (line.speedUnit === "mm/sec" && line.speed && line.speed > 0) {
    speedMmSec = line.speed;
  }
  return Math.max(SIM_CONSTANTS.MIN_SEGMENT_DURATION_SEC, distMm / speedMmSec);
}

export function buildTrajectory(program: TpProgram): TrajectoryData {
  const waypoints: WaypointNode[] = [];
  const lineWeldState: Record<number, boolean> = {};
  let weldActive = false;

  for (const line of program.lines) {
    if (line.kind !== "motion" || line.commented || line.posType !== "P" || !line.posIndex) {
      lineWeldState[line.lineNumber] = weldActive;
      continue;
    }
    const pos = program.positions[String(line.posIndex)];
    if (!pos || pos.kind !== "cartesian") {
      lineWeldState[line.lineNumber] = weldActive;
      continue;
    }

    let segWeldOn = weldActive;
    if (line.weldAction === "start") {
      weldActive = true;
    } else if (line.weldAction === "end") {
      segWeldOn = true;
      weldActive = false;
    }
    lineWeldState[line.lineNumber] = weldActive;
    waypoints.push({ line, pos: pos as TpCartesianPosition, segWeldOn, endWeldOn: weldActive });
  }

  const segments: TrajectorySegment[] = [];
  const lineToTime: Record<number, number> = {};
  let timeCursor = 0;

  if (waypoints.length > 0) {
    lineToTime[waypoints[0].line.lineNumber] = 0;
  }

  for (let m = 1; m < waypoints.length; m++) {
    const prev = waypoints[m - 1];
    const curr = waypoints[m];
    let samples: Vec3[] | null = null;

    if (curr.line.motionType === "A") {
      if (m >= 2 && prev.line.motionType === "A") {
        samples = sampleThreePointArc(
          waypoints[m - 2].pos,
          prev.pos,
          curr.pos,
          false,
          SIM_CONSTANTS.ARC_SAMPLES_PER_SEG
        );
      } else if (m + 1 < waypoints.length && waypoints[m + 1].line.motionType === "A") {
        samples = sampleThreePointArc(
          prev.pos,
          curr.pos,
          waypoints[m + 1].pos,
          true,
          SIM_CONSTANTS.ARC_SAMPLES_PER_SEG
        );
      }
    }

    if (!samples) {
      samples = [
        { x: prev.pos.x, y: prev.pos.y, z: prev.pos.z },
        { x: curr.pos.x, y: curr.pos.y, z: curr.pos.z },
      ];
    }

    let lengthMm = 0;
    for (let s = 1; s < samples.length; s++) {
      lengthMm += vecLen(vecSub(samples[s], samples[s - 1]));
    }
    const duration = computeSegmentDuration(lengthMm, curr.line);
    segments.push({
      from: prev.pos,
      to: curr.pos,
      line: curr.line,
      samples,
      lengthMm,
      weldOn: curr.segWeldOn || curr.line.motionType === "A",
      startTime: timeCursor,
      endTime: timeCursor + duration,
      duration,
    });
    timeCursor += duration;
    lineToTime[curr.line.lineNumber] = timeCursor;
  }

  return { segments, waypoints, lineToTime, lineWeldState, totalDuration: timeCursor };
}

export function evaluateAtTime(trajectory: TrajectoryData, time: number): EvaluatedPose | null {
  if (trajectory.waypoints.length === 0) return null;
  if (trajectory.segments.length === 0 || time <= 0) {
    const first = trajectory.waypoints[0];
    return {
      pos: { x: first.pos.x, y: first.pos.y, z: first.pos.z },
      w: first.pos.w,
      p: first.pos.p,
      r: first.pos.r,
      line: first.line,
      weldOn: first.endWeldOn,
      segmentIndex: -1,
      segmentU: 0,
    };
  }

  const clamped = Math.min(time, trajectory.totalDuration);
  for (let i = 0; i < trajectory.segments.length; i++) {
    const seg = trajectory.segments[i];
    if (clamped <= seg.endTime || i === trajectory.segments.length - 1) {
      const u = seg.duration > 0 ? Math.max(0, Math.min(1, (clamped - seg.startTime) / seg.duration)) : 1;
      const fIdx = u * (seg.samples.length - 1);
      const idx0 = Math.floor(fIdx);
      const idx1 = Math.min(seg.samples.length - 1, idx0 + 1);
      const frac = fIdx - idx0;
      const p0 = seg.samples[idx0];
      const p1 = seg.samples[idx1];
      return {
        pos: { x: lerp(p0.x, p1.x, frac), y: lerp(p0.y, p1.y, frac), z: lerp(p0.z, p1.z, frac) },
        w: lerpAngleDeg(seg.from.w, seg.to.w, u),
        p: lerpAngleDeg(seg.from.p, seg.to.p, u),
        r: lerpAngleDeg(seg.from.r, seg.to.r, u),
        line: seg.line,
        weldOn: u >= 1 ? Boolean(trajectory.lineWeldState[seg.line.lineNumber]) : seg.weldOn,
        segmentIndex: i,
        segmentU: u,
      };
    }
  }
  return null;
}

export function getWeldPointIdSet(program: TpProgram | null): Set<number> {
  const ids = new Set<number>();
  if (!program) return ids;
  let weldActive = false;
  for (const line of program.lines) {
    if (line.kind !== "motion" || line.commented || line.posType !== "P" || !line.posIndex) continue;
    if (line.weldAction === "start") {
      weldActive = true;
      ids.add(line.posIndex);
    } else if (line.weldAction === "end") {
      ids.add(line.posIndex);
      weldActive = false;
    } else if (weldActive || line.motionType === "A") {
      ids.add(line.posIndex);
    }
  }
  return ids;
}
