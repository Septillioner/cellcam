import React, { useMemo, useRef } from "react";
import { X } from "lucide-react";
import { WELD_VIEW_CONSTANTS } from "../../../frontend/src/config/constants";
import { evaluateAtTime } from "../../../frontend/src/core/trajectory";
import {
  measureTorchAnglesForDatum,
  resolvePoseReferenceDatum,
  sampleTrajectoryAngles,
  type AngleTimeSample,
} from "../../../frontend/src/core/weldGeometry";
import { useI18n } from "../../../frontend/src/i18n/I18nContext";
import type { CamStore } from "../../../frontend/src/store/useCamStore";

interface AngleTimelineChartProps {
  store: CamStore;
}

const CHART_W = 1000;
const CHART_H = 100;

function degToY(deg: number, minDeg: number, maxDeg: number): number {
  const clamped = Math.max(minDeg, Math.min(maxDeg, deg));
  return ((maxDeg - clamped) / (maxDeg - minDeg)) * CHART_H;
}

function timeToX(timeSec: number, totalSec: number): number {
  if (totalSec <= 0) return 0;
  return Math.max(0, Math.min(CHART_W, (timeSec / totalSec) * CHART_W));
}

function buildPolylinePath(
  samples: AngleTimeSample[],
  totalSec: number,
  minDeg: number,
  maxDeg: number,
  pick: (s: AngleTimeSample) => number | null
): string {
  const parts: string[] = [];
  let penDown = false;
  let prevVal: number | null = null;
  for (const s of samples) {
    const val = pick(s);
    if (val === null) {
      penDown = false;
      prevVal = null;
      continue;
    }
    if (prevVal !== null && Math.abs(val - prevVal) > 180) {
      penDown = false;
    }
    const x = timeToX(s.timeSec, totalSec).toFixed(2);
    const y = degToY(val, minDeg, maxDeg).toFixed(2);
    parts.push(`${penDown ? "L" : "M"}${x} ${y}`);
    penDown = true;
    prevVal = val;
  }
  return parts.join(" ");
}

export const AngleTimelineChart: React.FC<AngleTimelineChartProps> = ({ store }) => {
  const { t } = useI18n();
  const svgWrapRef = useRef<HTMLDivElement | null>(null);
  const draggingRef = useRef<boolean>(false);

  const total = store.trajectory.totalDuration;
  const samples = useMemo(
    () => sampleTrajectoryAngles(store.trajectory, store.evaluatedDatums, store.selectedDatumId),
    [store.evaluatedDatums, store.selectedDatumId, store.trajectory]
  );

  const needsFullRange = useMemo(
    () =>
      samples.some(
        (s) =>
          (store.showPushAngle && s.pushAngleDeg !== null && Math.abs(s.pushAngleDeg) > 90) ||
          (store.showTorchAngle && Math.abs(s.torchAngleDeg) > 90)
      ),
    [samples, store.showPushAngle, store.showTorchAngle]
  );

  const minDeg = needsFullRange ? -180 : -90;
  const maxDeg = needsFullRange ? 180 : 90;
  const gridDegs = needsFullRange ? [180, 90, 0, -90, -180] : [90, 45, 0, -45, -90];

  const torchPath = useMemo(
    () => (store.showTorchAngle ? buildPolylinePath(samples, total, minDeg, maxDeg, (s) => s.torchAngleDeg) : ""),
    [maxDeg, minDeg, samples, store.showTorchAngle, total]
  );

  const pushPath = useMemo(
    () => (store.showPushAngle ? buildPolylinePath(samples, total, minDeg, maxDeg, (s) => s.pushAngleDeg) : ""),
    [maxDeg, minDeg, samples, store.showPushAngle, total]
  );

  if (!store.showAngleChart) return null;

  const livePose = evaluateAtTime(store.trajectory, store.currentTime);
  const liveDatum = resolvePoseReferenceDatum(store.evaluatedDatums, store.selectedDatumId, livePose?.line.posIndex);
  const liveAngles = livePose ? measureTorchAnglesForDatum(livePose, liveDatum) : null;
  const cursorPct = total > 0 ? Math.max(0, Math.min(100, (store.currentTime / total) * 100)) : 0;
  const cursorX = timeToX(store.currentTime, total);

  const seekFromClientX = (clientX: number) => {
    const el = svgWrapRef.current;
    if (!el || total <= 0) return;
    const rect = el.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
    store.seekTime(ratio * total);
  };

  return (
    <section className="cam-angle-chart">
      <div className="angle-chart-head">
        <div className="angle-chart-title">
          <span>{t("chart.title")}</span>
          {liveAngles?.datumName && <span className="mono-muted">({liveAngles.datumName})</span>}
        </div>

        <div className="angle-chart-legend">
          <button
            type="button"
            className={`angle-pill ${store.showPushAngle ? "active" : ""}`}
            onClick={() => store.setShowPushAngle(!store.showPushAngle)}
          >
            <i className="angle-swatch push" />
            <span>{t("hud.pushAngle")}:</span>
            <strong className="mono">
              {liveAngles && liveAngles.pushAngleDeg !== null
                ? `${liveAngles.pushAngleDeg > 0.05 ? "+" : ""}${liveAngles.pushAngleDeg.toFixed(1)}°`
                : "-"}
            </strong>
          </button>

          <button
            type="button"
            className={`angle-pill ${store.showTorchAngle ? "active" : ""}`}
            onClick={() => store.setShowTorchAngle(!store.showTorchAngle)}
          >
            <i className="angle-swatch torch" />
            <span>{t("hud.torchAngle")}:</span>
            <strong className="mono">
              {liveAngles ? `${liveAngles.torchAngleDeg.toFixed(1)}°` : "-"}
            </strong>
          </button>

          <span className="mono-muted">
            {store.currentTime.toFixed(2)}s / {total.toFixed(2)}s
          </span>

          <button
            type="button"
            className="angle-chart-close"
            title={t("chart.close")}
            onClick={() => store.setShowAngleChart(false)}
          >
            <X size={12} />
          </button>
        </div>
      </div>

      <div className="angle-chart-body">
        <div className="angle-yaxis">
          <span>+{maxDeg}°</span>
          <span>0°</span>
          <span>{minDeg}°</span>
        </div>

        <div
          ref={svgWrapRef}
          className="angle-chart-canvas"
          onPointerDown={(e) => {
            e.currentTarget.setPointerCapture(e.pointerId);
            draggingRef.current = true;
            seekFromClientX(e.clientX);
          }}
          onPointerMove={(e) => {
            if (!draggingRef.current) return;
            seekFromClientX(e.clientX);
          }}
          onPointerUp={(e) => {
            if (draggingRef.current) {
              draggingRef.current = false;
              e.currentTarget.releasePointerCapture(e.pointerId);
            }
          }}
          onPointerCancel={() => {
            draggingRef.current = false;
          }}
        >
          {samples.length === 0 ? (
            <div className="angle-chart-empty">{t("chart.empty")}</div>
          ) : (
            <svg viewBox={`0 0 ${CHART_W} ${CHART_H}`} preserveAspectRatio="none" className="angle-chart-svg">
              {store.trajectory.segments.map((seg, idx) => {
                if (!seg.weldOn || total <= 0) return null;
                const x1 = timeToX(seg.startTime, total);
                const x2 = timeToX(seg.endTime, total);
                return (
                  <rect
                    key={`${seg.line.lineNumber}-${idx}`}
                    x={x1}
                    y={0}
                    width={Math.max(0.5, x2 - x1)}
                    height={CHART_H}
                    fill="rgba(240, 140, 36, 0.12)"
                  />
                );
              })}

              {gridDegs.map((deg) => {
                const y = degToY(deg, minDeg, maxDeg);
                return (
                  <line
                    key={deg}
                    x1={0}
                    y1={y}
                    x2={CHART_W}
                    y2={y}
                    stroke={deg === 0 ? "rgba(139, 150, 168, 0.45)" : "rgba(50, 57, 70, 0.6)"}
                    strokeDasharray={deg === 0 ? undefined : "4 4"}
                    strokeWidth={1}
                    vectorEffect="non-scaling-stroke"
                  />
                );
              })}

              {pushPath && (
                <path
                  d={pushPath}
                  fill="none"
                  stroke={WELD_VIEW_CONSTANTS.PUSH_ANGLE_CSS}
                  strokeWidth={1.75}
                  vectorEffect="non-scaling-stroke"
                />
              )}

              {torchPath && (
                <path
                  d={torchPath}
                  fill="none"
                  stroke={WELD_VIEW_CONSTANTS.TORCH_ANGLE_CSS}
                  strokeWidth={1.75}
                  vectorEffect="non-scaling-stroke"
                />
              )}
            </svg>
          )}

          {samples.length > 0 && (
            <>
              <div className="angle-playhead" style={{ left: `${cursorPct}%` }} />
              {store.showPushAngle && liveAngles && liveAngles.pushAngleDeg !== null && (
                <span
                  className="angle-cursor-dot push"
                  style={{
                    left: `${(cursorX / CHART_W) * 100}%`,
                    top: `${(degToY(liveAngles.pushAngleDeg, minDeg, maxDeg) / CHART_H) * 100}%`,
                  }}
                />
              )}
              {store.showTorchAngle && liveAngles && (
                <span
                  className="angle-cursor-dot torch"
                  style={{
                    left: `${(cursorX / CHART_W) * 100}%`,
                    top: `${(degToY(liveAngles.torchAngleDeg, minDeg, maxDeg) / CHART_H) * 100}%`,
                  }}
                />
              )}
            </>
          )}
        </div>
      </div>
    </section>
  );
};
