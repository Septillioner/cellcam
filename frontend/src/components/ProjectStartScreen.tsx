import React, { useEffect, useMemo, useRef, useState } from "react";
import { FolderOpen, Plus } from "lucide-react";
import { useI18n } from "../i18n/I18nContext";
import { SUPPORTED_LANGUAGES } from "../i18n/translations";
import type { CamStore } from "../store/useCamStore";

interface ProjectStartScreenProps {
  store: CamStore;
}

export const ProjectStartScreen: React.FC<ProjectStartScreenProps> = ({ store }) => {
  const { lang, setLang, t } = useI18n();
  const [step, setStep] = useState<"home" | "machine">("home");
  const [selected, setSelected] = useState(store.machines[0]?.id ?? "");
  const [dragOver, setDragOver] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!selected && store.machines[0]) {
      setSelected(store.machines[0].id);
    }
  }, [selected, store.machines]);

  const recentProjects = useMemo(
    () => store.recentFiles.filter((item) => item.format === "ccm"),
    [store.recentFiles]
  );

  const openProject = () => {
    if (store.desktopMode) {
      void store.openWithDesktopDialog("project");
      return;
    }
    fileInputRef.current?.click();
  };

  const openRecent = (id: string) => {
    void store.openRecentFile(id);
  };

  return (
    <div
      className={`project-start ${dragOver ? "drag-over" : ""}`}
      onDragOver={(e) => {
        e.preventDefault();
        setDragOver(true);
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDragOver(false);
        const file = e.dataTransfer.files?.[0];
        if (file) void store.openLocalProgramFile(file);
      }}
    >
      <header className="project-start-bar">
        <div className="brand-lockup">
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <rect x="1.5" y="1.5" width="13" height="13" rx="2" stroke="#388bfd" strokeWidth="1.4" />
            <path d="M4.5 11.5L8 4.5L11.5 11.5" stroke="#e6edf3" strokeWidth="1.4" />
            <circle cx="8" cy="4.5" r="1.3" fill="#ff9f1c" />
          </svg>
          <span className="cam-brand">CellCAM</span>
        </div>
        <div className="lang-switch" role="group" aria-label={t("menu.language")}>
          {SUPPORTED_LANGUAGES.map((entry) => (
            <button
              key={entry.code}
              type="button"
              className={`lang-btn ${lang === entry.code ? "active" : ""}`}
              title={entry.label}
              onClick={() => setLang(entry.code)}
            >
              {entry.short}
            </button>
          ))}
        </div>
      </header>

      <div className="project-start-body">
        {step === "home" ? (
          <>
            <section className="project-start-main">
              <h1>{t("start.title")}</h1>
              <p>{t("start.subtitle")}</p>
              <div className="project-start-actions">
                <button
                  type="button"
                  className="project-start-action"
                  disabled={store.busy}
                  onClick={() => setStep("machine")}
                >
                  <Plus size={16} />
                  <span>
                    <strong>{t("start.new")}</strong>
                    <em>{t("start.newHint")}</em>
                  </span>
                </button>
                <button
                  type="button"
                  className="project-start-action"
                  disabled={store.busy}
                  onClick={openProject}
                >
                  <FolderOpen size={16} />
                  <span>
                    <strong>{t("start.open")}</strong>
                    <em>{t("start.openHint")}</em>
                  </span>
                </button>
              </div>
              {store.statusMessage.text ? (
                <p className={`project-start-status ${store.statusMessage.isError ? "error" : ""}`}>
                  {store.statusMessage.text}
                </p>
              ) : null}
            </section>

            <aside className="project-start-recent">
              <div className="project-start-recent-head">
                <h2>{t("start.recent")}</h2>
                {recentProjects.length > 0 ? (
                  <button type="button" className="mini-btn" onClick={() => void store.clearRecentFiles()}>
                    {t("menu.file.clearRecent")}
                  </button>
                ) : null}
              </div>
              {recentProjects.length === 0 ? (
                <p className="project-start-empty">{t("start.recentEmpty")}</p>
              ) : (
                <div className="project-start-recent-list">
                  {recentProjects.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      className="project-start-recent-item"
                      disabled={!item.exists || store.busy}
                      onClick={() => openRecent(item.id)}
                    >
                      <strong>{item.name}</strong>
                      <span>
                        {item.folder}
                        {item.lastOpened ? ` · ${item.lastOpened}` : ""}
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </aside>
          </>
        ) : (
          <section className="project-start-machine">
            <button type="button" className="mini-btn" onClick={() => setStep("home")}>
              {t("start.back")}
            </button>
            <h1>{t("machine.title")}</h1>
            <p>{t("machine.subtitle")}</p>
            <div className="machine-list">
              {store.machines.map((machine) => (
                <button
                  key={machine.id}
                  type="button"
                  className={`machine-item ${selected === machine.id ? "active" : ""}`}
                  onClick={() => setSelected(machine.id)}
                >
                  <strong>{machine.name}</strong>
                  <span>
                    {machine.vendor} · {machine.axes} {t("start.axes")}
                  </span>
                </button>
              ))}
            </div>
            <button
              type="button"
              className="prop-btn primary"
              disabled={!selected || store.busy}
              onClick={() => void store.startProject(selected)}
            >
              {t("machine.start")}
            </button>
          </section>
        )}
      </div>

      <input
        ref={fileInputRef}
        type="file"
        accept=".ccm,.CCM"
        className="hidden-input"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) void store.openLocalProgramFile(file);
          e.target.value = "";
        }}
      />
    </div>
  );
};
