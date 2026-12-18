import React from "react";
import { VIEWPORT_CONSTANTS } from "../config/constants";
import { evaluateAtTime } from "../core/trajectory";
import { useI18n } from "../i18n/I18nContext";
import type { CamStore } from "../store/useCamStore";

interface ViewportHudProps {
  store: CamStore;
}

function hexToCss(hex: number): string {
  return `#${hex.toString(16).padStart(6, "0")}`;
}

export const ViewportHud: React.FC<ViewportHudProps> = ({ store }) => {
  const { t } = useI18n();
  const pose = evaluateAtTime(store.trajectory, store.currentTime);
  const posLabel = pose ? `${pose.line.posType ?? "P"}[${pose.line.posIndex ?? "?"}]` : "-";
  const shadowColorCss = hexToCss(
    store.envMode === "virtual" ? VIEWPORT_CONSTANTS.COLORS.SHADOW_REAL : VIEWPORT_CONSTANTS.COLORS.SHADOW_VIRTUAL
  );

  return (
    <>
      <div className="viewport-dro">
        <div className="dro-head">
          <span className="dro-tag">
            {t("hud.linePrefix")}
            {pose ? pose.line.lineNumber : store.activeLineNumber} · {posLabel}
          </span>
          <span className={`dro-arc ${pose?.weldOn ? "on" : "off"}`}>
            <i className="arc-dot" />
            {pose?.weldOn ? t("hud.arcOn") : t("hud.arcOff")}
          </span>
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
        </div>
      </div>

      <div className="viewport-legend">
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
      </div>
    </>
  );
};
