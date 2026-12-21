import type { TpCartesianPosition, TpLine, TpProgram } from "../../../frontend/src/types/fanuc";
import type { GcodeLine, GcodeProgram } from "./types";

const ZERO_TURNS: [number, number, number] = [0, 0, 0];

function cartesianPoint(id: number, x: number, y: number, z: number): TpCartesianPosition {
  return {
    id,
    kind: "cartesian",
    group: 1,
    uf: 0,
    ut: 1,
    x,
    y,
    z,
    w: 0,
    p: 0,
    r: 0,
    turns: ZERO_TURNS,
    configByte: 0,
    extAxisDeg: null,
  };
}

function toTpLine(line: GcodeLine): TpLine {
  if (!line.motion || line.commented) {
    return {
      lineNumber: line.lineNumber,
      kind: line.kind === "blank" ? "blank" : "remark",
      commented: line.commented,
      text: line.text,
      remarkText: line.text,
    };
  }
  return {
    lineNumber: line.lineNumber,
    kind: "motion",
    commented: false,
    text: line.text,
    motionType: line.motion.code === "G2" || line.motion.code === "G3" ? "A" : "L",
    posType: "P",
    posIndex: line.lineNumber,
    speed: line.motion.feedMmPerMin,
    speedUnit: "mm/min",
    termType: "FINE",
    termValue: 0,
  };
}

export function gcodeToTpProgram(program: GcodeProgram): TpProgram {
  const positions: TpProgram["positions"] = {};
  const lines = program.lines.map((line) => {
    if (line.motion && !line.commented) {
      positions[String(line.lineNumber)] = cartesianPoint(
        line.lineNumber,
        line.motion.x,
        line.motion.y,
        line.motion.z
      );
    }
    return toTpLine(line);
  });
  return {
    header: {
      name: program.name,
      owner: "",
      comment: "",
      progSize: 0,
      created: "",
      modified: "",
      lineCount: lines.length,
      memorySize: 0,
      groupMask: 1,
    },
    lines,
    positions,
    warnings: program.warnings ?? [],
  };
}
