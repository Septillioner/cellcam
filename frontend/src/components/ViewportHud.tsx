import React from "react";
import { VIEWPORT_CONSTANTS } from "../config/constants";
import { evaluateAtTime } from "../core/trajectory";
import { measureTorchAnglesForDatum, resolvePoseReferenceDatum } from "../core/weldGeometry";
import { useI18n } from "../i18n/I18nContext";
import type { CamStore } from "../store/useCamStore";
import type { PathMotionKind } from "../types/fanuc";

interface ViewportHudProps {
  store: CamStore;
}

function hexToCss(hex: number): string {
  return `#${hex.toString(16).padStart(6, "0")}`;
}

function formatSignedDeg(deg: number): string {
  const fixed = deg.toFixed(1);
  return deg > 0.05 ? `+${fixed}°` : `${fixed}°`;
}

function millMotionKind(
  store: CamStore,
  segmentIndex: number,
  lineNumber: number,
  lineMotion?: string
): PathMotionKind {
  const fromIndex = segmentIndex >= 0 ? store.trajectory.segments[segmentIndex]?.motionType : undefined;
  if (fromIndex) return fromIndex;
  const fromLine = store.trajectory.segments.find((seg) => seg.line.lineNumber === lineNumber)?.motionType;
  if (fromLine) return fromLine;
  if (segmentIndex < 0) {
    const first = store.trajectory.segments[0]?.motionType;
    if (first) return first;
  }
  if (lineMotion === "A") return "arc";
  return "feed";
}

export const ViewportHud: React.FC<ViewportHudProps> = ({ store }) => {
  const { t } = useI18n();
  const pose = evaluateAtTime(store.trajectory, store.currentTime);
  const posId = pose?.line.posIndex;
  const millKind = pose
    ? millMotionKind(store, pose.segmentIndex, pose.line.lineNumber, pose.line.motionType)
    : "rapid";
  const posLabel = store.cncEnabled
    ? pose
      ? String(pose.line.lineNumber)
      : String(store.activeLineNumber)
    : pose
      ? `${pose.line.posType ?? "P"}[${posId ?? "?"}]`
      : "-";

  const refDatum = resolvePoseReferenceDatum(store.evaluatedDatums, store.selectedDatumId, posId);
  const measuredAngles = pose ? measureTorchAnglesForDatum(pose, refDatum) : null;
  const shadowColorCss = hexToCss(VIEWPORT_CONSTANTS.COLORS.SHADOW_VIRTUAL);
  const millStatusKey =
    millKind === "rapid" ? "hud.rapid" : millKind === "arc" ? "hud.arcMove" : "hud.feed";

  return (
    <>
      <div className="viewport-dro">
        <div className="dro-head">
          <span className="dro-tag">
            {t("hud.linePrefix")}
            {pose ? pose.line.lineNumber : store.activeLineNumber} · {posLabel}
          </span>
          {store.cncEnabled ? (
            <span className={`dro-arc ${millKind === "rapid" ? "off" : "on"}`}>
              <i className="arc-dot" />
              {t(millStatusKey)}
            </span>
          ) : (
            <span className={`dro-arc ${pose?.weldOn ? "on" : "off"}`}>
              <i className="arc-dot" />
              {pose?.weldOn ? t("hud.arcOn") : t("hud.arcOff")}
            </span>
          )}
        </div>

        <div className="dro-grid">
          <div className="dro-col">
            <div className="dro-line">
              <span>X</span>
              <strong>{pose ? pose.pos.x.toFixed(2) : "-"}</strong>
            </div>
            <div className="dro-line">
              <span>Y</span>
              <strong>{pose ? pose.pos.y.toFixed(2) : "-"}</strong>
            </div>
            <div className="dro-line">
              <span>Z</span>
              <strong>{pose ? pose.pos.z.toFixed(2) : "-"}</strong>
            </div>
          </div>

          {!store.cncEnabled && (
            <div className="dro-col">
              <div className="dro-line">
                <span>W</span>
                <strong>{pose ? pose.w.toFixed(2) : "-"}</strong>
              </div>
              <div className="dro-line">
                <span>P</span>
                <strong>{pose ? pose.p.toFixed(2) : "-"}</strong>
              </div>
              <div className="dro-line">
                <span>R</span>
                <strong>{pose ? pose.r.toFixed(2) : "-"}</strong>
              </div>
            </div>
          )}
        </div>

        {store.weldingEnabled && (
        <div className="dro-angles">
          <div className="dro-line">
            <span className="dro-angle-label push">
              <i className="angle-swatch push" />
              {t("hud.pushAngle")}
            </span>
            <strong>
              {measuredAngles && measuredAngles.pushAngleDeg !== null
                ? formatSignedDeg(measuredAngles.pushAngleDeg)
                : "-"}
            </strong>
          </div>
          <div className="dro-line">
            <span className="dro-angle-label torch">
              <i className="angle-swatch torch" />
              {t("hud.torchAngle")}
            </span>
            <strong>{measuredAngles ? `${measuredAngles.torchAngleDeg.toFixed(1)}°` : "-"}</strong>
          </div>
        </div>
        )}
      </div>

      <div className="viewport-legend">
        {store.cncEnabled ? (
          <>
            <span>
              <i className="dot" style={{ background: hexToCss(VIEWPORT_CONSTANTS.COLORS.AIR_PATH) }} />
              {t("hud.rapid")}
            </span>
            <span>
              <i className="dot" style={{ background: hexToCss(VIEWPORT_CONSTANTS.COLORS.FEED_PATH) }} />
              {t("hud.feed")}
            </span>
            <span>
              <i className="dot" style={{ background: hexToCss(VIEWPORT_CONSTANTS.COLORS.ARC_PATH) }} />
              {t("hud.arcMove")}
            </span>
          </>
        ) : (
          <>
            <span>
              <i className="dot" style={{ background: hexToCss(VIEWPORT_CONSTANTS.COLORS.AIR_PATH) }} />
              {t("hud.air")}
            </span>
            <span>
              <i className="dot" style={{ background: hexToCss(VIEWPORT_CONSTANTS.COLORS.WELD_IDLE) }} />
              {t("hud.weld")}
            </span>
            <span>
              <i className="dot" style={{ background: hexToCss(VIEWPORT_CONSTANTS.COLORS.WELD_ACTIVE) }} />
              {t("hud.bead")}
            </span>
            {store.showShadow && (
              <span>
                <i className="dot" style={{ background: shadowColorCss }} />
                {t("hud.shadow")}
              </span>
            )}
          </>
        )}
      </div>
    </>
  );
};
