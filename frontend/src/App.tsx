import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AngleTimelineChart } from "../../plugins/welding/ui/AngleTimelineChart";
import { InspectorPanel } from "./components/InspectorPanel";
import { PlaybackBar } from "./components/PlaybackBar";
import { ProjectStartScreen } from "./components/ProjectStartScreen";
import { ProgramTreePanel as CncProgramTreePanel } from "../../plugins/cnc/ui/ProgramTreePanel";
import { ProgramTreePanel } from "../../plugins/fanuc/ui/ProgramTreePanel";
import { SaveDialog, type SaveDialogMode } from "./components/SaveDialog";
import { StatusBar } from "./components/StatusBar";
import { TopToolbar } from "./components/TopToolbar";
import { UnsavedDialog } from "./components/UnsavedDialog";
import { ViewportHud } from "./components/ViewportHud";
import { useI18n } from "./i18n/I18nContext";
import { useCamStore } from "./store/useCamStore";
import type { OpenDocumentTab } from "./types/fanuc";
import { CamViewport } from "./viewport/CamViewport";
import type { ShadowDataInput } from "./viewport/pathBuilder";

const LEFT_WIDTH_KEY = "cellcam.layout.leftWidth";
const RIGHT_WIDTH_KEY = "cellcam.layout.rightWidth";
const DEFAULT_LEFT_WIDTH = 300;
const DEFAULT_RIGHT_WIDTH = 310;
const MIN_PANEL_WIDTH = 220;
const MAX_PANEL_WIDTH = 520;

function loadPanelWidth(storageKey: string, fallback: number): number {
  try {
    const raw = window.localStorage.getItem(storageKey);
    const parsed = raw ? Number(raw) : NaN;
    if (Number.isFinite(parsed)) {
      return Math.max(MIN_PANEL_WIDTH, Math.min(MAX_PANEL_WIDTH, parsed));
    }
  } catch {
    // Ignore storage errors in restricted environments.
  }
  return fallback;
}

export const App: React.FC = () => {
  const { t } = useI18n();
  const store = useCamStore();
  const [dragOver, setDragOver] = useState(false);
  const [saveDialogMode, setSaveDialogMode] = useState<SaveDialogMode>(null);
  const [pendingAction, setPendingAction] = useState<(() => Promise<void> | void) | null>(null);
  const [leftWidth, setLeftWidth] = useState<number>(() => loadPanelWidth(LEFT_WIDTH_KEY, DEFAULT_LEFT_WIDTH));
  const [rightWidth, setRightWidth] = useState<number>(() => loadPanelWidth(RIGHT_WIDTH_KEY, DEFAULT_RIGHT_WIDTH));
  const [resizingSide, setResizingSide] = useState<"left" | "right" | null>(null);
  const openFileInputRef = useRef<HTMLInputElement | null>(null);
  const openProjectInputRef = useRef<HTMLInputElement | null>(null);

  const shadowData: ShadowDataInput | null = useMemo(() => {
    if (!store.shadowPoints) return null;
    return {
      trajectory: store.shadowPoints.trajectory,
      selectedIds: store.shadowPoints.selectedIds,
      positions: store.shadowPoints.positions,
      isRealShadow: store.shadowPoints.isRealShadow,
    };
  }, [store.shadowPoints]);

  useEffect(() => {
    const docLabel = store.activeCcmName || store.sourceName || t("tab.untitled");
    const dirtyPrefix = store.dirtyCount > 0 ? "* " : "";
    document.title = store.hasProject ? `${dirtyPrefix}${docLabel} - CellCAM` : "CellCAM";
  }, [store.activeCcmName, store.dirtyCount, store.hasProject, store.sourceName, t]);

  useEffect(() => {
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (store.dirtyCount > 0) {
        e.preventDefault();
        e.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [store.dirtyCount]);

  useEffect(() => {
    if (!resizingSide) return;
    const onPointerMove = (e: PointerEvent) => {
      if (resizingSide === "left") {
        const next = Math.max(MIN_PANEL_WIDTH, Math.min(MAX_PANEL_WIDTH, e.clientX));
        setLeftWidth(next);
        try {
          window.localStorage.setItem(LEFT_WIDTH_KEY, String(Math.round(next)));
        } catch {
          // Ignore storage errors.
        }
      } else {
        const next = Math.max(MIN_PANEL_WIDTH, Math.min(MAX_PANEL_WIDTH, window.innerWidth - e.clientX));
        setRightWidth(next);
        try {
          window.localStorage.setItem(RIGHT_WIDTH_KEY, String(Math.round(next)));
        } catch {
          // Ignore storage errors.
        }
      }
    };
    const onPointerUp = () => setResizingSide(null);
    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);
    return () => {
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
    };
  }, [resizingSide]);

  const guardDirtyAction = useCallback(
    (action: () => Promise<void> | void) => {
      if (store.dirtyCount > 0) {
        setPendingAction(() => action);
        return;
      }
      void action();
    },
    [store.dirtyCount]
  );

  const handleTimeAdvance = useCallback(
    (nextTime: number, stopPlaying: boolean, lineNumber: number | null) => {
      store.setCurrentTime(nextTime);
      if (lineNumber !== null) store.syncActiveLine(lineNumber);
      if (stopPlaying) store.setPlaying(false);
    },
    [store]
  );

  const handleSelectWaypoint = useCallback(
    (posId: number) => {
      store.setSelectedPosId(posId);
      const line = store.activeProgram?.lines.find(
        (l) => l.kind === "motion" && l.posType === "P" && l.posIndex === posId
      );
      if (line) store.jumpToLine(line.lineNumber);
    },
    [store]
  );

  const handleOpenProject = useCallback(() => {
    guardDirtyAction(() => {
      if (store.desktopMode) {
        return store.openWithDesktopDialog("project");
      }
      openProjectInputRef.current?.click();
      return undefined;
    });
  }, [guardDirtyAction, store]);

  const handleLoadProgram = useCallback(() => {
    guardDirtyAction(() => {
      if (store.desktopMode) {
        return store.openWithDesktopDialog("program");
      }
      openFileInputRef.current?.click();
      return undefined;
    });
  }, [guardDirtyAction, store]);

  const handleNewProject = useCallback(() => {
    guardDirtyAction(() => store.closeProject());
  }, [guardDirtyAction, store]);

  const handleCloseProject = useCallback(() => {
    guardDirtyAction(() => store.closeProject());
  }, [guardDirtyAction, store]);

  const handleOpenWorkpiece = useCallback(() => {
    if (store.desktopMode) {
      void store.loadWorkpieceViaDialog();
    }
  }, [store]);

  const handleOpenRecentFile = useCallback(
    (id: string) => {
      guardDirtyAction(() => store.openRecentFile(id));
    },
    [guardDirtyAction, store]
  );

  const handleOpenWorkspaceFile = useCallback(
    (name: string) => {
      guardDirtyAction(() => store.openWorkspaceFile(name));
    },
    [guardDirtyAction, store]
  );

  const handleSwitchTab = useCallback(
    (tab: OpenDocumentTab) => {
      guardDirtyAction(() => store.switchToTab(tab));
    },
    [guardDirtyAction, store]
  );

  const handleCloseTab = useCallback(
    (key: string) => {
      if (key === store.activeTabKey && store.dirtyCount > 0) {
        setPendingAction(() => () => store.closeTab(key));
        return;
      }
      void store.closeTab(key);
    },
    [store]
  );

  const saveActiveInPlace = useCallback(async (): Promise<boolean> => {
    const canSaveTpDirect = Boolean(
      store.sourceFileId || (store.sourceMode === "server" && /\.tp$/i.test(store.sourceName))
    );
    const canSaveGcodeDirect = Boolean(store.cncEnabled && (store.sourceFileId || store.sourceName));
    if (store.cncEnabled) {
      if (canSaveGcodeDirect && store.sourceFileId) {
        return store.saveGcode(store.sourceName || "program.nc", true);
      }
      if (store.gcodeProgram || store.gcodeText) {
        return store.saveGcode(store.sourceName || "program.nc", false);
      }
      if (store.activeCcmFileId) {
        return store.saveCcmProject(store.activeCcmName || "project.ccm", true, Boolean(store.workpieceBuffer), false);
      }
      return store.saveCcmProject(store.sourceName || "project.ccm", false, Boolean(store.workpieceBuffer), true);
    }
    if (store.desktopMode) {
      if (canSaveTpDirect) {
        return store.saveTp(store.sourceName, true);
      }
      if (store.sourceBase64) {
        return store.saveTpViaDialog();
      }
      if (store.activeCcmFileId) {
        return store.saveCcmProject(store.activeCcmName || "project.ccm", true, Boolean(store.workpieceBuffer), false);
      }
      return store.saveCcmProject(store.sourceName || "project.ccm", false, Boolean(store.workpieceBuffer), true);
    }

    if (canSaveTpDirect) {
      setSaveDialogMode("overwrite");
      return false;
    }
    if (store.sourceBase64) {
      setSaveDialogMode("saveAs");
      return false;
    }
    if (store.activeProgram) {
      setSaveDialogMode("saveCcm");
      return false;
    }
    return false;
  }, [store]);

  const handleQuickSave = useCallback(() => {
    if (store.busy) return;
    void saveActiveInPlace();
  }, [saveActiveInPlace, store.busy]);

  const handleOpenSaveAs = useCallback(() => {
    if ((!store.activeProgram && !store.gcodeProgram) || store.busy) return;
    if (store.cncEnabled) {
      void store.saveGcode(store.sourceName || "program.nc", false);
      return;
    }
    if (store.desktopMode) {
      void store.saveTpViaDialog();
      return;
    }
    setSaveDialogMode("saveAs");
  }, [store]);

  const handleOpenSaveCcm = useCallback(() => {
    if ((!store.activeProgram && !store.hasProject) || store.busy) return;
    if (store.desktopMode && store.activeCcmFileId && !store.workpieceBuffer) {
      void store.saveCcmProject(store.activeCcmName || "project.ccm", true, false, false);
      return;
    }
    setSaveDialogMode("saveCcm");
  }, [store]);

  const handleOpenSaveCcmAs = useCallback(() => {
    if ((!store.activeProgram && !store.hasProject) || store.busy) return;
    if (store.desktopMode && !store.workpieceBuffer) {
      const stem = (store.activeCcmName || store.sourceName || "project").replace(/\.[^.]+$/, "");
      void store.saveCcmProject(`${stem}.ccm`, false, false, true);
      return;
    }
    setSaveDialogMode("saveCcm");
  }, [store]);

  const handleConfirmSave = useCallback(
    async (targetName: string, overwrite: boolean) => {
      const ok = store.cncEnabled
        ? await store.saveGcode(targetName, overwrite)
        : await store.saveTp(targetName, overwrite);
      if (ok) setSaveDialogMode(null);
    },
    [store]
  );

  const handleBrowseSaveTp = useCallback(async () => {
    const ok = await store.saveTpViaDialog();
    if (ok) setSaveDialogMode(null);
  }, [store]);

  const handleDownloadTp = useCallback(
    async (targetName: string) => {
      const ok = await store.downloadTp(targetName);
      if (ok) setSaveDialogMode(null);
    },
    [store]
  );

  const handleConfirmCcm = useCallback(
    async (targetName: string, overwrite: boolean, embedWorkpiece: boolean, useDialog = false) => {
      const ok = await store.saveCcmProject(targetName, overwrite, embedWorkpiece, useDialog);
      if (ok) setSaveDialogMode(null);
    },
    [store]
  );

  const handleDownloadCcm = useCallback(
    (targetName: string, embedWorkpiece: boolean) => {
      store.downloadCcmProject(targetName, embedWorkpiece);
      setSaveDialogMode(null);
    },
    [store]
  );

  const handleUnsavedSave = useCallback(async () => {
    const action = pendingAction;
    const saved = await saveActiveInPlace();
    if (saved) {
      setPendingAction(null);
      if (action) void action();
    } else {
      setPendingAction(null);
    }
  }, [pendingAction, saveActiveInPlace]);

  const handleUnsavedDiscard = useCallback(() => {
    const action = pendingAction;
    setPendingAction(null);
    if (action) void action();
  }, [pendingAction]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (saveDialogMode !== null || pendingAction !== null) return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA") return;

      const lower = e.key.toLowerCase();
      if ((e.ctrlKey || e.metaKey) && lower === "o") {
        e.preventDefault();
        if (store.hasProject) handleLoadProgram();
        else handleOpenProject();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && lower === "w") {
        e.preventDefault();
        if (store.activeTabKey && !store.busy) handleCloseTab(store.activeTabKey);
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && lower === "c") {
        e.preventDefault();
        handleOpenSaveCcm();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && lower === "s") {
        e.preventDefault();
        if (e.shiftKey) {
          handleOpenSaveAs();
        } else {
          handleQuickSave();
        }
        return;
      }
      if ((e.ctrlKey || e.metaKey) && lower === "z") {
        e.preventDefault();
        if (e.shiftKey) store.redo();
        else store.undo();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && lower === "y") {
        e.preventDefault();
        store.redo();
        return;
      }

      if (e.code === "ArrowUp" || e.code === "ArrowLeft") {
        e.preventDefault();
        store.stepLine(-1);
      } else if (e.code === "ArrowDown" || e.code === "ArrowRight") {
        e.preventDefault();
        store.stepLine(1);
      } else if (e.code === "Space") {
        e.preventDefault();
        store.togglePlayback();
      } else if (lower === "g") {
        store.setGizmoMode("translate");
      } else if (lower === "r") {
        store.setGizmoMode("rotate");
      } else if (lower === "o") {
        store.setProjectionMode(store.projectionMode === "ortho" ? "persp" : "ortho");
      } else if (lower === "f") {
        store.requestCameraFocus("all");
      } else if (e.key === "Escape") {
        store.setGizmoMode("off");
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    handleCloseTab,
    handleLoadProgram,
    handleOpenProject,
    handleOpenSaveAs,
    handleOpenSaveCcm,
    handleQuickSave,
    pendingAction,
    saveDialogMode,
    store,
  ]);

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragOver(false);
    const file = e.dataTransfer.files?.[0];
    if (!file) return;
    if (/\.(stl|obj)$/i.test(file.name)) {
      void store.loadWorkpieceFile(file);
      return;
    }
    if (/\.ccm$/i.test(file.name)) {
      guardDirtyAction(() => store.openLocalProgramFile(file));
      return;
    }
    guardDirtyAction(() => store.openLocalProgramFile(file));
  };

  const shellStyle = {
    "--left-panel-width": `${leftWidth}px`,
    "--right-panel-width": `${rightWidth}px`,
  } as React.CSSProperties;

  if (!store.sessionReady) {
    return <div className="project-start" />;
  }

  if (!store.hasProject) {
    return <ProjectStartScreen store={store} />;
  }

  return (
    <div className={`cam-shell ${resizingSide ? "is-resizing" : ""}`} style={shellStyle}>
      <TopToolbar
        store={store}
        onNewProject={handleNewProject}
        onOpenProject={handleOpenProject}
        onLoadProgram={handleLoadProgram}
        onCloseProject={handleCloseProject}
        onOpenWorkpiece={handleOpenWorkpiece}
        onOpenRecentFile={handleOpenRecentFile}
        onOpenWorkspaceFile={handleOpenWorkspaceFile}
        onSwitchTab={handleSwitchTab}
        onCloseTab={handleCloseTab}
        onQuickSave={handleQuickSave}
        onOpenSaveAs={handleOpenSaveAs}
        onOpenSaveCcm={handleOpenSaveCcm}
        onOpenSaveCcmAs={handleOpenSaveCcmAs}
        openFileInputRef={openFileInputRef}
      />

      {store.cncEnabled ? (
        <CncProgramTreePanel store={store} />
      ) : store.fanucEnabled ? (
        <ProgramTreePanel store={store} />
      ) : (
        <aside className="cam-panel-left" />
      )}

      <div
        className={`panel-resizer ${resizingSide === "left" ? "active" : ""}`}
        onPointerDown={(e) => {
          e.preventDefault();
          setResizingSide("left");
        }}
      />

      <main
        className={`cam-viewport ${dragOver ? "drag-over" : ""}`}
        onDragOver={(e) => {
          e.preventDefault();
          setDragOver(true);
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={handleDrop}
      >
        <CamViewport
          program={store.activeProgram}
          trajectory={store.trajectory}
          shadowData={shadowData}
          evaluatedDatums={store.evaluatedDatums}
          selectedDatumId={store.selectedDatumId}
          showVirtualObjects={store.showVirtualObjects}
          currentTime={store.currentTime}
          seekSeq={store.seekSeq}
          playing={store.playing}
          loopPlayback={store.loopPlayback}
          playbackRate={store.playbackRate}
          projectionMode={store.projectionMode}
          showTorch={store.weldingEnabled && store.showTorch}
          showCutter={store.cncEnabled && store.showCutter}
          millLabels={store.cncEnabled}
          showLabels={store.showLabels}
          showGrid={store.showGrid}
          showPushAngle={store.weldingEnabled && store.showPushAngle}
          showTorchAngle={store.weldingEnabled && store.showTorchAngle}
          gizmoMode={store.cncEnabled && store.gizmoMode === "rotate" ? "translate" : store.gizmoMode}
          selectedPosId={store.selectedPosId}
          activeLineNumber={store.activeLineNumber}
          cameraFocusRequest={store.cameraFocusRequest}
          workpieceBuffer={store.workpieceBuffer}
          workpieceConfig={store.workpieceConfig}
          onTimeAdvance={handleTimeAdvance}
          onSelectPos={handleSelectWaypoint}
          onGizmoDragStart={store.beginGizmoDrag}
          onGizmoDragChange={(posId, patch) => store.updatePosition(posId, patch, false)}
          onGizmoDragEnd={store.endGizmoDrag}
          onSelectCameraPreset={(preset) => store.requestCameraFocus("preset", preset)}
          onStepCameraView={store.stepCameraView}
          onFitAll={() => store.requestCameraFocus("all")}
          onToggleProjection={() => store.setProjectionMode(store.projectionMode === "ortho" ? "persp" : "ortho")}
        />
        <ViewportHud store={store} />
      </main>

      <div
        className={`panel-resizer ${resizingSide === "right" ? "active" : ""}`}
        onPointerDown={(e) => {
          e.preventDefault();
          setResizingSide("right");
        }}
      />

      <InspectorPanel store={store} />

      {store.weldingEnabled && store.showAngleChart ? <AngleTimelineChart store={store} /> : null}

      <PlaybackBar store={store} />

      <StatusBar store={store} />

      <SaveDialog
        mode={saveDialogMode}
        desktopMode={store.desktopMode}
        sourceName={store.sourceName}
        activeCcmName={store.activeCcmName}
        activeCcmFileId={store.activeCcmFileId}
        virtualCount={store.virtualDatums.length}
        hasWorkpiece={Boolean(store.workpieceBuffer && store.workpieceConfig)}
        workpieceName={store.workpieceConfig?.filename ?? null}
        busy={store.busy}
        onClose={() => {
          if (!store.busy) setSaveDialogMode(null);
        }}
        onConfirm={handleConfirmSave}
        onBrowseSaveTp={() => void handleBrowseSaveTp()}
        onDownloadTp={(name) => void handleDownloadTp(name)}
        onConfirmCcm={handleConfirmCcm}
        onDownloadCcm={handleDownloadCcm}
      />

      <UnsavedDialog
        open={pendingAction !== null}
        docName={store.activeCcmName || store.sourceName || t("tab.untitled")}
        busy={store.busy}
        onSave={() => void handleUnsavedSave()}
        onDiscard={handleUnsavedDiscard}
        onCancel={() => setPendingAction(null)}
      />

      <input
        ref={openProjectInputRef}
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

export default App;
