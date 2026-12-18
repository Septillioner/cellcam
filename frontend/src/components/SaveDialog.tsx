import React, { useEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import { hasNonZeroOffset } from "../core/kinematics";
import { useI18n } from "../i18n/I18nContext";
import type { EnvMode, ToolOffset } from "../types/fanuc";

export type SaveDialogMode = "overwrite" | "saveAs" | "saveCcm" | null;

interface SaveDialogProps {
  mode: SaveDialogMode;
  desktopMode: boolean;
  sourceName: string;
  activeCcmName: string | null;
  activeCcmFileId: string | null;
  envMode: EnvMode;
  toolOffset: ToolOffset;
  virtualCount: number;
  hasWorkpiece: boolean;
  workpieceName: string | null;
  busy: boolean;
  onClose: () => void;
  onConfirm: (targetName: string, overwrite: boolean) => void;
  onBrowseSaveTp: () => void;
  onDownloadTp: (targetName: string) => void;
  onConfirmCcm: (targetName: string, overwrite: boolean, embedWorkpiece: boolean, useDialog?: boolean) => void;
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
  desktopMode,
  sourceName,
  activeCcmName,
  activeCcmFileId,
  envMode,
  toolOffset,
  virtualCount,
  hasWorkpiece,
  workpieceName,
  busy,
  onClose,
  onConfirm,
  onBrowseSaveTp,
  onDownloadTp,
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
    if (!desktopMode && (mode === "saveAs" || mode === "saveCcm")) {
      const id = window.setTimeout(() => {
        inputRef.current?.focus();
        inputRef.current?.select();
      }, 0);
      return () => window.clearTimeout(id);
    }
    return undefined;
  }, [desktopMode, mode]);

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
    confirmLabel = desktopMode
      ? t("save.btnCcmBrowse")
      : isVirtual
        ? t("save.btnRealCompile")
        : t("save.btnSave");
  } else if (mode === "saveCcm") {
    title = t("save.titleCcm");
    confirmLabel = desktopMode
      ? activeCcmFileId
        ? t("save.btnCcmSave")
        : t("save.btnCcmBrowse")
      : t("save.btnCcmSave");
  }

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    if (desktopMode && mode === "saveAs") {
      onBrowseSaveTp();
      return;
    }
    const trimmed = targetName.trim();
    if (!trimmed) return;
    if (mode === "saveCcm") {
      const useDialog = desktopMode && !activeCcmFileId;
      onConfirmCcm(trimmed, allowOverwrite, embedWorkpiece, useDialog);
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

              {mode === "overwrite" || (desktopMode && mode === "saveAs") ? (
                mode === "overwrite" ? (
                  <div className="prop-row">
                    <span className="prop-label">{t("save.targetFile")}</span>
                    <span className="modal-val mono">{sourceName}</span>
                  </div>
                ) : null
              ) : !desktopMode ? (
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
              ) : null}
            </div>

            {mode !== "overwrite" && (
              <div className="prop-checks modal-checks-col">
                {!desktopMode && (
                  <label className="check-row">
                    <input
                      type="checkbox"
                      checked={allowOverwrite}
                      disabled={busy}
                      onChange={(e) => setAllowOverwrite(e.target.checked)}
                    />
                    <span>{t("save.allowOverwrite")}</span>
                  </label>
                )}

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
          {mode === "saveAs" && !desktopMode && (
            <button
              type="button"
              className="prop-btn"
              disabled={busy || !targetName.trim()}
              onClick={() => onDownloadTp(targetName.trim())}
            >
              {t("save.btnTpDownload")}
            </button>
          )}
          {mode === "saveCcm" && !desktopMode && (
            <button
              type="button"
              className="prop-btn"
              disabled={busy || !targetName.trim()}
              onClick={() => onDownloadCcm(targetName.trim(), embedWorkpiece)}
            >
              {t("save.btnCcmDownload")}
            </button>
          )}
          {mode === "saveCcm" && desktopMode && activeCcmFileId && (
            <button
              type="button"
              className="prop-btn"
              disabled={busy}
              onClick={() => onConfirmCcm(targetName.trim() || "project.ccm", false, embedWorkpiece, true)}
            >
              {t("save.btnCcmBrowse")}
            </button>
          )}
          <button
            type="submit"
            className="prop-btn primary"
            disabled={busy || (!desktopMode && mode !== "overwrite" && !targetName.trim())}
          >
            {confirmLabel}
          </button>
        </div>
      </form>
    </div>
  );
};
