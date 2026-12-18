import React, { useEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import { hasNonZeroOffset } from "../core/kinematics";
import { useI18n } from "../i18n/I18nContext";
import type { EnvMode, ToolOffset } from "../types/fanuc";

export type SaveDialogMode = "overwrite" | "saveAs" | "saveCcm" | null;

interface SaveDialogProps {
  mode: SaveDialogMode;
  sourceName: string;
  activeCcmName: string | null;
  envMode: EnvMode;
  toolOffset: ToolOffset;
  virtualCount: number;
  hasWorkpiece: boolean;
  workpieceName: string | null;
  busy: boolean;
  onClose: () => void;
  onConfirm: (targetName: string, overwrite: boolean) => void;
  onConfirmCcm: (targetName: string, overwrite: boolean, embedWorkpiece: boolean) => void;
  onDownloadCcm: (targetName: string, embedWorkpiece: boolean) => void;
}

function suggestSaveName(sourceName: string, ext: string, suffix = "_edited"): string {
  if (!sourceName) return `program${suffix}${ext}`;
  const dot = sourceName.lastIndexOf(".");
  const stem = dot > 0 ? sourceName.slice(0, dot) : sourceName;
  return `${stem}${suffix}${ext}`;
}

export const SaveDialog: React.FC<SaveDialogProps> = ({
  mode,
  sourceName,
  activeCcmName,
  envMode,
  toolOffset,
  virtualCount,
  hasWorkpiece,
  workpieceName,
  busy,
  onClose,
  onConfirm,
  onConfirmCcm,
  onDownloadCcm,
}) => {
  const { t } = useI18n();
  const [targetName, setTargetName] = useState<string>("");
  const [allowOverwrite, setAllowOverwrite] = useState<boolean>(false);
  const [embedWorkpiece, setEmbedWorkpiece] = useState<boolean>(true);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!mode) return;
    if (mode === "overwrite") {
      setTargetName(sourceName);
      setAllowOverwrite(true);
    } else if (mode === "saveCcm") {
      setTargetName(activeCcmName || suggestSaveName(sourceName, ".ccm", ""));
      setAllowOverwrite(Boolean(activeCcmName));
      setEmbedWorkpiece(true);
    } else {
      setTargetName(suggestSaveName(sourceName, ".TP", "_edited"));
      setAllowOverwrite(false);
    }
  }, [activeCcmName, mode, sourceName]);

  useEffect(() => {
    if (mode === "saveAs" || mode === "saveCcm") {
      const id = window.setTimeout(() => {
        inputRef.current?.focus();
        inputRef.current?.select();
      }, 0);
      return () => window.clearTimeout(id);
    }
    return undefined;
  }, [mode]);

  useEffect(() => {
    if (!mode) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [mode, onClose]);

  if (!mode) return null;

  const isVirtual = envMode === "virtual";
  const showOffset = isVirtual && hasNonZeroOffset(toolOffset);

  let title = t("save.titleSaveAs");
  let confirmLabel = t("save.btnSave");
  if (mode === "overwrite") {
    title = isVirtual ? t("save.titleRealOverwrite") : t("save.titleOverwrite");
    confirmLabel = isVirtual ? t("save.btnRealWrite") : t("save.btnSave");
  } else if (mode === "saveAs") {
    title = isVirtual ? t("save.titleRealCompile") : t("save.titleSaveAs");
    confirmLabel = isVirtual ? t("save.btnRealCompile") : t("save.btnSave");
  } else if (mode === "saveCcm") {
    title = t("save.titleCcm");
    confirmLabel = t("save.btnCcmSave");
  }

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = targetName.trim();
    if (!trimmed || busy) return;
    if (mode === "saveCcm") {
      onConfirmCcm(trimmed, allowOverwrite, embedWorkpiece);
    } else {
      onConfirm(trimmed, mode === "overwrite" ? true : allowOverwrite);
    }
  };

  return (
    <div
      className="modal-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !busy) onClose();
      }}
    >
      <form className="modal-dialog" onSubmit={handleSubmit}>
        <div className="modal-header">
          <span>{title}</span>
          <button type="button" className="modal-close" disabled={busy} onClick={onClose}>
            <X size={14} />
          </button>
        </div>

        <div className="modal-body">
          <div className="prop-section">
            <div className="prop-grid">
              <div className="prop-row">
                <span className="prop-label">{mode === "saveCcm" ? t("save.sourceProgram") : t("save.source")}</span>
                <span className="modal-val mono">{sourceName || "-"}</span>
              </div>

              <div className="prop-row">
                <span className="prop-label">{t("save.env")}</span>
                <span className={`modal-env ${isVirtual ? "virtual" : "real"}`}>
                  {mode === "saveCcm"
                    ? isVirtual
                      ? t("env.virtualShort")
                      : t("env.realShort")
                    : isVirtual
                      ? t("save.envVirtualCompile")
                      : t("env.realShort")}
                </span>
              </div>

              {mode === "saveCcm" && (
                <div className="prop-row">
                  <span className="prop-label">{t("save.virtualObjects")}</span>
                  <span className="modal-val mono">{t("save.countUnit", { count: virtualCount })}</span>
                </div>
              )}

              {mode !== "saveCcm" && showOffset && (
                <div className="prop-row">
                  <span className="prop-label">{t("save.toolOffset")}</span>
                  <span className="modal-val mono">
                    {toolOffset.frame === "tool" ? "Tool" : "User"} | dX:{toolOffset.dx} dY:{toolOffset.dy} dZ:
                    {toolOffset.dz} dW:{toolOffset.dw} dP:{toolOffset.dp} dR:{toolOffset.dr}
                  </span>
                </div>
              )}

              {mode === "overwrite" ? (
                <div className="prop-row">
                  <span className="prop-label">{t("save.targetFile")}</span>
                  <span className="modal-val mono">{sourceName}</span>
                </div>
              ) : (
                <div className="prop-row">
                  <span className="prop-label">{mode === "saveCcm" ? t("save.targetCcm") : t("save.targetFile")}</span>
                  <div className="prop-input-wrap">
                    <input
                      ref={inputRef}
                      type="text"
                      value={targetName}
                      disabled={busy}
                      onChange={(e) => setTargetName(e.target.value)}
                    />
                  </div>
                </div>
              )}
            </div>

            {mode !== "overwrite" && (
              <div className="prop-checks modal-checks-col">
                <label className="check-row">
                  <input
                    type="checkbox"
                    checked={allowOverwrite}
                    disabled={busy}
                    onChange={(e) => setAllowOverwrite(e.target.checked)}
                  />
                  <span>{t("save.allowOverwrite")}</span>
                </label>

                {mode === "saveCcm" && hasWorkpiece && (
                  <label className="check-row">
                    <input
                      type="checkbox"
                      checked={embedWorkpiece}
                      disabled={busy}
                      onChange={(e) => setEmbedWorkpiece(e.target.checked)}
                    />
                    <span>{t("save.embedWorkpiece", { name: workpieceName ?? "" })}</span>
                  </label>
                )}
              </div>
            )}
          </div>
        </div>

        <div className="modal-footer">
          <button type="button" className="prop-btn" disabled={busy} onClick={onClose}>
            {t("save.btnCancel")}
          </button>
          {mode === "saveCcm" && (
            <button
              type="button"
              className="prop-btn"
              disabled={busy || !targetName.trim()}
              onClick={() => onDownloadCcm(targetName.trim(), embedWorkpiece)}
            >
              {t("save.btnCcmDownload")}
            </button>
          )}
          <button type="submit" className="prop-btn primary" disabled={busy || !targetName.trim()}>
            {confirmLabel}
          </button>
        </div>
      </form>
    </div>
  );
};
