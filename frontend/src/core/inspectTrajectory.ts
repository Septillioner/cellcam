import type {
  PathMotionKind,
  TpCartesianPosition,
  TpLine,
  TpProgram,
  TrajectoryData,
  Vec3,
} from "../types/fanuc";

interface EngineWaypoint {
  lineNumber: number;
  pointId: number;
  xyz: Vec3;
  weldOn: boolean;
}

interface EngineSegment {
  fromId: number;
  toId: number;
  lineNumber: number;
  samples: Vec3[];
  lengthMm: number;
  weldOn: boolean;
  motionType?: string;
  startTime: number;
  endTime: number;
  duration: number;
}

function asMotionKind(value: string | undefined): PathMotionKind | undefined {
  if (value === "rapid" || value === "feed" || value === "arc") return value;
  return undefined;
}

interface EngineTrajectory {
  segments: EngineSegment[];
  waypoints: EngineWaypoint[];
  lineToTime: Record<string, number>;
  totalDuration: number;
}

function asCartesian(program: TpProgram, pointId: number, xyz?: Vec3): TpCartesianPosition | null {
  const existing = program.positions[String(pointId)];
  if (existing?.kind === "cartesian") return existing;
  if (!xyz) return null;
  return {
    id: pointId,
    kind: "cartesian",
    group: 1,
    uf: 0,
    ut: 1,
    x: xyz.x,
    y: xyz.y,
    z: xyz.z,
    w: 0,
    p: 0,
    r: 0,
    turns: [0, 0, 0],
    configByte: 0,
    extAxisDeg: null,
  };
}

function lineFor(program: TpProgram, lineNumber: number): TpLine {
  return (
    program.lines.find((line) => line.lineNumber === lineNumber) ?? {
      lineNumber,
      kind: "motion",
      commented: false,
      text: "",
    }
  );
}

export function trajectoryFromInspect(raw: unknown, program: TpProgram | null): TrajectoryData | null {
  if (!program || !raw || typeof raw !== "object") return null;
  const data = raw as EngineTrajectory;
  if (!Array.isArray(data.waypoints) || !Array.isArray(data.segments)) return null;

  const waypoints = data.waypoints.flatMap((item) => {
    const pos = asCartesian(program, item.pointId, item.xyz);
    if (!pos) return [];
    return [
      {
        line: lineFor(program, item.lineNumber),
        pos,
        segWeldOn: item.weldOn,
        endWeldOn: item.weldOn,
      },
    ];
  });

  const segments = data.segments.flatMap((item) => {
    const from = asCartesian(program, item.fromId);
    const to = asCartesian(program, item.toId);
    if (!from || !to) return [];
    return [
      {
        from,
        to,
        line: lineFor(program, item.lineNumber),
        samples: item.samples ?? [],
        lengthMm: item.lengthMm,
        weldOn: item.weldOn,
        motionType: asMotionKind(item.motionType),
        startTime: item.startTime,
        endTime: item.endTime,
        duration: item.duration,
      },
    ];
  });

  const lineToTime: Record<number, number> = {};
  for (const [key, value] of Object.entries(data.lineToTime ?? {})) {
    lineToTime[Number(key)] = value;
  }
  const lineWeldState: Record<number, boolean> = {};
  for (const waypoint of waypoints) {
    lineWeldState[waypoint.line.lineNumber] = waypoint.endWeldOn;
  }
  return {
    segments,
    waypoints,
    lineToTime,
    lineWeldState,
    totalDuration: data.totalDuration ?? 0,
  };
}
