import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { InspectorPanel } from "./components/InspectorPanel";
import { PlaybackBar } from "./components/PlaybackBar";
import { ProgramTreePanel } from "./components/ProgramTreePanel";
import { SaveDialog, type SaveDialogMode } from "./components/SaveDialog";
import { StatusBar } from "./components/StatusBar";
import { TopToolbar } from "./components/TopToolbar";
import { ViewportHud } from "./components/ViewportHud";
import { useCamStore } from "./store/useCamStore";
import { CamViewport } from "./viewport/CamViewport";
import type { ShadowDataInput } from "./viewport/pathBuilder";

export const App: React.FC = () => {
  const store = useCamStore();
  const [dragOver, setDragOver] = useState(false);
  const [saveDialogMode, setSaveDialogMode] = useState<SaveDialogMode>(null);
  const openFileInputRef = useRef<HTMLInputElement | null>(null);

  const shadowData: ShadowDataInput | null = useMemo(() => {
    if (!store.shadowPoints) return null;
    return {
      trajectory: store.shadowPoints.trajectory,
      selectedIds: store.shadowPoints.selectedIds,
      positions: store.shadowPoints.positions,
      isRealShadow: store.shadowPoints.isRealShadow,
    };
  }, [store.shadowPoints]);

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

  const handleOpenSaveOverwrite = useCallback(() => {
    if (!store.sourceName || store.sourceMode !== "server" || !/\.tp$/i.test(store.sourceName)) return;
    setSaveDialogMode("overwrite");
  }, [store.sourceMode, store.sourceName]);

  const handleOpenSaveAs = useCallback(() => {
    const hasTpSource = Boolean(store.sourceBase64 || (store.sourceMode === "server" && /\.tp$/i.test(store.sourceName)));
    if (!hasTpSource) return;
    setSaveDialogMode("saveAs");
  }, [store.sourceBase64, store.sourceMode, store.sourceName]);

  const handleOpenSaveCcm = useCallback(() => {
    if (!store.activeProgram) return;
    setSaveDialogMode("saveCcm");
  }, [store.activeProgram]);

  const handleConfirmSave = useCallback(
    async (targetName: string, overwrite: boolean) => {
      await store.saveTp(targetName, overwrite);
      setSaveDialogMode(null);
    },
    [store]
  );

  const handleConfirmCcm = useCallback(
    async (targetName: string, overwrite: boolean, embedWorkpiece: boolean) => {
      await store.saveCcmProject(targetName, overwrite, embedWorkpiece);
      setSaveDialogMode(null);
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

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (saveDialogMode !== null) return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA") return;

      const lower = e.key.toLowerCase();
      if ((e.ctrlKey || e.metaKey) && lower === "o") {
        e.preventDefault();
        openFileInputRef.current?.click();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && lower === "c") {
        e.preventDefault();
        if (store.activeProgram && !store.busy) setSaveDialogMode("saveCcm");
        return;
      }
      if ((e.ctrlKey || e.metaKey) && lower === "s") {
        e.preventDefault();
        const hasTpSource = Boolean(
          store.sourceBase64 || (store.sourceMode === "server" && /\.tp$/i.test(store.sourceName))
        );
        if (!hasTpSource || store.busy) return;
        const canOverwrite = Boolean(store.sourceMode === "server" && /\.tp$/i.test(store.sourceName));
        if (e.shiftKey || !canOverwrite) {
          setSaveDialogMode("saveAs");
        } else {
          setSaveDialogMode("overwrite");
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
  }, [saveDialogMode, store]);

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragOver(false);
    const file = e.dataTransfer.files?.[0];
    if (!file) return;
    if (/\.(stl|obj)$/i.test(file.name)) {
      void store.loadWorkpieceFile(file);
    } else {
      void store.openLocalProgramFile(file);
    }
  };

  return (
    <div className="cam-shell">
      <TopToolbar
        store={store}
        onOpenSaveOverwrite={handleOpenSaveOverwrite}
        onOpenSaveAs={handleOpenSaveAs}
        onOpenSaveCcm={handleOpenSaveCcm}
        openFileInputRef={openFileInputRef}
      />

      <ProgramTreePanel store={store} />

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
          showTorch={store.showTorch}
          showLabels={store.showLabels}
          showGrid={store.showGrid}
          gizmoMode={store.gizmoMode}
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

      <InspectorPanel store={store} />

      <PlaybackBar store={store} />

      <StatusBar store={store} />

      <SaveDialog
        mode={saveDialogMode}
        sourceName={store.sourceName}
        activeCcmName={store.activeCcmName}
        envMode={store.envMode}
        toolOffset={store.toolOffset}
        virtualCount={store.virtualDatums.length}
        hasWorkpiece={Boolean(store.workpieceBuffer && store.workpieceConfig)}
        workpieceName={store.workpieceConfig?.filename ?? null}
        busy={store.busy}
        onClose={() => {
          if (!store.busy) setSaveDialogMode(null);
        }}
        onConfirm={handleConfirmSave}
        onConfirmCcm={handleConfirmCcm}
        onDownloadCcm={handleDownloadCcm}
      />
    </div>
  );
};

export default App;
