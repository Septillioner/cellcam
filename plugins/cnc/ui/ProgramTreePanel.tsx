import React, { useEffect, useRef } from "react";
import { AlertTriangle, ArrowDown, ArrowUp, MessageSquareCode, Plus, Trash2 } from "lucide-react";
import { useI18n } from "../../../frontend/src/i18n/I18nContext";
import type { CamStore } from "../../../frontend/src/store/useCamStore";

interface ProgramTreePanelProps {
  store: CamStore;
}

export const ProgramTreePanel: React.FC<ProgramTreePanelProps> = ({ store }) => {
  const { t } = useI18n();
  const lines = store.gcodeProgram?.lines ?? [];
  const activeRowRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    activeRowRef.current?.scrollIntoView({ block: "nearest" });
  }, [store.activeLineNumber]);

  return (
    <aside className="cam-panel-left">
      <div className="panel-header">
        <span>{store.gcodeProgram?.name || t("tree.program")}</span>
        <span className="mono-muted">
          {store.activeLineNumber} / {lines.length}
        </span>
      </div>

      <div className="tree-toolbar">
        <button
          type="button"
          className="mini-btn"
          disabled={store.busy}
          onClick={() => store.insertLine("motion")}
        >
          <Plus size={12} />
          <span>{t("tree.motion")}</span>
        </button>
        <span className="tree-sep" />
        <button
          type="button"
          className="mini-btn icon-only"
          title={t("tree.comment")}
          disabled={!store.gcodeProgram}
          onClick={() => store.toggleCommentLine(store.activeLineNumber)}
        >
          <MessageSquareCode size={12} />
        </button>
        <button
          type="button"
          className="mini-btn icon-only"
          title={t("tree.moveUp")}
          disabled={!store.gcodeProgram}
          onClick={() => store.moveLine(store.activeLineNumber, -1)}
        >
          <ArrowUp size={12} />
        </button>
        <button
          type="button"
          className="mini-btn icon-only"
          title={t("tree.moveDown")}
          disabled={!store.gcodeProgram}
          onClick={() => store.moveLine(store.activeLineNumber, 1)}
        >
          <ArrowDown size={12} />
        </button>
        <button
          type="button"
          className="mini-btn icon-only danger"
          title={t("tree.delete")}
          disabled={!store.gcodeProgram || lines.length <= 1}
          onClick={() => store.deleteLine(store.activeLineNumber)}
        >
          <Trash2 size={12} />
        </button>
      </div>

      <div className="tree-cols">
        <span className="tree-col-num">#</span>
        <span className="tree-col-cmd">{t("tree.colCmd")}</span>
      </div>

      <div className="line-list">
        {!store.gcodeProgram ? (
          <div className="empty-state">{t("panel.noGcode")}</div>
        ) : (
          lines.map((line) => {
            const isActive = line.lineNumber === store.activeLineNumber;
            const isRapid = line.motion?.code === "G0";
            const isMotion = Boolean(line.motion) && !line.commented;
            const kindClass = isMotion ? (isRapid ? "is-air" : "is-weld") : "is-misc";
            const warning = store.gcodeProgram?.warnings.find((item) => item.includes(`Line ${line.lineNumber}:`));
            return (
              <div
                key={line.lineNumber}
                ref={isActive ? activeRowRef : null}
                className={`line-row ${kindClass} ${isActive ? "active" : ""} ${line.commented ? "commented" : ""}`}
                onClick={() => store.jumpToLine(line.lineNumber)}
              >
                <span className="line-num">{line.lineNumber}</span>
                <span className="line-txt">
                  <span className="tok-text">{line.text || " "}</span>
                </span>
                {warning && (
                  <span className="line-warn" title={warning}>
                    <AlertTriangle size={12} />
                  </span>
                )}
              </div>
            );
          })
        )}
      </div>
    </aside>
  );
};
