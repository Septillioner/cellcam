import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { DEFAULT_TOOL_OFFSET, DEFAULT_WORKPIECE_TRANSFORM } from "../config/constants";
import { analyzeProgram } from "../core/analyzer";
import { hasNonZeroOffset, transformPoseWithOffset } from "../core/kinematics";
import { exportProgramToLs } from "../core/lsExporter";
import { trajectoryFromInspect } from "../core/inspectTrajectory";
import { buildTrajectory, evaluateAtTime, getWeldPointIdSet } from "../core/trajectory";
import { executeCommand, inspectSession, type MachineDefinition, type SessionInspect } from "../engine/client";
import { fileExtension, isGcodeProgramName, isTextProgramName, viewFromInspect } from "../host/inspectView";
import type { GcodeProgram } from "../../../plugins/cnc/ui";
import { useI18n } from "../i18n/I18nContext";
import {
  clearRecentFilesOnServer,
  deleteToolProfileOnServer,
  exportLsWithDialog,
  exportTpOnServer,
  getCapabilities,
  listRecentFiles,
  listToolProfiles,
  listWorkspaceFiles,
  loadFileByHandle,
  loadWorkspaceFile,
  openProgramWithDialog,
  openRecentFileOnServer,
  openWorkpieceWithDialog,
  saveCcmOnServer,
  saveCcmWithDialog,
  saveToolProfileOnServer,
  saveTpOnServer,
  saveTpWithDialog,
  type LoadedProgramResponse,
} from "../services/apiClient";
import type {
  CameraPresetKey,
  CameraStepDir,
  CcmProjectFile,
  GizmoMode,
  InspectorTab,
  OpenDocumentTab,
  ProjectionMode,
  RecentFileItem,
  ToolOffset,
  ToolProfile,
  ToolScope,
  TpCartesianPosition,
  TpLine,
  TpProgram,
  Vec3,
  VirtualCenterMode,
  VirtualWeldDatum,
  WorkpieceConfig,
  WorkspaceFileItem,
} from "../types/fanuc";
import type { TorchOrientationParams } from "../core/weldGeometry";

const EMPTY_PROGRAM: TpProgram = {
  header: {
    name: "",
    owner: "",
    comment: "",
    progSize: 0,
    created: "",
    modified: "",
    lineCount: 0,
    memorySize: 0,
    groupMask: 1,
  },
  lines: [],
  positions: {},
  warnings: [],
};

function cloneProgram(prog: TpProgram): TpProgram {
  return JSON.parse(JSON.stringify(prog)) as TpProgram;
}

function bytesToBase64(bytes: Uint8Array): string {
  const chunks: string[] = [];
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    chunks.push(String.fromCharCode(...bytes.subarray(i, i + step)));
  }
  return btoa(chunks.join(""));
}

function base64ToArrayBuffer(b64: string): ArrayBuffer {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes.buffer;
}

function resolveScopePointIds(
  prog: TpProgram | null,
  scope: ToolScope,
  customIds: Record<number, boolean>
): Set<number> {
  const selected = new Set<number>();
  if (!prog) return selected;
  const weldSet = getWeldPointIdSet(prog);
  for (const key of Object.keys(prog.positions)) {
    const pos = prog.positions[key];
    if (!pos || pos.kind !== "cartesian") continue;
    if (scope === "all") selected.add(pos.id);
    else if (scope === "weld" && weldSet.has(pos.id)) selected.add(pos.id);
    else if (scope === "custom" && customIds[pos.id]) selected.add(pos.id);
  }
  return selected;
}

export type NewLineKind = "motion" | "remark" | "call" | "wait" | "blank";

export function useCamStore() {
  const { lang, t } = useI18n();
  const [desktopMode, setDesktopMode] = useState<boolean>(false);
  const [workspaceFiles, setWorkspaceFiles] = useState<WorkspaceFileItem[]>([]);
  const [recentFiles, setRecentFiles] = useState<RecentFileItem[]>([]);
  const [openTabs, setOpenTabs] = useState<OpenDocumentTab[]>([]);
  const [activeTabKey, setActiveTabKey] = useState<string>("");
  const [machines, setMachines] = useState<MachineDefinition[]>([]);
  const [enabledPlugins, setEnabledPlugins] = useState<Record<string, boolean>>({});
  const [machineId, setMachineId] = useState<string | null>(null);
  const [hasProject, setHasProject] = useState<boolean>(false);
  const [sessionReady, setSessionReady] = useState<boolean>(false);
  const [openFormats, setOpenFormats] = useState<string[]>(["ccm"]);
  const [fanucEnabled, setFanucEnabled] = useState<boolean>(true);
  const [cncEnabled, setCncEnabled] = useState<boolean>(false);
  const [weldingEnabled, setWeldingEnabled] = useState<boolean>(true);
  const [gcodeProgram, setGcodeProgram] = useState<GcodeProgram | null>(null);
  const [gcodeText, setGcodeText] = useState<string | null>(null);
  const [inspectTrajectory, setInspectTrajectory] = useState<unknown>(null);

  const [sourceMode, setSourceMode] = useState<"server" | "local">("server");
  const [sourceName, setSourceName] = useState<string>("");
  const [sourceFileId, setSourceFileId] = useState<string | null>(null);
  const [sourceBase64, setSourceBase64] = useState<string | null>(null);
  const [activeFolder, setActiveFolder] = useState<string>("");

  const [realProgram, setRealProgram] = useState<TpProgram | null>(null);

  const [toolProfiles, setToolProfiles] = useState<ToolProfile[]>([]);
  const [selectedProfileId, setSelectedProfileId] = useState<string>("");
  const [toolOffset, setToolOffsetState] = useState<ToolOffset>(DEFAULT_TOOL_OFFSET);
  const [toolScope, setToolScopeState] = useState<ToolScope>("weld");
  const [customToolPointIds, setCustomToolPointIds] = useState<Record<number, boolean>>({});

  const [activeLineNumber, setActiveLineNumber] = useState<number>(1);
  const [selectedPosId, setSelectedPosId] = useState<number | null>(null);
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>("edit");
  const [gizmoMode, setGizmoMode] = useState<GizmoMode>("off");
  const [projectionMode, setProjectionMode] = useState<ProjectionMode>("ortho");
  const [showTorch, setShowTorch] = useState<boolean>(true);
  const [showCutter, setShowCutter] = useState<boolean>(true);
  const [showShadow, setShowShadow] = useState<boolean>(true);
  const [showLabels, setShowLabels] = useState<boolean>(true);
  const [showGrid, setShowGrid] = useState<boolean>(true);
  const [showVirtualObjects, setShowVirtualObjects] = useState<boolean>(true);
  const [showPushAngle, setShowPushAngle] = useState<boolean>(true);
  const [showTorchAngle, setShowTorchAngle] = useState<boolean>(true);
  const [showAngleChart, setShowAngleChart] = useState<boolean>(true);

  const [activeCcmName, setActiveCcmName] = useState<string | null>(null);
  const [activeCcmFileId, setActiveCcmFileId] = useState<string | null>(null);
  const [virtualDatums, setVirtualDatums] = useState<VirtualWeldDatum[]>([]);
  const [evaluatedDatums, setEvaluatedDatums] = useState<ReturnType<typeof viewFromInspect>["evaluatedDatums"]>([]);
  const [selectedDatumId, setSelectedDatumId] = useState<string | null>(null);

  const [playing, setPlaying] = useState<boolean>(false);
  const [loopPlayback, setLoopPlayback] = useState<boolean>(false);
  const [currentTime, setCurrentTime] = useState<number>(0);
  const [playbackRate, setPlaybackRate] = useState<number>(1);
  const [seekSeq, setSeekSeq] = useState<number>(0);
  const [canUndo, setCanUndo] = useState(false);
  const [canRedo, setCanRedo] = useState(false);
  const [dirtyCount, setDirtyCount] = useState(0);

  const [cameraFocusRequest, setCameraFocusRequest] = useState<{
    mode: "all" | "weld" | "preset" | "step" | "plane";
    preset?: CameraPresetKey;
    stepDir?: CameraStepDir;
    planeCenter?: Vec3;
    planeNormal?: Vec3;
    planeSpan?: number;
    seq: number;
  }>({ mode: "all", seq: 0 });

  const [workpieceConfig, setWorkpieceConfig] = useState<WorkpieceConfig | null>(null);
  const [workpieceBuffer, setWorkpieceBuffer] = useState<ArrayBuffer | null>(null);
  const [statusMessage, setStatusMessage] = useState<{ text: string; isError: boolean }>({ text: "", isError: false });
  const [busy, setBusy] = useState<boolean>(false);

  const activeProgram = realProgram;

  const trajectory = useMemo(() => {
    if (cncEnabled) {
      return trajectoryFromInspect(inspectTrajectory, activeProgram) ?? buildTrajectory(activeProgram ?? EMPTY_PROGRAM);
    }
    return buildTrajectory(activeProgram ?? EMPTY_PROGRAM);
  }, [activeProgram, cncEnabled, inspectTrajectory]);

  const analysis = useMemo(() => analyzeProgram(activeProgram, trajectory, lang), [activeProgram, trajectory, lang]);

  const shadowPoints = useMemo(() => {
    if (!showShadow || !activeProgram || !hasNonZeroOffset(toolOffset)) return null;
    const selected = resolveScopePointIds(activeProgram, toolScope, customToolPointIds);
    const mapped: Record<string, TpCartesianPosition> = {};
    for (const key of Object.keys(activeProgram.positions)) {
      const pos = activeProgram.positions[key];
      if (!pos || pos.kind !== "cartesian") continue;
      if (selected.has(pos.id)) {
        mapped[key] = { ...pos, ...transformPoseWithOffset(pos, toolOffset, toolOffset.frame, -1) };
      } else {
        mapped[key] = pos;
      }
    }
    const shadowProg: TpProgram = {
      header: activeProgram.header,
      lines: activeProgram.lines,
      positions: mapped,
      warnings: [],
    };
    return {
      trajectory: buildTrajectory(shadowProg),
      selectedIds: selected,
      positions: mapped,
      isRealShadow: false,
    };
  }, [showShadow, activeProgram, toolOffset, toolScope, customToolPointIds]);

  const applyInspect = useCallback((inspect: SessionInspect, keepSelection = true) => {
    const view = viewFromInspect(inspect);
    setMachines(view.machines);
    setEnabledPlugins(view.enabledPlugins);
    setFanucEnabled(view.fanucEnabled);
    setCncEnabled(view.cncEnabled);
    setWeldingEnabled(view.weldingEnabled);
    setGcodeProgram(view.gcodeProgram);
    setGcodeText(view.gcodeText);
    setInspectTrajectory(view.trajectory);
    setMachineId(view.machineId);
    setHasProject(view.hasProject);
    setOpenFormats(view.openFormats);
    setRealProgram(view.realProgram);
    setSourceName(view.sourceName);
    setSourceBase64(view.sourceBase64);
    setSourceFileId(view.fileId);
    setToolOffsetState(view.toolOffset);
    setToolScopeState(view.toolScope);
    setCustomToolPointIds(view.customToolPointIds);
    setSelectedProfileId(view.selectedProfileId);
    setVirtualDatums(view.virtualDatums);
    setEvaluatedDatums(view.evaluatedDatums);
    setCanUndo(view.canUndo);
    setCanRedo(view.canRedo);
    setDirtyCount(view.dirtyCount);
    if (!keepSelection) {
      setSelectedDatumId(view.selectedDatumId);
      const firstLine = view.activeProgram?.lines[0]?.lineNumber ?? 1;
      const firstMotion = view.activeProgram?.lines.find((l) => l.kind === "motion" && l.posType === "P" && l.posIndex);
      setActiveLineNumber(firstLine);
      setSelectedPosId(firstMotion?.posIndex ?? null);
      setCurrentTime(0);
      setPlaying(false);
      setSeekSeq((s) => s + 1);
      setCameraFocusRequest((prev) => ({ mode: "all", seq: prev.seq + 1 }));
    } else if (view.selectedDatumId && !selectedDatumId) {
      setSelectedDatumId(view.selectedDatumId);
    }
  }, [selectedDatumId]);

  const refreshInspect = useCallback(
    async (keepSelection = true) => {
      const inspect = await inspectSession();
      applyInspect(inspect, keepSelection);
      return inspect;
    },
    [applyInspect]
  );

  const runCommand = useCallback(
    async (command: string, params: Record<string, unknown> = {}, keepSelection = true) => {
      const res = await executeCommand(command, params);
      if (res.inspect) applyInspect(res.inspect, keepSelection);
      else await refreshInspect(keepSelection);
      return res;
    },
    [applyInspect, refreshInspect]
  );

  const upsertOpenTab = useCallback((tab: OpenDocumentTab) => {
    setOpenTabs((prev) => {
      const withoutPlaceholder = prev.filter((item) => item.key !== "project:new" || item.key === tab.key);
      const idx = withoutPlaceholder.findIndex((item) => item.key === tab.key);
      if (idx >= 0) {
        const next = [...withoutPlaceholder];
        next[idx] = tab;
        return next;
      }
      return [...withoutPlaceholder, tab];
    });
    setActiveTabKey(tab.key);
  }, []);

  const refreshFiles = useCallback(async () => {
    const files = await listWorkspaceFiles();
    setWorkspaceFiles(files);
    if (desktopMode) {
      try {
        const recent = await listRecentFiles();
        setRecentFiles(recent);
      } catch {
        // Recent list refresh is non-fatal when offline/non-loopback.
      }
    }
    return files;
  }, [desktopMode]);

  const applyLoadedResponse = useCallback(
    async (
      res: LoadedProgramResponse,
      origin: "desktop" | "workspace" | "local",
      _knownFiles?: WorkspaceFileItem[],
      recentId?: string
    ) => {
      const fileId = res.fileId ?? null;
      const folder = res.folder ?? "";
      setActiveFolder(folder);
      setSourceMode(fileId || origin === "workspace" ? "server" : "local");
      if (res.format === "ccm") {
        setActiveCcmName(res.filename);
        setActiveCcmFileId(fileId);
      } else {
        setActiveCcmName(null);
        setActiveCcmFileId(null);
      }
      await refreshInspect(false);
      const key = fileId ? `fid:${fileId}` : origin === "workspace" ? `ws:${res.filename}` : `local:${res.filename}`;
      upsertOpenTab({
        key,
        name: res.filename,
        folder,
        format: res.format,
        origin,
        fileId: fileId ?? undefined,
        recentId,
      });
      if (origin !== "local") {
        try {
          const recent = await listRecentFiles();
          setRecentFiles(recent);
        } catch {
          // Ignore when recent endpoint is disabled for remote browsers.
        }
      }
    },
    [refreshInspect, upsertOpenTab]
  );

  const applyInspectRef = useRef(applyInspect);
  applyInspectRef.current = applyInspect;

  const openWorkspaceFile = useCallback(
    async (name: string) => {
      setBusy(true);
      setStatusMessage({ text: "", isError: false });
      try {
        const res = await loadWorkspaceFile(name);
        await applyLoadedResponse(res, "workspace");
      } catch (err) {
        setStatusMessage({ text: (err as Error).message, isError: true });
      } finally {
        setBusy(false);
      }
    },
    [applyLoadedResponse]
  );

  const openWithDesktopDialog = useCallback(
    async (kind: "project" | "program") => {
      setBusy(true);
      setStatusMessage({ text: "", isError: false });
      try {
        const res = await openProgramWithDialog(activeCcmFileId ?? sourceFileId, kind);
        if (res.cancelled) return;
        await applyLoadedResponse(res, "desktop");
      } catch (err) {
        setStatusMessage({ text: (err as Error).message, isError: true });
      } finally {
        setBusy(false);
      }
    },
    [activeCcmFileId, applyLoadedResponse, sourceFileId]
  );

  const openRecentFile = useCallback(
    async (recentId: string) => {
      setBusy(true);
      setStatusMessage({ text: "", isError: false });
      try {
        const res = await openRecentFileOnServer(recentId);
        await applyLoadedResponse(res, "desktop", undefined, recentId);
      } catch (err) {
        setStatusMessage({ text: (err as Error).message, isError: true });
      } finally {
        setBusy(false);
      }
    },
    [applyLoadedResponse]
  );

  const clearRecentFiles = useCallback(async () => {
    try {
      const items = await clearRecentFilesOnServer();
      setRecentFiles(items);
    } catch (err) {
      setStatusMessage({ text: (err as Error).message, isError: true });
    }
  }, []);

  const openLocalProgramFile = useCallback(
    async (file: File) => {
      setBusy(true);
      setStatusMessage({ text: "", isError: false });
      try {
        if (/\.ccm$/i.test(file.name)) {
          const text = await file.text();
          const parsed = JSON.parse(text) as CcmProjectFile & { version: number };
          if (parsed.format !== "cellcam-project") throw new Error(t("msg.invalidCcm"));
          await executeCommand("file.open", { filename: file.name, project: parsed });
          await applyLoadedResponse({ filename: file.name, format: "ccm", project: parsed }, "local");
          return;
        }
        if (!hasProject) throw new Error(t("msg.needProject"));
        if (isTextProgramName(file.name)) {
          const text = await file.text();
          await executeCommand("file.open", { filename: file.name, text });
          await applyLoadedResponse({ filename: file.name, format: fileExtension(file.name), text }, "local");
        } else {
          const buf = await file.arrayBuffer();
          const b64 = bytesToBase64(new Uint8Array(buf));
          await executeCommand("file.open", { filename: file.name, base64: b64 });
          await applyLoadedResponse({ filename: file.name, format: "tp", rawBase64: b64 }, "local");
        }
      } catch (err) {
        setStatusMessage({ text: (err as Error).message, isError: true });
      } finally {
        setBusy(false);
      }
    },
    [applyLoadedResponse, hasProject, t]
  );

  const resetStudioState = useCallback(() => {
    setOpenTabs([]);
    setActiveTabKey("");
    setRealProgram(null);
    setGcodeProgram(null);
    setGcodeText(null);
    setInspectTrajectory(null);
    setSourceName("");
    setSourceFileId(null);
    setSourceBase64(null);
    setActiveCcmName(null);
    setActiveCcmFileId(null);
    setActiveFolder("");
    setVirtualDatums([]);
    setSelectedDatumId(null);
    setPlaying(false);
    setHasProject(false);
  }, []);

  const startProject = useCallback(
    async (selectedMachineId: string) => {
      setBusy(true);
      try {
        await runCommand("file.new", { machineId: selectedMachineId }, false);
        setOpenTabs([
          {
            key: "project:new",
            name: t("tab.untitled"),
            folder: "",
            format: "ccm",
            origin: "local",
          },
        ]);
        setActiveTabKey("project:new");
        setActiveCcmName(null);
        setActiveCcmFileId(null);
      } catch (err) {
        setStatusMessage({ text: (err as Error).message, isError: true });
      } finally {
        setBusy(false);
      }
    },
    [runCommand, t]
  );

  const closeProject = useCallback(async () => {
    setBusy(true);
    setStatusMessage({ text: "", isError: false });
    try {
      await runCommand("file.close", {}, false);
      resetStudioState();
      try {
        const recent = await listRecentFiles();
        setRecentFiles(recent);
      } catch {
        // Recent list is optional on the start screen.
      }
    } catch (err) {
      setStatusMessage({ text: (err as Error).message, isError: true });
    } finally {
      setBusy(false);
    }
  }, [resetStudioState, runCommand]);

  const switchToTab = useCallback(
    async (tab: OpenDocumentTab) => {
      if (tab.key === activeTabKey) return;
      setBusy(true);
      setStatusMessage({ text: "", isError: false });
      try {
        if (tab.fileId) {
          const res = await loadFileByHandle(tab.fileId);
          await applyLoadedResponse(res, tab.origin);
        } else if (tab.recentId) {
          const res = await openRecentFileOnServer(tab.recentId);
          await applyLoadedResponse(res, "desktop", undefined, tab.recentId);
        } else if (tab.origin === "workspace") {
          const res = await loadWorkspaceFile(tab.name);
          await applyLoadedResponse(res, "workspace");
        }
      } catch (err) {
        setStatusMessage({ text: (err as Error).message, isError: true });
      } finally {
        setBusy(false);
      }
    },
    [activeTabKey, applyLoadedResponse]
  );

  const closeTab = useCallback(
    async (key: string) => {
      const remaining = openTabs.filter((tab) => tab.key !== key);
      setOpenTabs(remaining);
      if (key !== activeTabKey) return;
      const next = remaining[remaining.length - 1];
      if (!next) {
        await closeProject();
        return;
      }
      if (next.fileId) {
        const res = await loadFileByHandle(next.fileId);
        await applyLoadedResponse(res, next.origin);
      } else if (next.origin === "workspace") {
        const res = await loadWorkspaceFile(next.name);
        await applyLoadedResponse(res, "workspace");
      }
    },
    [activeTabKey, applyLoadedResponse, closeProject, openTabs]
  );

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [caps, files, profs, inspect] = await Promise.all([
          getCapabilities().catch(() => ({ desktopMode: false, recentFilesSupported: false, configStore: "appdata" })),
          listWorkspaceFiles(),
          listToolProfiles(),
          inspectSession(),
        ]);
        if (cancelled) return;
        setDesktopMode(caps.desktopMode);
        setWorkspaceFiles(files);
        setToolProfiles(profs);
        applyInspectRef.current(inspect, false);

        if (caps.recentFilesSupported) {
          try {
            const recent = await listRecentFiles();
            if (!cancelled) setRecentFiles(recent);
          } catch {
            if (!cancelled) setRecentFiles([]);
          }
        }
        if (!cancelled) setSessionReady(true);
      } catch (err) {
        if (!cancelled) {
          setStatusMessage({ text: (err as Error).message, isError: true });
          setSessionReady(true);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const undo = useCallback(() => {
    void runCommand("edit.undo");
  }, [runCommand]);

  const redo = useCallback(() => {
    void runCommand("edit.redo");
  }, [runCommand]);

  const syncActiveLine = useCallback(
    (lineNumber: number) => {
      setActiveLineNumber(lineNumber);
      const line = activeProgram?.lines.find((l) => l.lineNumber === lineNumber);
      if (line?.kind === "motion" && line.posType === "P" && line.posIndex) {
        setSelectedPosId(line.posIndex);
      }
    },
    [activeProgram]
  );

  const seekTime = useCallback(
    (timeSec: number) => {
      setPlaying(false);
      const next = Math.max(0, Math.min(trajectory.totalDuration, timeSec));
      setCurrentTime(next);
      setSeekSeq((s) => s + 1);
      const pose = evaluateAtTime(trajectory, next);
      if (pose) {
        setActiveLineNumber(pose.line.lineNumber);
        if (pose.line.kind === "motion" && pose.line.posType === "P" && pose.line.posIndex) {
          setSelectedPosId(pose.line.posIndex);
        }
      }
    },
    [trajectory]
  );

  const togglePlayback = useCallback(() => {
    if (playing) {
      setPlaying(false);
      return;
    }
    if (trajectory.totalDuration > 0 && currentTime >= trajectory.totalDuration - 1e-4) {
      setCurrentTime(0);
      setSeekSeq((s) => s + 1);
      const firstWp = trajectory.waypoints[0];
      if (firstWp) {
        setActiveLineNumber(firstWp.line.lineNumber);
        setSelectedPosId(firstWp.pos.id);
      }
    }
    setPlaying(true);
  }, [currentTime, playing, trajectory]);

  const jumpToLine = useCallback(
    (lineNumber: number) => {
      setPlaying(false);
      setActiveLineNumber(lineNumber);
      const line = activeProgram?.lines.find((l) => l.lineNumber === lineNumber);
      if (line?.kind === "motion" && line.posType === "P" && line.posIndex) {
        setSelectedPosId(line.posIndex);
      }
      if (trajectory.lineToTime[lineNumber] !== undefined) {
        setCurrentTime(trajectory.lineToTime[lineNumber]);
        setSeekSeq((s) => s + 1);
      }
    },
    [activeProgram, trajectory.lineToTime]
  );

  const stepLine = useCallback(
    (delta: number) => {
      if (!activeProgram || activeProgram.lines.length === 0) return;
      const idx = activeProgram.lines.findIndex((l) => l.lineNumber === activeLineNumber);
      const safeIdx = idx === -1 ? 0 : idx;
      const targetIdx = Math.max(0, Math.min(activeProgram.lines.length - 1, safeIdx + delta));
      jumpToLine(activeProgram.lines[targetIdx].lineNumber);
    },
    [activeLineNumber, activeProgram, jumpToLine]
  );

  const updateLine = useCallback(
    (lineNumber: number, patch: Partial<TpLine>) => {
      if (cncEnabled) {
        if (patch.text === undefined) return;
        void runCommand("cnc.line.update", { lineNumber, text: patch.text });
        return;
      }
      void runCommand("fanuc.line.update", { lineNumber, patch });
    },
    [cncEnabled, runCommand]
  );

  const insertLine = useCallback(
    (kind: NewLineKind) => {
      const command = cncEnabled
        ? runCommand("cnc.line.insert", { afterLine: activeLineNumber })
        : runCommand("fanuc.line.insert", {
            kind,
            afterLine: activeLineNumber,
            selectedPosId,
          });
      void command.then((res) => {
        const lineNumber = (res.result as { lineNumber?: number } | undefined)?.lineNumber;
        if (lineNumber) setActiveLineNumber(lineNumber);
      });
    },
    [activeLineNumber, cncEnabled, runCommand, selectedPosId]
  );

  const duplicateLine = useCallback(
    (lineNumber: number) => {
      void runCommand("fanuc.line.duplicate", { lineNumber }).then((res) => {
        const next = (res.result as { lineNumber?: number } | undefined)?.lineNumber;
        if (next) setActiveLineNumber(next);
      });
    },
    [runCommand]
  );

  const deleteLine = useCallback(
    (lineNumber: number) => {
      void runCommand(cncEnabled ? "cnc.line.delete" : "fanuc.line.delete", { lineNumber });
    },
    [cncEnabled, runCommand]
  );

  const moveLine = useCallback(
    (lineNumber: number, delta: -1 | 1) => {
      void runCommand(cncEnabled ? "cnc.line.move" : "fanuc.line.move", { lineNumber, delta }).then((res) => {
        const next = (res.result as { lineNumber?: number } | undefined)?.lineNumber;
        if (next) setActiveLineNumber(next);
      });
    },
    [cncEnabled, runCommand]
  );

  const toggleCommentLine = useCallback(
    (lineNumber: number) => {
      void runCommand(cncEnabled ? "cnc.line.comment" : "fanuc.line.comment", { lineNumber });
    },
    [cncEnabled, runCommand]
  );

  const updatePosition = useCallback(
    (posId: number, patch: Partial<TpCartesianPosition>, _pushHistory = true) => {
      if (cncEnabled) {
        void runCommand("cnc.pose.set", { lineNumber: posId, x: patch.x, y: patch.y, z: patch.z });
        return;
      }
      void runCommand("fanuc.pose.set", { posId, ...patch });
    },
    [cncEnabled, runCommand]
  );

  const updateGcodePose = useCallback(
    (lineNumber: number, patch: { x?: number; y?: number; z?: number; feed?: number }) => {
      void runCommand("cnc.pose.set", { lineNumber, ...patch });
    },
    [runCommand]
  );

  const beginGizmoDrag = useCallback(() => {
    void executeCommand("edit.drag.begin");
  }, []);

  const endGizmoDrag = useCallback(() => {
    void runCommand("edit.drag.end");
  }, [runCommand]);

  const addOrClonePosition = useCallback(
    (sourcePosId?: number | null) => {
      void runCommand("fanuc.position.add", { sourcePosId: sourcePosId ?? undefined }).then((res) => {
        const posId = (res.result as { posId?: number } | undefined)?.posId;
        if (posId) setSelectedPosId(posId);
      });
    },
    [runCommand]
  );

  const updateToolOffset = useCallback(
    (patch: Partial<ToolOffset>) => {
      void runCommand("welding.tool.set", { ...toolOffset, ...patch });
    },
    [runCommand, toolOffset]
  );

  const updateToolScope = useCallback(
    (scope: ToolScope) => {
      void runCommand("welding.tool.set", { scope });
    },
    [runCommand]
  );

  const toggleCustomPoint = useCallback(
    (posId: number, checked: boolean) => {
      void runCommand("welding.custom.toggle", { posId, checked });
    },
    [runCommand]
  );

  const selectToolProfile = useCallback(
    (profileId: string) => {
      setSelectedProfileId(profileId);
      const prof = toolProfiles.find((p) => p.id === profileId);
      if (!prof) return;
      void runCommand("welding.tool.set", {
        frame: prof.frame,
        dx: prof.dx,
        dy: prof.dy,
        dz: prof.dz,
        dw: prof.dw,
        dp: prof.dp,
        dr: prof.dr,
        scope: prof.scope ?? toolScope,
      });
    },
    [runCommand, toolProfiles, toolScope]
  );

  const saveToolProfile = useCallback(
    async (name: string) => {
      setStatusMessage({ text: "", isError: false });
      try {
        const profs = await saveToolProfileOnServer({
          id: selectedProfileId || undefined,
          name,
          scope: toolScope,
          ...toolOffset,
        });
        setToolProfiles(profs);
        const saved = profs.find((p) => p.name === name.trim());
        if (saved) setSelectedProfileId(saved.id);
        setStatusMessage({ text: t("msg.profileSaved", { name }), isError: false });
      } catch (err) {
        setStatusMessage({ text: (err as Error).message, isError: true });
      }
    },
    [selectedProfileId, t, toolOffset, toolScope]
  );

  const deleteToolProfile = useCallback(
    async (id: string) => {
      try {
        const profs = await deleteToolProfileOnServer(id);
        setToolProfiles(profs);
        if (selectedProfileId === id) setSelectedProfileId("");
        setStatusMessage({ text: t("msg.profileDeleted"), isError: false });
      } catch (err) {
        setStatusMessage({ text: (err as Error).message, isError: true });
      }
    },
    [selectedProfileId, t]
  );

  const revertAllEdits = useCallback(() => {
    void (async () => {
      let inspect = await inspectSession();
      while (inspect.canUndo) {
        const res = await executeCommand("edit.undo");
        inspect = res.inspect ?? (await inspectSession());
      }
      applyInspect(inspect, true);
      setStatusMessage({ text: t("msg.editsReverted"), isError: false });
    })();
  }, [applyInspect, t]);

  const buildTpEditsPayload = useCallback((): Record<string, unknown> | null => {
    if (!activeProgram) return null;
    const positionsPayload: Record<string, unknown> = {};
    for (const key of Object.keys(activeProgram.positions)) {
      const pos = activeProgram.positions[key];
      if (!pos || pos.kind !== "cartesian") continue;
      positionsPayload[key] = {
        x: pos.x,
        y: pos.y,
        z: pos.z,
        w: pos.w,
        p: pos.p,
        r: pos.r,
        turns: pos.turns,
      };
    }
    return { programLines: activeProgram.lines, positions: positionsPayload };
  }, [activeProgram]);

  const applySavedTpResult = useCallback(
    async (res: { fileId?: string; filename: string; folder?: string; size: number; program: TpProgram }) => {
      await refreshFiles();
      await refreshInspect(true);
      setSourceFileId(res.fileId ?? null);
      setActiveFolder(res.folder ?? "");
      if (res.fileId) {
        upsertOpenTab({
          key: `fid:${res.fileId}`,
          name: res.filename,
          folder: res.folder,
          format: "tp",
          origin: "desktop",
          fileId: res.fileId,
        });
      }
      setStatusMessage({
        text: t("msg.savedFile", {
          name: res.filename,
          size: res.size,
        }),
        isError: false,
      });
    },
    [refreshFiles, refreshInspect, t, upsertOpenTab]
  );

  const saveTp = useCallback(
    async (targetName: string, overwrite: boolean): Promise<boolean> => {
      const edits = buildTpEditsPayload();
      if (!edits) return false;
      const cleanTarget = /\.tp$/i.test(targetName.trim()) ? targetName.trim() : `${targetName.trim()}.TP`;
      setBusy(true);
      try {
        const res = await saveTpOnServer({
          sourceFileId: sourceFileId ?? undefined,
          sourceName: !sourceFileId && sourceMode === "server" && /\.tp$/i.test(sourceName) ? sourceName : undefined,
          sourceBase64: sourceBase64 || undefined,
          targetFileId: overwrite && sourceFileId ? sourceFileId : undefined,
          targetName: cleanTarget,
          overwrite,
          edits,
        });
        await applySavedTpResult(res);
        return true;
      } catch (err) {
        setStatusMessage({ text: (err as Error).message, isError: true });
        return false;
      } finally {
        setBusy(false);
      }
    },
    [applySavedTpResult, buildTpEditsPayload, sourceBase64, sourceFileId, sourceMode, sourceName]
  );

  const saveTpViaDialog = useCallback(async (): Promise<boolean> => {
    const edits = buildTpEditsPayload();
    if (!edits) return false;
    const stem = (sourceName || activeProgram?.header.name || "program").replace(/\.[^.]+$/, "");
    setBusy(true);
    try {
      const res = await saveTpWithDialog({
        currentFileId: (sourceFileId ?? activeCcmFileId) ?? undefined,
        sourceFileId: sourceFileId ?? undefined,
        sourceName: !sourceFileId && sourceMode === "server" && /\.tp$/i.test(sourceName) ? sourceName : undefined,
        sourceBase64: sourceBase64 || undefined,
        suggestedName: `${stem}.TP`,
        edits,
      });
      if (res.cancelled) return false;
      await applySavedTpResult(res);
      return true;
    } catch (err) {
      setStatusMessage({ text: (err as Error).message, isError: true });
      return false;
    } finally {
      setBusy(false);
    }
  }, [activeCcmFileId, activeProgram?.header.name, applySavedTpResult, buildTpEditsPayload, sourceBase64, sourceFileId, sourceMode, sourceName]);

  const downloadLs = useCallback(async () => {
    if (!activeProgram) return;
    const lsText = exportProgramToLs(activeProgram);
    const suggestedName = `${activeProgram.header.name || "PROGRAM"}.LS`;
    if (desktopMode) {
      setBusy(true);
      try {
        const res = await exportLsWithDialog({
          currentFileId: sourceFileId ?? activeCcmFileId ?? undefined,
          suggestedName,
          lsText,
        });
        if (!res.cancelled && res.filename) {
          setStatusMessage({ text: t("msg.exportedLs", { name: res.filename }), isError: false });
        }
      } catch (err) {
        setStatusMessage({ text: (err as Error).message, isError: true });
      } finally {
        setBusy(false);
      }
      return;
    }
    const blob = new Blob([lsText], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = suggestedName;
    a.click();
    URL.revokeObjectURL(url);
  }, [activeCcmFileId, activeProgram, desktopMode, sourceFileId, t]);

  const downloadTp = useCallback(
    async (targetName?: string): Promise<boolean> => {
      const edits = buildTpEditsPayload();
      if (!edits || !activeProgram) return false;
      const rawTarget = (targetName ?? `${(sourceName || activeProgram.header.name || "PROGRAM").replace(/\.[^.]+$/, "")}.TP`).trim();
      const cleanTarget = /\.tp$/i.test(rawTarget) ? rawTarget : `${rawTarget}.TP`;
      setBusy(true);
      try {
        const res = await exportTpOnServer({
          sourceFileId: sourceFileId ?? undefined,
          sourceName: !sourceFileId && sourceMode === "server" && /\.tp$/i.test(sourceName) ? sourceName : undefined,
          sourceBase64: sourceBase64 || undefined,
          targetName: cleanTarget,
          edits,
        });
        const buf = base64ToArrayBuffer(res.base64);
        const blob = new Blob([buf], { type: "application/octet-stream" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = res.filename;
        a.click();
        URL.revokeObjectURL(url);
        setStatusMessage({ text: t("msg.exportedTp", { name: res.filename, size: res.size }), isError: false });
        return true;
      } catch (err) {
        setStatusMessage({ text: (err as Error).message, isError: true });
        return false;
      } finally {
        setBusy(false);
      }
    },
    [activeProgram, buildTpEditsPayload, sourceBase64, sourceFileId, sourceMode, sourceName, t]
  );

  const exportTp = useCallback(async (): Promise<boolean> => {
    if (desktopMode) return saveTpViaDialog();
    return downloadTp();
  }, [desktopMode, downloadTp, saveTpViaDialog]);

  const loadWorkpieceFile = useCallback(async (file: File) => {
    const ext = file.name.toLowerCase().endsWith(".obj") ? "obj" : "stl";
    const buf = await file.arrayBuffer();
    setWorkpieceBuffer(buf);
    setWorkpieceConfig({
      filename: file.name,
      format: ext,
      ...DEFAULT_WORKPIECE_TRANSFORM,
    });
    setInspectorTab("workpiece");
  }, []);

  const loadWorkpieceViaDialog = useCallback(async () => {
    setBusy(true);
    try {
      const res = await openWorkpieceWithDialog(activeCcmFileId ?? sourceFileId);
      if (res.cancelled || !res.base64 || !res.filename || !res.format) return;
      setWorkpieceBuffer(base64ToArrayBuffer(res.base64));
      setWorkpieceConfig({
        filename: res.filename,
        format: res.format,
        ...DEFAULT_WORKPIECE_TRANSFORM,
      });
      setInspectorTab("workpiece");
    } catch (err) {
      setStatusMessage({ text: (err as Error).message, isError: true });
    } finally {
      setBusy(false);
    }
  }, [activeCcmFileId, sourceFileId]);

  const updateWorkpieceConfig = useCallback((patch: Partial<WorkpieceConfig>) => {
    setWorkpieceConfig((prev) => (prev ? { ...prev, ...patch } : prev));
  }, []);

  const clearWorkpiece = useCallback(() => {
    setWorkpieceBuffer(null);
    setWorkpieceConfig(null);
  }, []);

  const requestCameraFocus = useCallback((mode: "all" | "weld" | "preset", preset?: CameraPresetKey) => {
    setCameraFocusRequest((prev) => ({ mode, preset, seq: prev.seq + 1 }));
  }, []);

  const stepCameraView = useCallback((dir: CameraStepDir) => {
    setCameraFocusRequest((prev) => ({ mode: "step", stepDir: dir, seq: prev.seq + 1 }));
  }, []);

  const regenerateAutoDatums = useCallback(() => {
    void runCommand("welding.datum.regenerate");
  }, [runCommand]);

  const createManualDatum = useCallback(
    (name: string, pointIds: number[], centerMode: VirtualCenterMode) => {
      void runCommand("welding.datum.create", { name, pointIds, centerMode });
    },
    [runCommand]
  );

  const updateDatum = useCallback(
    (id: string, patch: Partial<VirtualWeldDatum>) => {
      void runCommand("welding.datum.update", { id, patch });
    },
    [runCommand]
  );

  const deleteDatum = useCallback(
    (id: string) => {
      void runCommand("welding.datum.delete", { id });
    },
    [runCommand]
  );

  const focusDatumPlane = useCallback(
    (datumId: string) => {
      const ev = evaluatedDatums.find((e) => e.datum.id === datumId);
      if (!ev || !ev.valid) return;
      setCameraFocusRequest((prev) => ({
        mode: "plane",
        planeCenter: ev.center,
        planeNormal: ev.normal,
        planeSpan: ev.planeSizeMm,
        seq: prev.seq + 1,
      }));
    },
    [evaluatedDatums]
  );

  const centerWeldToOrigin = useCallback(
    async (datumId?: string) => {
      setBusy(true);
      try {
        await runCommand("welding.center.origin", { datumId });
        setCameraFocusRequest((prev) => ({ mode: "weld", seq: prev.seq + 1 }));
        setStatusMessage({ text: t("msg.weldCentered", { name: "profile", x: "0", y: "0", z: "0" }), isError: false });
      } catch (err) {
        setStatusMessage({ text: (err as Error).message, isError: true });
      } finally {
        setBusy(false);
      }
    },
    [runCommand, t]
  );

  const applyDatumOrientation = useCallback(
    (datumId: string, target: "selected" | "all", params: TorchOrientationParams) => {
      void runCommand("welding.orient.apply", {
        datumId,
        target,
        selectedPosId,
        workAngleDeg: params.workAngleDeg,
        travelAngleDeg: params.travelAngleDeg,
        rollDeg: params.rollDeg,
      });
      setStatusMessage({ text: t("msg.orientationApplied", { count: 1 }), isError: false });
    },
    [runCommand, selectedPosId, t]
  );

  const buildCcmProject = useCallback(
    (embedWorkpiece: boolean): CcmProjectFile | null => {
      const progToSave = realProgram ?? activeProgram;
      if (!progToSave) return null;
      const isLs = /\.ls$/i.test(sourceName) && !sourceBase64;
      return {
        format: "cellcam-project",
        version: 1,
        source: {
          filename: sourceName || `${progToSave.header.name || "PROGRAM"}.TP`,
          format: isLs ? "ls" : "tp",
          tpBase64: isLs ? null : sourceBase64,
          lsText: isLs ? exportProgramToLs(progToSave) : null,
        },
        program: {
          realProgram: cloneProgram(progToSave),
        },
        tool: {
          selectedProfileId,
          offset: toolOffset,
          scope: toolScope,
          customPointIds: customToolPointIds,
        },
        virtualObjects: virtualDatums,
        workpiece: {
          config: workpieceConfig,
          embeddedBase64: embedWorkpiece && workpieceBuffer ? bytesToBase64(new Uint8Array(workpieceBuffer)) : null,
        },
        viewport: {
          projectionMode,
          showTorch,
          showLabels,
          showGrid,
          showShadow,
          showVirtualObjects,
          showPushAngle,
          showTorchAngle,
          showAngleChart,
          playbackRate,
          loopPlayback,
        },
      };
    },
    [
      activeProgram,
      customToolPointIds,
      loopPlayback,
      playbackRate,
      projectionMode,
      realProgram,
      selectedProfileId,
      showAngleChart,
      showGrid,
      showLabels,
      showPushAngle,
      showShadow,
      showTorch,
      showTorchAngle,
      showVirtualObjects,
      sourceBase64,
      sourceName,
      toolOffset,
      toolScope,
      virtualDatums,
      workpieceBuffer,
      workpieceConfig,
    ]
  );

  const saveGcode = useCallback(
    async (targetName: string, overwrite: boolean): Promise<boolean> => {
      if (!gcodeProgram && !gcodeText) return false;
      const ext = isGcodeProgramName(targetName) ? fileExtension(targetName) : "nc";
      const cleanTarget = isGcodeProgramName(targetName.trim()) ? targetName.trim() : `${targetName.trim()}.${ext}`;
      setBusy(true);
      try {
        if (overwrite && sourceFileId) {
          await executeCommand("file.save", { format: ext, fileId: sourceFileId });
          await refreshInspect(true);
          setStatusMessage({ text: t("msg.savedFile", { name: cleanTarget, size: (gcodeText ?? "").length }), isError: false });
          return true;
        }
        const res = await executeCommand("file.save", { format: ext, download: true });
        const b64 =
          (res as { base64?: string }).base64 ?? (res.result as { base64?: string } | undefined)?.base64;
        if (!b64) throw new Error(t("msg.saveFailed"));
        const bytes = new Uint8Array(base64ToArrayBuffer(b64));
        const blob = new Blob([bytes], { type: "text/plain;charset=utf-8" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = cleanTarget;
        a.click();
        URL.revokeObjectURL(url);
        setStatusMessage({ text: t("msg.exportedGcode", { name: cleanTarget }), isError: false });
        return true;
      } catch (err) {
        setStatusMessage({ text: (err as Error).message, isError: true });
        return false;
      } finally {
        setBusy(false);
      }
    },
    [gcodeProgram, gcodeText, refreshInspect, sourceFileId, t]
  );

  const saveCcmProject = useCallback(
    async (targetName: string, overwrite: boolean, embedWorkpiece: boolean, useNativeDialog = false): Promise<boolean> => {
      const project = cncEnabled ? undefined : buildCcmProject(embedWorkpiece);
      if (!cncEnabled && !project) return false;
      const cleanTarget = /\.ccm$/i.test(targetName.trim()) ? targetName.trim() : `${targetName.trim()}.ccm`;
      setBusy(true);
      try {
        const res = useNativeDialog
          ? await saveCcmWithDialog({
              currentFileId: activeCcmFileId ?? sourceFileId ?? undefined,
              sourceFileId: sourceFileId ?? undefined,
              suggestedName: cleanTarget,
              project: project ?? undefined,
            })
          : await saveCcmOnServer({
              sourceFileId: sourceFileId ?? undefined,
              targetFileId: overwrite && activeCcmFileId ? activeCcmFileId : undefined,
              targetName: cleanTarget,
              overwrite,
              project: project ?? undefined,
            });
        if ("cancelled" in res && res.cancelled) return false;
        setActiveCcmName(res.filename);
        setActiveCcmFileId(res.fileId ?? null);
        await refreshInspect(true);
        setStatusMessage({ text: t("msg.savedCcm", { name: res.filename, size: res.size }), isError: false });
        return true;
      } catch (err) {
        setStatusMessage({ text: (err as Error).message, isError: true });
        return false;
      } finally {
        setBusy(false);
      }
    },
    [activeCcmFileId, buildCcmProject, cncEnabled, refreshInspect, sourceFileId, t]
  );

  const downloadCcmProject = useCallback(
    (targetName: string, embedWorkpiece: boolean) => {
      const project = cncEnabled ? null : buildCcmProject(embedWorkpiece);
      if (!cncEnabled && !project) return;
      const cleanTarget = /\.ccm$/i.test(targetName.trim()) ? targetName.trim() : `${targetName.trim()}.ccm`;
      void (async () => {
        try {
          if (project) {
            await executeCommand("file.open", { filename: cleanTarget, project });
          }
          const res = await executeCommand("file.save", { format: "ccm", download: true });
          const b64 = (res.result as { base64?: string } | undefined)?.base64;
          if (!b64) throw new Error("Project export failed.");
          const bytes = new Uint8Array(base64ToArrayBuffer(b64));
          const blob = new Blob([bytes], { type: "application/json;charset=utf-8" });
          const url = URL.createObjectURL(blob);
          const a = document.createElement("a");
          a.href = url;
          a.download = cleanTarget;
          a.click();
          URL.revokeObjectURL(url);
          await refreshInspect(true);
          setStatusMessage({ text: t("msg.downloadedCcm", { name: cleanTarget }), isError: false });
        } catch (err) {
          setStatusMessage({ text: (err as Error).message, isError: true });
        }
      })();
    },
    [buildCcmProject, cncEnabled, refreshInspect, t]
  );

  return {
    desktopMode,
    workspaceFiles,
    recentFiles,
    openTabs,
    activeTabKey,
    sourceMode,
    sourceName,
    sourceFileId,
    sourceBase64,
    activeFolder,
    activeProgram,
    activeCcmName,
    activeCcmFileId,
    trajectory,
    analysis,
    shadowPoints,
    virtualDatums,
    evaluatedDatums,
    selectedDatumId,
    toolProfiles,
    selectedProfileId,
    toolOffset,
    toolScope,
    customToolPointIds,
    activeLineNumber,
    selectedPosId,
    inspectorTab,
    gizmoMode,
    projectionMode,
    showTorch,
    showCutter,
    showShadow,
    showLabels,
    showGrid,
    showVirtualObjects,
    showPushAngle,
    showTorchAngle,
    showAngleChart,
    playing,
    loopPlayback,
    currentTime,
    playbackRate,
    seekSeq,
    cameraFocusRequest,
    workpieceConfig,
    workpieceBuffer,
    statusMessage,
    busy,
    canUndo,
    canRedo,
    dirtyCount,
    machines,
    machineId,
    hasProject,
    sessionReady,
    openFormats,
    fanucEnabled,
    cncEnabled,
    weldingEnabled,
    gcodeProgram,
    gcodeText,
    enabledPlugins,
    startProject,
    closeProject,
    setInspectorTab,
    setGizmoMode,
    setProjectionMode,
    setShowTorch,
    setShowCutter,
    setShowShadow,
    setShowLabels,
    setShowGrid,
    setShowVirtualObjects,
    setShowPushAngle,
    setShowTorchAngle,
    setShowAngleChart,
    setSelectedDatumId,
    setPlaying,
    setLoopPlayback,
    setCurrentTime,
    setPlaybackRate,
    setSelectedPosId,
    refreshFiles,
    openWorkspaceFile,
    openWithDesktopDialog,
    openRecentFile,
    clearRecentFiles,
    openLocalProgramFile,
    switchToTab,
    closeTab,
    syncActiveLine,
    seekTime,
    togglePlayback,
    jumpToLine,
    stepLine,
    undo,
    redo,
    updateLine,
    insertLine,
    duplicateLine,
    deleteLine,
    moveLine,
    toggleCommentLine,
    updatePosition,
    updateGcodePose,
    beginGizmoDrag,
    endGizmoDrag,
    addOrClonePosition,
    updateToolOffset,
    updateToolScope,
    toggleCustomPoint,
    selectToolProfile,
    saveToolProfile,
    deleteToolProfile,
    revertAllEdits,
    saveTp,
    saveTpViaDialog,
    saveGcode,
    exportTp,
    downloadTp,
    saveCcmProject,
    downloadCcmProject,
    downloadLs,
    loadWorkpieceFile,
    loadWorkpieceViaDialog,
    updateWorkpieceConfig,
    clearWorkpiece,
    requestCameraFocus,
    stepCameraView,
    regenerateAutoDatums,
    createManualDatum,
    updateDatum,
    deleteDatum,
    focusDatumPlane,
    centerWeldToOrigin,
    applyDatumOrientation,
  };
}

export type CamStore = ReturnType<typeof useCamStore>;
