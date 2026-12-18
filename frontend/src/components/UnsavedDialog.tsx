import React, { useEffect } from "react";
import { X } from "lucide-react";
import { useI18n } from "../i18n/I18nContext";

interface UnsavedDialogProps {
  open: boolean;
  docName: string;
  busy: boolean;
  onSave: () => void;
  onDiscard: () => void;
  onCancel: () => void;
}

export const UnsavedDialog: React.FC<UnsavedDialogProps> = ({
  open,
  docName,
  busy,
  onSave,
  onDiscard,
  onCancel,
}) => {
  const { t } = useI18n();

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busy) {
        e.preventDefault();
        onCancel();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [busy, onCancel, open]);

  if (!open) return null;

  return (
    <div
      className="modal-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !busy) onCancel();
      }}
    >
      <div className="modal-dialog modal-compact">
        <div className="modal-header">
          <span>{t("unsaved.title")}</span>
          <button type="button" className="modal-close" disabled={busy} onClick={onCancel}>
            <X size={14} />
          </button>
        </div>

        <div className="modal-body">
          <p className="modal-message">{t("unsaved.body", { name: docName })}</p>
        </div>

        <div className="modal-footer">
          <button type="button" className="prop-btn" disabled={busy} onClick={onDiscard}>
            {t("unsaved.discard")}
          </button>
          <button type="button" className="prop-btn" disabled={busy} onClick={onCancel}>
            {t("save.btnCancel")}
          </button>
          <button type="button" className="prop-btn primary" disabled={busy} onClick={onSave}>
            {t("unsaved.save")}
          </button>
        </div>
      </div>
    </div>
  );
};
