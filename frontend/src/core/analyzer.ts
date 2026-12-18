import { SIM_CONSTANTS } from "../config/constants";
import { DEFAULT_LANGUAGE, translate, type LanguageCode } from "../i18n/translations";
import type { PathAnalysis, PathDiagnostic, SegmentMetric, TpProgram, TrajectoryData } from "../types/fanuc";
import { angularDistanceDeg } from "./kinematics";

export function analyzeProgram(
  program: TpProgram | null,
  trajectory: TrajectoryData,
  lang: LanguageCode = DEFAULT_LANGUAGE
): PathAnalysis {
  if (!program) {
    return {
      totalDurationSec: 0,
      weldDurationSec: 0,
      airDurationSec: 0,
      totalLengthMm: 0,
      weldLengthMm: 0,
      airLengthMm: 0,
      maxAngleDeltaDeg: 0,
      segmentMetrics: [],
      diagnostics: [],
    };
  }

  let weldDurationSec = 0;
  let airDurationSec = 0;
  let weldLengthMm = 0;
  let airLengthMm = 0;
  let maxAngleDeltaDeg = 0;

  const diagnostics: PathDiagnostic[] = [];
  const segmentMetrics: SegmentMetric[] = [];

  for (const line of program.lines) {
    if (line.kind === "motion" && !line.commented && line.posType === "P") {
      if (!line.posIndex || !program.positions[String(line.posIndex)]) {
        diagnostics.push({
          id: `missing-${line.lineNumber}`,
          lineNumber: line.lineNumber,
          severity: "error",
          code: "MISSING_POS",
          message: translate(lang, "diag.missingPos", { id: line.posIndex ?? "?" }),
        });
      }
      if (line.termNote) {
        diagnostics.push({
          id: `tval-${line.lineNumber}`,
          lineNumber: line.lineNumber,
          severity: "info",
          code: "FINE_TVAL",
          message: translate(lang, "diag.fineTval", { note: line.termNote }),
        });
      }
    }
  }

  for (const seg of trajectory.segments) {
    const angleDelta = angularDistanceDeg(seg.from, seg.to);
    if (angleDelta > maxAngleDeltaDeg) maxAngleDeltaDeg = angleDelta;

    if (seg.weldOn) {
      weldDurationSec += seg.duration;
      weldLengthMm += seg.lengthMm;
    } else {
      airDurationSec += seg.duration;
      airLengthMm += seg.lengthMm;
    }

    segmentMetrics.push({
      lineNumber: seg.line.lineNumber,
      fromId: seg.from.id,
      toId: seg.to.id,
      motionType: seg.line.motionType ?? "L",
      weldOn: seg.weldOn,
      lengthMm: seg.lengthMm,
      durationSec: seg.duration,
      angleDeltaDeg: angleDelta,
    });

    if (angleDelta > SIM_CONSTANTS.ORIENTATION_JUMP_WARN_DEG) {
      diagnostics.push({
        id: `ang-${seg.line.lineNumber}`,
        lineNumber: seg.line.lineNumber,
        severity: "warning",
        code: "ORIENTATION_JUMP",
        message: translate(lang, "diag.orientJump", {
          from: seg.from.id,
          to: seg.to.id,
          deg: angleDelta.toFixed(1),
        }),
      });
    }

    const turnsDiffer =
      seg.from.turns[0] !== seg.to.turns[0] ||
      seg.from.turns[1] !== seg.to.turns[1] ||
      seg.from.turns[2] !== seg.to.turns[2];
    if (turnsDiffer) {
      diagnostics.push({
        id: `turn-${seg.line.lineNumber}`,
        lineNumber: seg.line.lineNumber,
        severity: "warning",
        code: "TURN_FLIP",
        message: translate(lang, "diag.turnFlip", {
          from: seg.from.id,
          to: seg.to.id,
          fromTurns: seg.from.turns.join(","),
          toTurns: seg.to.turns.join(","),
        }),
      });
    }
  }

  let openWeldLine: number | null = null;
  for (const line of program.lines) {
    if (line.kind !== "motion" || line.commented) continue;
    if (line.weldAction === "start") openWeldLine = line.lineNumber;
    if (line.weldAction === "end") openWeldLine = null;
  }
  if (openWeldLine !== null) {
    diagnostics.push({
      id: `unclosed-weld-${openWeldLine}`,
      lineNumber: openWeldLine,
      severity: "error",
      code: "WELD_UNCLOSED",
      message: translate(lang, "diag.weldUnclosed", { line: openWeldLine }),
    });
  }

  return {
    totalDurationSec: weldDurationSec + airDurationSec,
    weldDurationSec,
    airDurationSec,
    totalLengthMm: weldLengthMm + airLengthMm,
    weldLengthMm,
    airLengthMm,
    maxAngleDeltaDeg,
    segmentMetrics,
    diagnostics,
  };
}
