import React from "react";
import { useI18n } from "../i18n/I18nContext";
import type { TranslationKey } from "../i18n/translations";
import type { CamStore } from "../store/useCamStore";

interface StatusBarProps {
  store: CamStore;
}

const GIZMO_LABEL_KEYS: Record<string, TranslationKey> = {
  off: "status.gizmoOff",
  translate: "status.gizmoMove",
  rotate: "status.gizmoRot",
};

export const StatusBar: React.FC<StatusBarProps> = ({ store }) => {
  const { t } = useI18n();

  return (
    <footer className="cam-statusbar">
      <div className="status-left">
        <span className="status-item">{store.projectionMode === "ortho" ? t("status.ortho") : t("status.persp")}</span>
        <span className="status-item">{t(GIZMO_LABEL_KEYS[store.gizmoMode] ?? "status.gizmoOff")}</span>
        <span className="status-item mono">
          {store.cncEnabled
            ? store.activeLineNumber
              ? `N${store.activeLineNumber}`
              : "-"
            : store.selectedPosId
              ? `P[${store.selectedPosId}]`
              : "-"}
        </span>
      </div>

      <div className={`status-center ${store.statusMessage.isError ? "error" : "ok"}`}>
        {store.statusMessage.text}
      </div>

      <div className="status-right">
        <span className="status-item mono">
          {store.cncEnabled
            ? t("status.pathDist", { val: store.analysis.totalLengthMm.toFixed(1) })
            : t("status.weldDist", { val: store.analysis.weldLengthMm.toFixed(1) })}
        </span>
        <span className="status-item mono">
          {store.analysis.totalDurationSec.toFixed(1)} {t("unit.sec")}
        </span>
        <span className="status-item mono">{t("status.changes", { count: store.dirtyCount })}</span>
      </div>
    </footer>
  );
};
