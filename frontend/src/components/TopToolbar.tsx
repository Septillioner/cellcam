import React, { useEffect, useRef, useState } from "react";
import {
  Box,
  Check,
  Compass,
  Crosshair,
  Download,
  Eye,
  FileCode2,
  FilePlus2,
  Flame,
  FolderOpen,
  Grid,
  Layers,
  Maximize2,
  MousePointer,
  Move,
  Package,
  Plus,
  Redo2,
  RefreshCw,
  RotateCcw,
  RotateCw,
  Save,
  Tag,
  Target,
  Undo2,
  Wrench,
} from "lucide-react";
import { hasNonZeroOffset } from "../core/kinematics";
import { useI18n } from "../i18n/I18nContext";
import { SUPPORTED_LANGUAGES } from "../i18n/translations";
import type { CamStore } from "../store/useCamStore";

interface TopToolbarProps {
  store: CamStore;
  onOpenSaveOverwrite: () => void;
  onOpenSaveAs: () => void;
  onOpenSaveCcm: () => void;
  openFileInputRef: React.RefObject<HTMLInputElement | null>;
}

type MenuId = "file" | "edit" | "view" | "env";

type MenuEntry =
  | { kind: "sep"; key: string }
  | {
      kind: "item";
      key: string;
      label: string;
      shortcut?: string;
      disabled?: boolean;
      checked?: boolean;
      onSelect: () => void;
    };

export const TopToolbar: React.FC<TopToolbarProps> = ({
  store,
  onOpenSaveOverwrite,
  onOpenSaveAs,
  onOpenSaveCcm,
  openFileInputRef,
}) => {
  const { lang, setLang, t } = useI18n();
  const workpieceFileRef = useRef<HTMLInputElement | null>(null);
  const menuStripRef = useRef<HTMLDivElement | null>(null);
  const [openMenu, setOpenMenu] = useState<MenuId | null>(null);

  const isVirtual = store.envMode === "virtual";
  const isOrtho = store.projectionMode === "ortho";
  const hasTpSource = Boolean(store.sourceBase64 || (store.sourceMode === "server" && /\.tp$/i.test(store.sourceName)));
  const canOverwrite = Boolean(store.sourceMode === "server" && /\.tp$/i.test(store.sourceName));

  const selectedProf = store.toolProfiles.find((p) => p.id === store.selectedProfileId);
  const toolSummary = selectedProf
    ? selectedProf.name
    : hasNonZeroOffset(store.toolOffset)
      ? `${store.toolOffset.dx}/${store.toolOffset.dy}/${store.toolOffset.dz}`
      : t("tool.noOffset");

  useEffect(() => {
    if (!openMenu) return;
    const onPointerDown = (e: PointerEvent) => {
      if (menuStripRef.current && !menuStripRef.current.contains(e.target as Node)) {
        setOpenMenu(null);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpenMenu(null);
    };
    document.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [openMenu]);

  const handleQuickSave = () => {
    if (canOverwrite) {
      onOpenSaveOverwrite();
    } else if (hasTpSource) {
      onOpenSaveAs();
    }
  };

  const menus: Record<MenuId, { label: string; items: MenuEntry[] }> = {
    file: {
      label: t("menu.file"),
      items: [
        {
          kind: "item",
          key: "open",
          label: t("menu.file.open"),
          shortcut: "Ctrl+O",
          onSelect: () => openFileInputRef.current?.click(),
        },
        {
          kind: "item",
          key: "workpiece",
          label: t("menu.file.workpiece"),
          onSelect: () => workpieceFileRef.current?.click(),
        },
        {
          kind: "item",
          key: "refresh",
          label: t("menu.file.refresh"),
          onSelect: () => void store.refreshFiles(),
        },
        { kind: "sep", key: "sep-file-1" },
        {
          kind: "item",
          key: "save",
          label: isVirtual ? t("menu.file.saveReal") : t("menu.file.save"),
          shortcut: "Ctrl+S",
          disabled: !canOverwrite || store.busy,
          onSelect: onOpenSaveOverwrite,
        },
        {
          kind: "item",
          key: "save-as",
          label: isVirtual ? t("menu.file.compileReal") : t("menu.file.saveAs"),
          shortcut: "Ctrl+Shift+S",
          disabled: !hasTpSource || store.busy,
          onSelect: onOpenSaveAs,
        },
        {
          kind: "item",
          key: "save-ccm",
          label: t("menu.file.saveCcm"),
          shortcut: "Ctrl+Shift+C",
          disabled: !store.activeProgram || store.busy,
          onSelect: onOpenSaveCcm,
        },
        {
          kind: "item",
          key: "export-ls",
          label: t("menu.file.exportLs"),
          disabled: !store.activeProgram,
          onSelect: store.downloadLs,
        },
      ],
    },
    edit: {
      label: t("menu.edit"),
      items: [
        {
          kind: "item",
          key: "undo",
          label: t("menu.edit.undo"),
          shortcut: "Ctrl+Z",
          disabled: !store.canUndo,
          onSelect: store.undo,
        },
        {
          kind: "item",
          key: "redo",
          label: t("menu.edit.redo"),
          shortcut: "Ctrl+Y",
          disabled: !store.canRedo,
          onSelect: store.redo,
        },
        {
          kind: "item",
          key: "revert",
          label: t("menu.edit.revert"),
          disabled: store.dirtyCount === 0,
          onSelect: store.revertAllEdits,
        },
        { kind: "sep", key: "sep-edit-1" },
        {
          kind: "item",
          key: "gizmo-off",
          label: t("menu.edit.selectMode"),
          shortcut: "Esc",
          checked: store.gizmoMode === "off",
          onSelect: () => store.setGizmoMode("off"),
        },
        {
          kind: "item",
          key: "gizmo-move",
          label: t("menu.edit.moveGizmo"),
          shortcut: "G",
          checked: store.gizmoMode === "translate",
          onSelect: () => store.setGizmoMode("translate"),
        },
        {
          kind: "item",
          key: "gizmo-rot",
          label: t("menu.edit.rotateGizmo"),
          shortcut: "R",
          checked: store.gizmoMode === "rotate",
          onSelect: () => store.setGizmoMode("rotate"),
        },
      ],
    },
    view: {
      label: t("menu.view"),
      items: [
        {
          kind: "item",
          key: "proj-ortho",
          label: t("menu.view.ortho"),
          shortcut: "O",
          checked: isOrtho,
          onSelect: () => store.setProjectionMode("ortho"),
        },
        {
          kind: "item",
          key: "proj-persp",
          label: t("menu.view.persp"),
          shortcut: "O",
          checked: !isOrtho,
          onSelect: () => store.setProjectionMode("persp"),
        },
        { kind: "sep", key: "sep-view-1" },
        {
          kind: "item",
          key: "fit",
          label: t("menu.view.fit"),
          shortcut: "F",
          onSelect: () => store.requestCameraFocus("all"),
        },
        {
          kind: "item",
          key: "weld",
          label: t("menu.view.weld"),
          onSelect: () => store.requestCameraFocus("weld"),
        },
        {
          kind: "item",
          key: "iso",
          label: t("menu.view.iso"),
          onSelect: () => store.requestCameraFocus("preset", "iso"),
        },
        { kind: "sep", key: "sep-view-2" },
        {
          kind: "item",
          key: "torch",
          label: t("menu.view.torch"),
          checked: store.showTorch,
          onSelect: () => store.setShowTorch(!store.showTorch),
        },
        {
          kind: "item",
          key: "labels",
          label: t("menu.view.labels"),
          checked: store.showLabels,
          onSelect: () => store.setShowLabels(!store.showLabels),
        },
        {
          kind: "item",
          key: "grid",
          label: t("menu.view.grid"),
          checked: store.showGrid,
          onSelect: () => store.setShowGrid(!store.showGrid),
        },
        {
          kind: "item",
          key: "shadow",
          label: t("menu.view.shadow"),
          checked: store.showShadow,
          onSelect: () => store.setShowShadow(!store.showShadow),
        },
        {
          kind: "item",
          key: "datum",
          label: t("menu.view.datum"),
          checked: store.showVirtualObjects,
          onSelect: () => store.setShowVirtualObjects(!store.showVirtualObjects),
        },
        { kind: "sep", key: "sep-view-3" },
        ...SUPPORTED_LANGUAGES.map((entry) => ({
          kind: "item" as const,
          key: `lang-${entry.code}`,
          label: `${t("menu.language")}: ${entry.label}`,
          checked: lang === entry.code,
          onSelect: () => setLang(entry.code),
        })),
      ],
    },
    env: {
      label: t("menu.env"),
      items: [
        {
          kind: "item",
          key: "env-real",
          label: t("menu.env.real"),
          checked: !isVirtual,
          onSelect: () => store.switchEnvironment("real"),
        },
        {
          kind: "item",
          key: "env-virtual",
          label: t("menu.env.virtual"),
          checked: isVirtual,
          onSelect: () => store.switchEnvironment("virtual"),
        },
        { kind: "sep", key: "sep-env-1" },
        {
          kind: "item",
          key: "env-center-weld",
          label: t("menu.env.centerWeld"),
          disabled: !store.activeProgram || store.busy,
          onSelect: () => void store.centerWeldToOrigin(),
        },
        {
          kind: "item",
          key: "tool-tab",
          label: t("menu.env.toolProfiles"),
          onSelect: () => store.setInspectorTab("tool"),
        },
      ],
    },
  };

  const docTabs: { name: string; format: "tp" | "ls" | "ccm"; isLocal: boolean }[] = store.workspaceFiles.map((f) => ({
    name: f.name,
    format: f.format,
    isLocal: false,
  }));

  if (store.activeCcmName && !docTabs.some((tItem) => tItem.name === store.activeCcmName)) {
    docTabs.unshift({ name: store.activeCcmName, format: "ccm", isLocal: true });
  } else if (
    !store.activeCcmName &&
    store.sourceMode === "local" &&
    store.sourceName &&
    !docTabs.some((tItem) => tItem.name === store.sourceName)
  ) {
    docTabs.unshift({
      name: store.sourceName,
      format: /\.ls$/i.test(store.sourceName) ? "ls" : "tp",
      isLocal: true,
    });
  }

  return (
    <header className="cam-header">
      <div className="cam-menubar">
        <div className="menubar-left" ref={menuStripRef}>
          <div className="brand-lockup">
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <rect x="1.5" y="1.5" width="13" height="13" rx="2" stroke="#388bfd" strokeWidth="1.4" />
              <path d="M4.5 11.5L8 4.5L11.5 11.5" stroke="#e6edf3" strokeWidth="1.4" />
              <circle cx="8" cy="4.5" r="1.3" fill="#ff9f1c" />
            </svg>
            <span className="cam-brand">CellCAM</span>
          </div>

          <div className="menu-strip">
            {(Object.keys(menus) as MenuId[]).map((id) => {
              const def = menus[id];
              const isOpen = openMenu === id;
              return (
                <div key={id} className="menu-root">
                  <button
                    type="button"
                    className={`menu-trigger ${isOpen ? "open" : ""}`}
                    onClick={() => setOpenMenu(isOpen ? null : id)}
                    onMouseEnter={() => {
                      if (openMenu) setOpenMenu(id);
                    }}
                  >
                    {def.label}
                  </button>

                  {isOpen && (
                    <div className="menu-dropdown">
                      {def.items.map((entry) => {
                        if (entry.kind === "sep") {
                          return <div key={entry.key} className="menu-sep" />;
                        }
                        return (
                          <button
                            key={entry.key}
                            type="button"
                            className="menu-item"
                            disabled={entry.disabled}
                            onClick={() => {
                              setOpenMenu(null);
                              entry.onSelect();
                            }}
                          >
                            <span className="menu-item-check">
                              {entry.checked ? <Check size={11} /> : null}
                            </span>
                            <span className="menu-item-label">{entry.label}</span>
                            {entry.shortcut && <span className="menu-item-shortcut">{entry.shortcut}</span>}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>

        <div className="menubar-right">
          <div className="qat-group">
            <button
              type="button"
              className="qat-btn"
              title={t("qat.open")}
              onClick={() => openFileInputRef.current?.click()}
            >
              <FolderOpen size={13} />
            </button>
            <button
              type="button"
              className="qat-btn"
              title={isVirtual ? t("qat.saveReal") : t("qat.save")}
              disabled={!hasTpSource || store.busy}
              onClick={handleQuickSave}
            >
              <Save size={13} />
            </button>
            <button
              type="button"
              className="qat-btn"
              title={isVirtual ? t("qat.compileReal") : t("qat.saveAs")}
              disabled={!hasTpSource || store.busy}
              onClick={onOpenSaveAs}
            >
              <FilePlus2 size={13} />
            </button>
            <button
              type="button"
              className="qat-btn"
              title={t("qat.saveCcm")}
              disabled={!store.activeProgram || store.busy}
              onClick={onOpenSaveCcm}
            >
              <Package size={13} />
            </button>
            <button
              type="button"
              className="qat-btn"
              title={t("qat.exportLs")}
              disabled={!store.activeProgram}
              onClick={store.downloadLs}
            >
              <Download size={13} />
            </button>
            <button
              type="button"
              className="qat-btn"
              title={t("qat.undo")}
              disabled={!store.canUndo}
              onClick={store.undo}
            >
              <Undo2 size={13} />
            </button>
            <button
              type="button"
              className="qat-btn"
              title={t("qat.redo")}
              disabled={!store.canRedo}
              onClick={store.redo}
            >
              <Redo2 size={13} />
            </button>
          </div>

          <div className="menubar-sep" />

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

          <div className="menubar-sep" />

          <div className="env-switch">
            <button
              type="button"
              className={`env-btn ${!isVirtual ? "active-real" : ""}`}
              onClick={() => store.switchEnvironment("real")}
            >
              {t("env.realShort")}
            </button>
            <button
              type="button"
              className={`env-btn ${isVirtual ? "active-virtual" : ""}`}
              onClick={() => store.switchEnvironment("virtual")}
            >
              {t("env.virtualShort")}
            </button>
          </div>
        </div>
      </div>

      <div className="cam-docbar">
        <div className="doc-tabs">
          {docTabs.map((tab) => {
            const isCcm = tab.format === "ccm";
            const isActive = store.activeCcmName
              ? tab.name === store.activeCcmName
              : tab.name === store.sourceName &&
                ((tab.isLocal && store.sourceMode === "local") || (!tab.isLocal && store.sourceMode === "server"));
            return (
              <button
                key={`${tab.isLocal ? "local" : "srv"}-${tab.name}`}
                type="button"
                className={`doc-tab ${isCcm ? "is-ccm" : ""} ${isActive ? "active" : ""} ${isActive && isVirtual ? "virtual" : ""}`}
                onClick={() => {
                  if (!isActive && !tab.isLocal) void store.openWorkspaceFile(tab.name);
                }}
              >
                {isCcm ? <Package size={12} /> : <FileCode2 size={12} />}
                <span className="doc-tab-name">{tab.name}</span>
                {isActive && store.dirtyCount > 0 && <span className="doc-dirty-dot" />}
              </button>
            );
          })}
        </div>

        <div className="docbar-actions">
          <button
            type="button"
            className="qat-btn"
            title={t("qat.saveCcm")}
            disabled={!store.activeProgram || store.busy}
            onClick={onOpenSaveCcm}
          >
            <Package size={12} />
          </button>
          <button
            type="button"
            className="qat-btn"
            title={t("qat.openLocal")}
            onClick={() => openFileInputRef.current?.click()}
          >
            <Plus size={13} />
          </button>
          <button
            type="button"
            className="qat-btn"
            title={t("qat.refresh")}
            onClick={() => void store.refreshFiles()}
          >
            <RefreshCw size={12} />
          </button>
        </div>
      </div>

      <div className="cam-ribbon">
        <div className="ribbon-group">
          <div className="ribbon-controls">
            <button
              type="button"
              className={`ribbon-btn ${store.gizmoMode === "off" ? "active" : ""}`}
              title={t("ribbon.btn.selectTitle")}
              onClick={() => store.setGizmoMode("off")}
            >
              <MousePointer size={15} />
              <span>{t("ribbon.btn.select")}</span>
            </button>
            <button
              type="button"
              className={`ribbon-btn ${store.gizmoMode === "translate" ? "active" : ""}`}
              title={t("ribbon.btn.moveTitle")}
              onClick={() => store.setGizmoMode("translate")}
            >
              <Move size={15} />
              <span>{t("ribbon.btn.move")}</span>
            </button>
            <button
              type="button"
              className={`ribbon-btn ${store.gizmoMode === "rotate" ? "active" : ""}`}
              title={t("ribbon.btn.rotateTitle")}
              onClick={() => store.setGizmoMode("rotate")}
            >
              <RotateCw size={15} />
              <span>{t("ribbon.btn.rotate")}</span>
            </button>
            <button
              type="button"
              className="ribbon-btn"
              title={t("qat.undo")}
              disabled={!store.canUndo}
              onClick={store.undo}
            >
              <Undo2 size={15} />
              <span>{t("ribbon.btn.undo")}</span>
            </button>
            <button
              type="button"
              className="ribbon-btn"
              title={t("qat.redo")}
              disabled={!store.canRedo}
              onClick={store.redo}
            >
              <Redo2 size={15} />
              <span>{t("ribbon.btn.redo")}</span>
            </button>
            <button
              type="button"
              className="ribbon-btn"
              title={t("ribbon.btn.revertTitle")}
              disabled={store.dirtyCount === 0}
              onClick={store.revertAllEdits}
            >
              <RotateCcw size={15} />
              <span>{t("ribbon.btn.revert")}</span>
            </button>
          </div>
          <div className="ribbon-label">{t("ribbon.edit")}</div>
        </div>

        <div className="ribbon-sep" />

        <div className="ribbon-group">
          <div className="ribbon-controls">
            <button
              type="button"
              className={`ribbon-btn ${isOrtho ? "active" : ""}`}
              title={t("ribbon.btn.projTitle")}
              onClick={() => store.setProjectionMode(isOrtho ? "persp" : "ortho")}
            >
              {isOrtho ? <Box size={15} /> : <Layers size={15} />}
              <span>{isOrtho ? t("ribbon.btn.ortho") : t("ribbon.btn.persp")}</span>
            </button>
            <button
              type="button"
              className={`ribbon-btn ${store.showTorch ? "active" : ""}`}
              onClick={() => store.setShowTorch(!store.showTorch)}
            >
              <Flame size={15} />
              <span>{t("ribbon.btn.torch")}</span>
            </button>
            <button
              type="button"
              className={`ribbon-btn ${store.showLabels ? "active" : ""}`}
              onClick={() => store.setShowLabels(!store.showLabels)}
            >
              <Tag size={15} />
              <span>{t("ribbon.btn.labels")}</span>
            </button>
            <button
              type="button"
              className={`ribbon-btn ${store.showGrid ? "active" : ""}`}
              onClick={() => store.setShowGrid(!store.showGrid)}
            >
              <Grid size={15} />
              <span>{t("ribbon.btn.grid")}</span>
            </button>
            <button
              type="button"
              className={`ribbon-btn ${store.showShadow ? "active" : ""}`}
              title={t("ribbon.btn.shadowTitle")}
              onClick={() => store.setShowShadow(!store.showShadow)}
            >
              <Eye size={15} />
              <span>{t("ribbon.btn.shadow")}</span>
            </button>
            <button
              type="button"
              className={`ribbon-btn ${store.showVirtualObjects ? "active" : ""}`}
              onClick={() => store.setShowVirtualObjects(!store.showVirtualObjects)}
            >
              <Compass size={15} />
              <span>{t("ribbon.btn.datum")}</span>
            </button>
          </div>
          <div className="ribbon-label">{t("ribbon.view")}</div>
        </div>

        <div className="ribbon-sep" />

        <div className="ribbon-group">
          <div className="ribbon-controls">
            <button
              type="button"
              className="ribbon-btn"
              title={t("ribbon.btn.fitTitle")}
              onClick={() => store.requestCameraFocus("all")}
            >
              <Maximize2 size={15} />
              <span>{t("ribbon.btn.fit")}</span>
            </button>
            <button
              type="button"
              className="ribbon-btn"
              title={t("ribbon.btn.weldTitle")}
              onClick={() => store.requestCameraFocus("weld")}
            >
              <Crosshair size={15} />
              <span>{t("ribbon.btn.weld")}</span>
            </button>
            <button
              type="button"
              className="ribbon-btn"
              title={t("ribbon.btn.isoTitle")}
              onClick={() => store.requestCameraFocus("preset", "iso")}
            >
              <Compass size={15} />
              <span>{t("ribbon.btn.iso")}</span>
            </button>
          </div>
          <div className="ribbon-label">{t("ribbon.camera")}</div>
        </div>

        <div className="ribbon-sep" />

        <div className="ribbon-group">
          <div className="ribbon-controls">
            <button
              type="button"
              className={`ribbon-btn ${store.inspectorTab === "tool" ? "active" : ""}`}
              onClick={() => store.setInspectorTab("tool")}
            >
              <Wrench size={15} />
              <span className="ribbon-tool-val">{toolSummary}</span>
            </button>
            <button
              type="button"
              className="ribbon-btn"
              title={t("datum.centerWeldTitle")}
              disabled={!store.activeProgram || store.busy}
              onClick={() => void store.centerWeldToOrigin()}
            >
              <Target size={15} />
              <span>{t("ribbon.btn.centerWeld")}</span>
            </button>
          </div>
          <div className="ribbon-label">{t("ribbon.tool")}</div>
        </div>
      </div>

      <input
        ref={openFileInputRef}
        type="file"
        accept=".tp,.TP,.ls,.LS,.ccm,.CCM"
        className="hidden-input"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) void store.openLocalProgramFile(file);
          e.target.value = "";
        }}
      />
      <input
        ref={workpieceFileRef}
        type="file"
        accept=".stl,.STL,.obj,.OBJ"
        className="hidden-input"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) void store.loadWorkpieceFile(file);
          e.target.value = "";
        }}
      />
    </header>
  );
};
