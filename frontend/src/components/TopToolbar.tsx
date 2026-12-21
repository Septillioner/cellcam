import React, { useEffect, useRef, useState } from "react";
import {
  Activity,
  Box,
  Check,
  Compass,
  Crosshair,
  Drill,
  Download,
  Eye,
  FileCode2,
  FileOutput,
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
  X,
} from "lucide-react";
import { hasNonZeroOffset } from "../core/kinematics";
import { useI18n } from "../i18n/I18nContext";
import { SUPPORTED_LANGUAGES } from "../i18n/translations";
import type { CamStore } from "../store/useCamStore";
import type { OpenDocumentTab } from "../types/fanuc";

interface TopToolbarProps {
  store: CamStore;
  onNewProject: () => void;
  onOpenProject: () => void;
  onLoadProgram: () => void;
  onCloseProject: () => void;
  onOpenWorkpiece: () => void;
  onOpenRecentFile: (id: string) => void;
  onOpenWorkspaceFile: (name: string) => void;
  onSwitchTab: (tab: OpenDocumentTab) => void;
  onCloseTab: (key: string) => void;
  onQuickSave: () => void;
  onOpenSaveAs: () => void;
  onOpenSaveCcm: () => void;
  onOpenSaveCcmAs: () => void;
  openFileInputRef: React.RefObject<HTMLInputElement | null>;
}

type MenuId = "file" | "edit" | "view" | "weld";

type MenuEntry =
  | { kind: "sep"; key: string }
  | {
      kind: "submenu";
      key: string;
      label: string;
      items: MenuEntry[];
    }
  | {
      kind: "item";
      key: string;
      label: string;
      sublabel?: string;
      shortcut?: string;
      disabled?: boolean;
      checked?: boolean;
      onSelect: () => void;
    };

export const TopToolbar: React.FC<TopToolbarProps> = ({
  store,
  onNewProject,
  onOpenProject,
  onLoadProgram,
  onCloseProject,
  onOpenWorkpiece,
  onOpenRecentFile,
  onOpenWorkspaceFile,
  onSwitchTab,
  onCloseTab,
  onQuickSave,
  onOpenSaveAs,
  onOpenSaveCcm,
  onOpenSaveCcmAs,
  openFileInputRef,
}) => {
  const { lang, setLang, t } = useI18n();
  const workpieceFileRef = useRef<HTMLInputElement | null>(null);
  const menuStripRef = useRef<HTMLDivElement | null>(null);
  const [openMenu, setOpenMenu] = useState<MenuId | null>(null);

  const isOrtho = store.projectionMode === "ortho";
  const hasProgramSource = Boolean(
    store.sourceFileId ||
      store.sourceBase64 ||
      store.gcodeProgram ||
      (store.sourceMode === "server" && (/\.tp$/i.test(store.sourceName) || Boolean(store.sourceName)))
  );
  const canOverwrite = Boolean(
    store.sourceFileId ||
      store.gcodeProgram ||
      (store.sourceMode === "server" && /\.tp$/i.test(store.sourceName))
  );
  const programAccept = store.cncEnabled
    ? ".nc,.NC,.gcode,.GCODE,.tap,.TAP,.cnc,.CNC,.ngc,.NGC"
    : ".tp,.TP,.ls,.LS";
  const hasLoadedProgram = Boolean(store.activeProgram || store.gcodeProgram);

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

  const recentItems: MenuEntry[] =
    store.recentFiles.length > 0
      ? [
          ...store.recentFiles.map((item) => ({
            kind: "item" as const,
            key: `recent-${item.id}`,
            label: item.name,
            sublabel: item.folder,
            disabled: !item.exists || store.busy,
            onSelect: () => onOpenRecentFile(item.id),
          })),
          { kind: "sep" as const, key: "sep-recent-clear" },
          {
            kind: "item" as const,
            key: "recent-clear",
            label: t("menu.file.clearRecent"),
            onSelect: () => void store.clearRecentFiles(),
          },
        ]
      : [
          {
            kind: "item" as const,
            key: "recent-empty",
            label: t("menu.file.recentEmpty"),
            disabled: true,
            onSelect: () => {},
          },
        ];

  const workspaceMenuItems: MenuEntry[] = store.workspaceFiles.map((f) => ({
    kind: "item" as const,
    key: `ws-${f.name}`,
    label: f.name,
    disabled: store.busy,
    onSelect: () => onOpenWorkspaceFile(f.name),
  }));

  const menus: Record<MenuId, { label: string; items: MenuEntry[] }> = {
    file: {
      label: t("menu.file"),
      items: [
        {
          kind: "item",
          key: "new",
          label: t("menu.file.new"),
          onSelect: onNewProject,
        },
        {
          kind: "item",
          key: "open-project",
          label: t("menu.file.openProject"),
          onSelect: onOpenProject,
        },
        {
          kind: "item",
          key: "load-program",
          label: store.cncEnabled ? t("menu.file.loadGcode") : t("menu.file.loadProgram"),
          shortcut: "Ctrl+O",
          onSelect: onLoadProgram,
        },
        {
          kind: "submenu",
          key: "recent",
          label: t("menu.file.recent"),
          items: recentItems,
        },
        ...(workspaceMenuItems.length > 0
          ? [
              {
                kind: "submenu" as const,
                key: "workspace",
                label: t("menu.file.workspaceFiles"),
                items: workspaceMenuItems,
              },
            ]
          : []),
        {
          kind: "item",
          key: "workpiece",
          label: t("menu.file.workpiece"),
          onSelect: () => {
            if (store.desktopMode) {
              onOpenWorkpiece();
            } else {
              workpieceFileRef.current?.click();
            }
          },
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
          label: t("menu.file.save"),
          shortcut: "Ctrl+S",
          disabled: !canOverwrite || store.busy,
          onSelect: onQuickSave,
        },
        {
          kind: "item",
          key: "save-as",
          label: t("menu.file.saveAs"),
          shortcut: "Ctrl+Shift+S",
          disabled: !hasLoadedProgram || store.busy,
          onSelect: onOpenSaveAs,
        },
        {
          kind: "item",
          key: "save-ccm",
          label: t("menu.file.saveCcm"),
          shortcut: "Ctrl+Shift+C",
          disabled: !store.hasProject || store.busy,
          onSelect: onOpenSaveCcm,
        },
        {
          kind: "item",
          key: "save-ccm-as",
          label: t("menu.file.saveCcmAs"),
          disabled: !store.hasProject || store.busy,
          onSelect: onOpenSaveCcmAs,
        },
        ...(store.cncEnabled
          ? [
              {
                kind: "item" as const,
                key: "export-gcode",
                label: t("menu.file.exportGcode"),
                disabled: !store.gcodeProgram || store.busy,
                onSelect: () => void store.saveGcode(store.sourceName || "program.nc", false),
              },
            ]
          : [
              {
                kind: "item" as const,
                key: "export-tp",
                label: t("menu.file.exportTp"),
                disabled: !store.activeProgram || store.busy,
                onSelect: () => void store.exportTp(),
              },
              {
                kind: "item" as const,
                key: "export-ls",
                label: t("menu.file.exportLs"),
                disabled: !store.activeProgram || store.busy,
                onSelect: () => void store.downloadLs(),
              },
            ]),
        { kind: "sep", key: "sep-file-2" },
        {
          kind: "item",
          key: "close-tab",
          label: t("menu.file.closeTab"),
          shortcut: "Ctrl+W",
          disabled: !store.activeTabKey || store.busy,
          onSelect: () => onCloseTab(store.activeTabKey),
        },
        {
          kind: "item",
          key: "close-project",
          label: t("menu.file.closeProject"),
          disabled: store.busy,
          onSelect: onCloseProject,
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
        ...(store.weldingEnabled
          ? [
              {
                kind: "item" as const,
                key: "weld",
                label: t("menu.view.weld"),
                onSelect: () => store.requestCameraFocus("weld"),
              },
            ]
          : []),
        {
          kind: "item",
          key: "iso",
          label: t("menu.view.iso"),
          onSelect: () => store.requestCameraFocus("preset", "iso"),
        },
        { kind: "sep", key: "sep-view-2" },
        ...(store.weldingEnabled
          ? [
              {
                kind: "item" as const,
                key: "torch",
                label: t("menu.view.torch"),
                checked: store.showTorch,
                onSelect: () => store.setShowTorch(!store.showTorch),
              },
            ]
          : []),
        ...(store.cncEnabled
          ? [
              {
                kind: "item" as const,
                key: "cutter",
                label: t("menu.view.cutter"),
                checked: store.showCutter,
                onSelect: () => store.setShowCutter(!store.showCutter),
              },
            ]
          : []),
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
        ...(store.weldingEnabled
          ? [
              {
                kind: "item" as const,
                key: "shadow",
                label: t("menu.view.shadow"),
                checked: store.showShadow,
                onSelect: () => store.setShowShadow(!store.showShadow),
              },
              {
                kind: "item" as const,
                key: "datum",
                label: t("menu.view.datum"),
                checked: store.showVirtualObjects,
                onSelect: () => store.setShowVirtualObjects(!store.showVirtualObjects),
              },
              { kind: "sep" as const, key: "sep-view-weld" },
              {
                kind: "item" as const,
                key: "push-angle",
                label: t("menu.view.pushAngle"),
                checked: store.showPushAngle,
                onSelect: () => store.setShowPushAngle(!store.showPushAngle),
              },
              {
                kind: "item" as const,
                key: "torch-angle",
                label: t("menu.view.torchAngle"),
                checked: store.showTorchAngle,
                onSelect: () => store.setShowTorchAngle(!store.showTorchAngle),
              },
              {
                kind: "item" as const,
                key: "angle-chart",
                label: t("menu.view.angleChart"),
                checked: store.showAngleChart,
                onSelect: () => store.setShowAngleChart(!store.showAngleChart),
              },
            ]
          : []),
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
    weld: {
      label: t("menu.weld"),
      items: [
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

  const renderMenuItems = (items: MenuEntry[]) =>
    items.map((entry) => {
      if (entry.kind === "sep") {
        return <div key={entry.key} className="menu-sep" />;
      }
      if (entry.kind === "submenu") {
        return (
          <div key={entry.key} className="menu-submenu-root">
            <div className="menu-item menu-submenu-trigger">
              <span className="menu-item-check" />
              <span className="menu-item-label">{entry.label}</span>
              <span className="menu-item-arrow">&#9656;</span>
            </div>
            <div className="menu-submenu-pop">{renderMenuItems(entry.items)}</div>
          </div>
        );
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
          <span className="menu-item-check">{entry.checked ? <Check size={11} /> : null}</span>
          <span className="menu-item-label">
            {entry.label}
            {entry.sublabel && <span className="menu-item-sub"> ({entry.sublabel})</span>}
          </span>
          {entry.shortcut && <span className="menu-item-shortcut">{entry.shortcut}</span>}
        </button>
      );
    });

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
            {(Object.keys(menus) as MenuId[]).filter((id) => id !== "weld" || store.weldingEnabled).map((id) => {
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

                  {isOpen && <div className="menu-dropdown">{renderMenuItems(def.items)}</div>}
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
              title={t("qat.loadProgram")}
              onClick={onLoadProgram}
            >
              <FolderOpen size={13} />
            </button>
            <button
              type="button"
              className="qat-btn"
              title={t("qat.save")}
              disabled={!hasProgramSource || store.busy}
              onClick={onQuickSave}
            >
              <Save size={13} />
            </button>
            <button
              type="button"
              className="qat-btn"
              title={t("qat.saveAs")}
              disabled={!hasLoadedProgram || store.busy}
              onClick={onOpenSaveAs}
            >
              <FilePlus2 size={13} />
            </button>
            <button
              type="button"
              className="qat-btn"
              title={t("qat.saveCcm")}
              disabled={!store.hasProject || store.busy}
              onClick={onOpenSaveCcm}
            >
              <Package size={13} />
            </button>
            {store.cncEnabled ? (
            <button
              type="button"
              className="qat-btn"
              title={t("qat.exportGcode")}
              disabled={!store.gcodeProgram || store.busy}
              onClick={() => void store.saveGcode(store.sourceName || "program.nc", false)}
            >
              <FileOutput size={13} />
            </button>
            ) : (
            <>
            <button
              type="button"
              className="qat-btn"
              title={t("qat.exportTp")}
              disabled={!store.activeProgram || store.busy}
              onClick={() => void store.exportTp()}
            >
              <FileOutput size={13} />
            </button>
            <button
              type="button"
              className="qat-btn"
              title={t("qat.exportLs")}
              disabled={!store.activeProgram || store.busy}
              onClick={() => void store.downloadLs()}
            >
              <Download size={13} />
            </button>
            </>
            )}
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

        </div>
      </div>

      <div className="cam-docbar">
        <div className="doc-tabs">
          {store.openTabs.map((tab) => {
            const isCcm = tab.format === "ccm";
            const isActive = tab.key === store.activeTabKey;
            return (
              <div
                key={tab.key}
                className={`doc-tab ${isCcm ? "is-ccm" : ""} ${isActive ? "active" : ""}`}
                title={tab.folder ? `${tab.folder}/${tab.name}` : tab.name}
                onClick={() => {
                  if (!isActive) onSwitchTab(tab);
                }}
              >
                {isCcm ? <Package size={12} /> : <FileCode2 size={12} />}
                <span className="doc-tab-name">{tab.name}</span>
                {isActive && store.dirtyCount > 0 && <span className="doc-dirty-dot" />}
                <button
                  type="button"
                  className="doc-tab-close"
                  title={t("tab.close")}
                  onClick={(e) => {
                    e.stopPropagation();
                    onCloseTab(tab.key);
                  }}
                >
                  <X size={11} />
                </button>
              </div>
            );
          })}
        </div>

        <div className="docbar-actions">
          <button
            type="button"
            className="qat-btn"
            title={t("qat.saveCcm")}
            disabled={!store.hasProject || store.busy}
            onClick={onOpenSaveCcm}
          >
            <Package size={12} />
          </button>
          <button
            type="button"
            className="qat-btn"
            title={t("qat.loadProgram")}
            onClick={onLoadProgram}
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
            {!store.cncEnabled && (
            <button
              type="button"
              className={`ribbon-btn ${store.gizmoMode === "rotate" ? "active" : ""}`}
              title={t("ribbon.btn.rotateTitle")}
              onClick={() => store.setGizmoMode("rotate")}
            >
              <RotateCw size={15} />
              <span>{t("ribbon.btn.rotate")}</span>
            </button>
            )}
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
            {store.weldingEnabled && (
            <button
              type="button"
              className={`ribbon-btn ${store.showTorch ? "active" : ""}`}
              onClick={() => store.setShowTorch(!store.showTorch)}
            >
              <Flame size={15} />
              <span>{t("ribbon.btn.torch")}</span>
            </button>
            )}
            {store.cncEnabled && (
            <button
              type="button"
              className={`ribbon-btn ${store.showCutter ? "active" : ""}`}
              onClick={() => store.setShowCutter(!store.showCutter)}
            >
              <Drill size={15} />
              <span>{t("ribbon.btn.cutter")}</span>
            </button>
            )}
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
            {store.weldingEnabled && (
            <button
              type="button"
              className={`ribbon-btn ${store.showShadow ? "active" : ""}`}
              title={t("ribbon.btn.shadowTitle")}
              onClick={() => store.setShowShadow(!store.showShadow)}
            >
              <Eye size={15} />
              <span>{t("ribbon.btn.shadow")}</span>
            </button>
            )}
            {store.weldingEnabled && (
            <button
              type="button"
              className={`ribbon-btn ${store.showVirtualObjects ? "active" : ""}`}
              onClick={() => store.setShowVirtualObjects(!store.showVirtualObjects)}
            >
              <Compass size={15} />
              <span>{t("ribbon.btn.datum")}</span>
            </button>
            )}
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
            {store.weldingEnabled && (
            <button
              type="button"
              className="ribbon-btn"
              title={t("ribbon.btn.weldTitle")}
              onClick={() => store.requestCameraFocus("weld")}
            >
              <Crosshair size={15} />
              <span>{t("ribbon.btn.weld")}</span>
            </button>
            )}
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

        {store.weldingEnabled && (
          <>
        <div className="ribbon-sep" />

        <div className="ribbon-group">
          <div className="ribbon-controls">
            <button
              type="button"
              className={`ribbon-btn ${store.showPushAngle ? "active" : ""}`}
              title={t("ribbon.btn.pushAngleTitle")}
              onClick={() => store.setShowPushAngle(!store.showPushAngle)}
            >
              <span className="angle-swatch push" />
              <span>{t("ribbon.btn.pushAngle")}</span>
            </button>
            <button
              type="button"
              className={`ribbon-btn ${store.showTorchAngle ? "active" : ""}`}
              title={t("ribbon.btn.torchAngleTitle")}
              onClick={() => store.setShowTorchAngle(!store.showTorchAngle)}
            >
              <span className="angle-swatch torch" />
              <span>{t("ribbon.btn.torchAngle")}</span>
            </button>
            <button
              type="button"
              className={`ribbon-btn ${store.showAngleChart ? "active" : ""}`}
              title={t("ribbon.btn.angleChartTitle")}
              onClick={() => store.setShowAngleChart(!store.showAngleChart)}
            >
              <Activity size={15} />
              <span>{t("ribbon.btn.angleChart")}</span>
            </button>
          </div>
          <div className="ribbon-label">{t("ribbon.weldView")}</div>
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
          </>
        )}
      </div>

      <input
        ref={openFileInputRef}
        type="file"
        accept={programAccept}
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
