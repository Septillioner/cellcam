import React, { useEffect, useRef } from "react";
import { AlertTriangle, ArrowDown, ArrowUp, Copy, MessageSquareCode, Plus, Trash2 } from "lucide-react";
import { useI18n } from "../../../frontend/src/i18n/I18nContext";
import type { TranslationKey } from "../../../frontend/src/i18n/translations";
import type { CamStore, NewLineKind } from "../../../frontend/src/store/useCamStore";
import type { TpLine } from "../../../frontend/src/types/fanuc";

interface ProgramTreePanelProps {
  store: CamStore;
}

const EXTRA_LINE_KINDS: { kind: NewLineKind; labelKey: TranslationKey }[] = [
  { kind: "remark", labelKey: "tree.remark" },
  { kind: "wait", labelKey: "tree.wait" },
  { kind: "call", labelKey: "tree.call" },
  { kind: "blank", labelKey: "tree.blank" },
];

function renderLineTokens(line: TpLine): React.ReactNode {
  if (line.kind !== "motion") {
    return <span className="tok-text">{line.text || ";"}</span>;
  }

  const prefix = line.commented ? "//" : "";
  const speedText =
    line.speedUnit === "WELD_SPEED"
      ? "WELD_SPEED"
      : `${line.speed ?? 0}${line.speedUnit ?? "%"}`;
  const termText =
    line.termType === "CNT" ? `CNT${line.termValue ?? 0}` : "FINE";
  const weldText =
    line.weldAction === "start"
      ? `Weld Start[${(line.weldParams ?? [1, 4]).join(",")}]`
      : line.weldAction === "end"
        ? `Weld End[${(line.weldParams ?? [1, 4]).join(",")}]`
        : "";

  return (
    <>
      {prefix && <span className="tok-comment">{prefix}</span>}
      <span className="tok-motion">{line.motionType ?? "J"} </span>
      <span className="tok-pos">
        {line.posType ?? "P"}[{line.posIndex ?? 1}]
      </span>
      <span className="tok-speed"> {speedText} </span>
      <span className="tok-term">{termText}</span>
      {weldText && <span className="tok-weld"> {weldText}</span>}
    </>
  );
}

export const ProgramTreePanel: React.FC<ProgramTreePanelProps> = ({ store }) => {
  const { t } = useI18n();
  const lines = store.activeProgram?.lines ?? [];
  const activeRowRef = useRef<HTMLDivElement | null>(null);

  const diagMap = new Map<number, string>();
  for (const d of store.analysis.diagnostics) {
    if (!diagMap.has(d.lineNumber)) diagMap.set(d.lineNumber, d.message);
  }

  useEffect(() => {
    activeRowRef.current?.scrollIntoView({ block: "nearest" });
  }, [store.activeLineNumber]);

  return (
    <aside className="cam-panel-left">
      <div className="panel-header">
        <span>{store.activeProgram?.header.name || t("tree.program")}</span>
        <span className="mono-muted">
          {store.activeLineNumber} / {lines.length}
        </span>
      </div>

      <div className="tree-toolbar">
        <button
          type="button"
          className="mini-btn"
          disabled={!store.activeProgram}
          onClick={() => store.insertLine("motion")}
        >
          <Plus size={12} />
          <span>{t("tree.motion")}</span>
        </button>

        <select
          className="mini-select"
          value=""
          disabled={!store.activeProgram}
          onChange={(e) => {
            const val = e.target.value as NewLineKind;
            if (val) store.insertLine(val);
          }}
        >
          <option value="" disabled>
            {t("tree.insertLine")}
          </option>
          {EXTRA_LINE_KINDS.map((opt) => (
            <option key={opt.kind} value={opt.kind}>
              {t(opt.labelKey)}
            </option>
          ))}
        </select>

        <span className="tree-sep" />

        <button
          type="button"
          className="mini-btn icon-only"
          title={t("tree.comment")}
          disabled={!store.activeProgram}
          onClick={() => store.toggleCommentLine(store.activeLineNumber)}
        >
          <MessageSquareCode size={12} />
        </button>
        <button
          type="button"
          className="mini-btn icon-only"
          title={t("tree.moveUp")}
          disabled={!store.activeProgram}
          onClick={() => store.moveLine(store.activeLineNumber, -1)}
        >
          <ArrowUp size={12} />
        </button>
        <button
          type="button"
          className="mini-btn icon-only"
          title={t("tree.moveDown")}
          disabled={!store.activeProgram}
          onClick={() => store.moveLine(store.activeLineNumber, 1)}
        >
          <ArrowDown size={12} />
        </button>
        <button
          type="button"
          className="mini-btn icon-only"
          title={t("tree.duplicate")}
          disabled={!store.activeProgram}
          onClick={() => store.duplicateLine(store.activeLineNumber)}
        >
          <Copy size={12} />
        </button>
        <button
          type="button"
          className="mini-btn icon-only danger"
          title={t("tree.delete")}
          disabled={!store.activeProgram || lines.length <= 1}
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
        {!store.activeProgram ? (
          <div className="empty-state">{t("panel.noProgram")}</div>
        ) : (
          lines.map((line) => {
            const isActive = line.lineNumber === store.activeLineNumber;
            const isWeld = Boolean(store.trajectory.lineWeldState[line.lineNumber]) || line.weldAction === "end";
            const isMotion = line.kind === "motion" && !line.commented;
            const kindClass = isWeld ? "is-weld" : isMotion ? "is-air" : "is-misc";
            const diagMsg = diagMap.get(line.lineNumber);

            return (
              <div
                key={line.lineNumber}
                ref={isActive ? activeRowRef : null}
                className={`line-row ${kindClass} ${isActive ? "active" : ""} ${line.commented ? "commented" : ""}`}
                onClick={() => store.jumpToLine(line.lineNumber)}
              >
                <span className="line-num">{line.lineNumber}</span>
                <span className="line-txt">{renderLineTokens(line)}</span>
                {diagMsg && (
                  <span className="line-warn" title={diagMsg}>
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
