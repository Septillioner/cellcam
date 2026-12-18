import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { DEFAULT_TOOL_OFFSET, DEFAULT_WORKPIECE_TRANSFORM, DATUM_CONSTANTS, SIM_CONSTANTS } from "../config/constants";
import { analyzeProgram } from "../core/analyzer";
import { hasNonZeroOffset, transformPoseWithOffset } from "../core/kinematics";
import { exportProgramToLs, formatMotionLineText, parseLsText } from "../core/lsExporter";
import { buildTrajectory, evaluateAtTime, getWeldPointIdSet } from "../core/trajectory";
import {
  computeTorchAnglesForDatum,
  evaluateWeldDatum,
  extractAutoWeldDatums,
  type TorchOrientationParams,
} from "../core/weldGeometry";
import { useI18n } from "../i18n/I18nContext";
import {
  deleteToolProfileOnServer,
  listToolProfiles,
  listWorkspaceFiles,
  loadWorkspaceFile,
  parseTpBytesOnServer,
  saveCcmOnServer,
  saveToolProfileOnServer,
  saveTpOnServer,
} from "../services/apiClient";
import type {
  CameraPresetKey,
  CameraStepDir,
  CcmProjectFile,
  EnvMode,
  GizmoMode,
  InspectorTab,
  ProjectionMode,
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

function renumberLines(lines: TpLine[]): TpLine[] {
  return lines.map((line, idx) => ({ ...line, lineNumber: idx + 1 }));
}

function nextFreePosId(prog: TpProgram): number {
  const ids = Object.keys(prog.positions).map((k) => Number(k));
  return ids.length > 0 ? Math.max(...ids) + 1 : 1;
}

function firstCartesianPosId(prog: TpProgram): number {
  const ids = Object.keys(prog.positions)
    .map((k) => Number(k))
    .sort((a, b) => a - b);
  for (const id of ids) {
    if (prog.positions[String(id)]?.kind === "cartesian") return id;
  }
  return 1;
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

function deriveVirtualProgram(
  realProg: TpProgram,
  offset: ToolOffset,
  scope: ToolScope,
  customIds: Record<number, boolean>
): TpProgram {
  const virt = cloneProgram(realProg);
  if (!hasNonZeroOffset(offset)) return virt;
  const selected = resolveScopePointIds(realProg, scope, customIds);
  for (const key of Object.keys(virt.positions)) {
    const pos = virt.positions[key];
    if (!pos || pos.kind !== "cartesian" || !selected.has(pos.id)) continue;
    const clean = transformPoseWithOffset(pos, offset, offset.frame, -1);
    Object.assign(pos, clean);
  }
  return virt;
}

export type NewLineKind = "motion" | "remark" | "call" | "wait" | "blank";

export function useCamStore() {
  const { lang, t } = useI18n();
  const [workspaceFiles, setWorkspaceFiles] = useState<WorkspaceFileItem[]>([]);
  const [sourceMode, setSourceMode] = useState<"server" | "local">("server");
  const [sourceName, setSourceName] = useState<string>("");
  const [sourceBase64, setSourceBase64] = useState<string | null>(null);

  const [originalReal, setOriginalReal] = useState<TpProgram | null>(null);
  const [realProgram, setRealProgram] = useState<TpProgram | null>(null);
  const [virtualProgram, setVirtualProgram] = useState<TpProgram | null>(null);
  const [envMode, setEnvMode] = useState<EnvMode>("real");

  const [realHistory, setRealHistory] = useState<{ past: TpProgram[]; future: TpProgram[] }>({ past: [], future: [] });
  const [virtHistory, setVirtHistory] = useState<{ past: TpProgram[]; future: TpProgram[] }>({ past: [], future: [] });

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
  const [showShadow, setShowShadow] = useState<boolean>(true);
  const [showLabels, setShowLabels] = useState<boolean>(true);
  const [showGrid, setShowGrid] = useState<boolean>(true);
  const [showVirtualObjects, setShowVirtualObjects] = useState<boolean>(true);

  const [activeCcmName, setActiveCcmName] = useState<string | null>(null);
  const [virtualDatums, setVirtualDatums] = useState<VirtualWeldDatum[]>([]);
  const [selectedDatumId, setSelectedDatumId] = useState<string | null>(null);

  const [playing, setPlaying] = useState<boolean>(false);
  const [loopPlayback, setLoopPlayback] = useState<boolean>(false);
  const [currentTime, setCurrentTime] = useState<number>(0);
  const [playbackRate, setPlaybackRate] = useState<number>(1);
  const [seekSeq, setSeekSeq] = useState<number>(0);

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

  const activeProgram = envMode === "virtual" ? virtualProgram : realProgram;
  const activeHistory = envMode === "virtual" ? virtHistory : realHistory;
  const setActiveProgram = envMode === "virtual" ? setVirtualProgram : setRealProgram;
  const setActiveHistory = envMode === "virtual" ? setVirtHistory : setRealHistory;

  const trajectory = useMemo(
    () => (activeProgram ? buildTrajectory(activeProgram) : buildTrajectory({ header: { name: "", owner: "", comment: "", progSize: 0, created: "", modified: "", lineCount: 0, memorySize: 0, groupMask: 1 }, lines: [], positions: {}, warnings: [] })),
    [activeProgram]
  );

  const analysis = useMemo(() => analyzeProgram(activeProgram, trajectory, lang), [activeProgram, trajectory, lang]);

  const evaluatedDatums = useMemo(
    () => virtualDatums.map((d) => evaluateWeldDatum(d, activeProgram)),
    [virtualDatums, activeProgram]
  );

  const shadowPoints = useMemo(() => {
    if (!showShadow || !activeProgram || !hasNonZeroOffset(toolOffset)) return null;
    const selected = resolveScopePointIds(activeProgram, toolScope, customToolPointIds);
    const dir: 1 | -1 = envMode === "virtual" ? 1 : -1;
    const mapped: Record<string, TpCartesianPosition> = {};
    for (const key of Object.keys(activeProgram.positions)) {
      const pos = activeProgram.positions[key];
      if (!pos || pos.kind !== "cartesian") continue;
      if (selected.has(pos.id)) {
        mapped[key] = { ...pos, ...transformPoseWithOffset(pos, toolOffset, toolOffset.frame, dir) };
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
      isRealShadow: envMode === "virtual",
    };
  }, [showShadow, activeProgram, toolOffset, toolScope, customToolPointIds, envMode]);

  const dragUndoPushedRef = useRef<boolean>(false);

  const initializeProgramState = useCallback(
    (prog: TpProgram, fileName: string, mode: "server" | "local", b64: string | null, keepEnv: boolean) => {
      const cleanReal = cloneProgram(prog);
      const weldSet = getWeldPointIdSet(cleanReal);
      const initCustom: Record<number, boolean> = {};
      for (const key of Object.keys(cleanReal.positions)) {
        const pos = cleanReal.positions[key];
        if (pos?.kind === "cartesian") initCustom[pos.id] = weldSet.has(pos.id);
      }
      setOriginalReal(cloneProgram(cleanReal));
      setRealProgram(cleanReal);
      setCustomToolPointIds(initCustom);
      setRealHistory({ past: [], future: [] });
      setVirtHistory({ past: [], future: [] });
      setSourceMode(mode);
      setSourceName(fileName);
      setSourceBase64(b64);

      if (keepEnv && envMode === "virtual") {
        setVirtualProgram(deriveVirtualProgram(cleanReal, toolOffset, toolScope, initCustom));
      } else {
        setVirtualProgram(null);
        if (!keepEnv) {
          setEnvMode("real");
          setActiveCcmName(null);
          const autos = extractAutoWeldDatums(cleanReal, t("datum.autoPrefix"));
          setVirtualDatums(autos);
          setSelectedDatumId(autos[0]?.id ?? null);
        }
      }

      const firstLine = cleanReal.lines[0]?.lineNumber ?? 1;
      const firstMotion = cleanReal.lines.find((l) => l.kind === "motion" && l.posType === "P" && l.posIndex);
      setActiveLineNumber(firstLine);
      setSelectedPosId(firstMotion?.posIndex ?? firstCartesianPosId(cleanReal));
      setCurrentTime(0);
      setPlaying(false);
      setSeekSeq((s) => s + 1);
      if (!keepEnv) {
        setCameraFocusRequest((prev) => ({ mode: "all", seq: prev.seq + 1 }));
      }
    },
    [envMode, t, toolOffset, toolScope]
  );

  const applyCcmProject = useCallback(
    (project: CcmProjectFile, ccmFilename: string, knownFiles?: WorkspaceFileItem[]) => {
      const cleanReal = cloneProgram(project.program.realProgram);
      const weldSet = getWeldPointIdSet(cleanReal);
      const initCustom: Record<number, boolean> = {};
      for (const key of Object.keys(cleanReal.positions)) {
        const pos = cleanReal.positions[key];
        if (pos?.kind === "cartesian") {
          const savedVal = project.tool.customPointIds?.[pos.id];
          initCustom[pos.id] = savedVal !== undefined ? Boolean(savedVal) : weldSet.has(pos.id);
        }
      }

      const nextOffset = project.tool.offset ?? DEFAULT_TOOL_OFFSET;
      const nextScope = project.tool.scope ?? "weld";
      const nextEnv: EnvMode = project.program.envMode === "virtual" ? "virtual" : "real";

      const serverFiles = knownFiles ?? workspaceFiles;
      const hasServerSrc =
        project.source.format === "tp" && serverFiles.some((f) => f.name === project.source.filename);

      setOriginalReal(cloneProgram(cleanReal));
      setRealProgram(cleanReal);
      setSourceMode(hasServerSrc ? "server" : "local");
      setSourceName(project.source.filename);
      setSourceBase64(project.source.tpBase64 ?? null);
      setActiveCcmName(ccmFilename);

      setSelectedProfileId(project.tool.selectedProfileId ?? "");
      setToolOffsetState(nextOffset);
      setToolScopeState(nextScope);
      setCustomToolPointIds(initCustom);
      setRealHistory({ past: [], future: [] });
      setVirtHistory({ past: [], future: [] });

      if (nextEnv === "virtual") {
        setVirtualProgram(deriveVirtualProgram(cleanReal, nextOffset, nextScope, initCustom));
        setEnvMode("virtual");
      } else {
        setVirtualProgram(null);
        setEnvMode("real");
      }

      const datums =
        Array.isArray(project.virtualObjects) && project.virtualObjects.length > 0
          ? project.virtualObjects
          : extractAutoWeldDatums(cleanReal);
      setVirtualDatums(datums);
      setSelectedDatumId(datums[0]?.id ?? null);

      setWorkpieceConfig(project.workpiece?.config ?? null);
      setWorkpieceBuffer(
        project.workpiece?.embeddedBase64 ? base64ToArrayBuffer(project.workpiece.embeddedBase64) : null
      );

      if (project.viewport) {
        setProjectionMode(project.viewport.projectionMode ?? "ortho");
        setShowTorch(project.viewport.showTorch ?? true);
        setShowLabels(project.viewport.showLabels ?? true);
        setShowGrid(project.viewport.showGrid ?? true);
        setShowShadow(project.viewport.showShadow ?? true);
        setShowVirtualObjects(project.viewport.showVirtualObjects ?? true);
        setPlaybackRate(project.viewport.playbackRate ?? 1);
        setLoopPlayback(project.viewport.loopPlayback ?? false);
      }

      const firstLine = cleanReal.lines[0]?.lineNumber ?? 1;
      const firstMotion = cleanReal.lines.find((l) => l.kind === "motion" && l.posType === "P" && l.posIndex);
      setActiveLineNumber(firstLine);
      setSelectedPosId(firstMotion?.posIndex ?? firstCartesianPosId(cleanReal));
      setCurrentTime(0);
      setPlaying(false);
      setSeekSeq((s) => s + 1);
      setCameraFocusRequest((prev) => ({ mode: "all", seq: prev.seq + 1 }));
    },
    [workspaceFiles]
  );

  const didInitRef = useRef<boolean>(false);
  const initProgramRef = useRef(initializeProgramState);
  initProgramRef.current = initializeProgramState;
  const applyCcmRef = useRef(applyCcmProject);
  applyCcmRef.current = applyCcmProject;

  const refreshFiles = useCallback(async () => {
    const files = await listWorkspaceFiles();
    setWorkspaceFiles(files);
    return files;
  }, []);

  const openWorkspaceFile = useCallback(
    async (name: string) => {
      setBusy(true);
      setStatusMessage({ text: "", isError: false });
      try {
        const res = await loadWorkspaceFile(name);
        if (res.format === "ccm" && res.project) {
          applyCcmProject(res.project, name);
        } else {
          const prog = res.format === "ls" ? parseLsText(res.text || "") : res.program!;
          initializeProgramState(prog, name, "server", res.rawBase64 ?? null, false);
        }
      } catch (err) {
        setStatusMessage({ text: (err as Error).message, isError: true });
      } finally {
        setBusy(false);
      }
    },
    [applyCcmProject, initializeProgramState]
  );

  const openLocalProgramFile = useCallback(
    async (file: File) => {
      setBusy(true);
      setStatusMessage({ text: "", isError: false });
      try {
        if (/\.ccm$/i.test(file.name)) {
          const text = await file.text();
          const parsed = JSON.parse(text) as CcmProjectFile;
          if (parsed.format !== "cellcam-project" || parsed.version !== 1 || !parsed.program?.realProgram) {
            throw new Error(t("msg.invalidCcm"));
          }
          applyCcmProject(parsed, file.name);
        } else if (/\.ls$/i.test(file.name)) {
          const text = await file.text();
          initializeProgramState(parseLsText(text), file.name, "local", null, false);
        } else {
          const buf = await file.arrayBuffer();
          const b64 = bytesToBase64(new Uint8Array(buf));
          const prog = await parseTpBytesOnServer(file.name, b64);
          initializeProgramState(prog, file.name, "local", b64, false);
        }
      } catch (err) {
        setStatusMessage({ text: (err as Error).message, isError: true });
      } finally {
        setBusy(false);
      }
    },
    [applyCcmProject, initializeProgramState]
  );

  useEffect(() => {
    if (didInitRef.current) return;
    didInitRef.current = true;
    let mounted = true;
    (async () => {
      try {
        const [files, profs] = await Promise.all([listWorkspaceFiles(), listToolProfiles()]);
        if (!mounted) return;
        setWorkspaceFiles(files);
        setToolProfiles(profs);
        const firstTp = files.find((f) => f.format === "tp") || files[0];
        if (firstTp) {
          const res = await loadWorkspaceFile(firstTp.name);
          if (!mounted) return;
          if (res.format === "ccm" && res.project) {
            applyCcmRef.current(res.project, firstTp.name, files);
          } else {
            const prog = res.format === "ls" ? parseLsText(res.text || "") : res.program!;
            initProgramRef.current(prog, firstTp.name, "server", res.rawBase64 ?? null, false);
          }
        }
      } catch (err) {
        if (mounted) setStatusMessage({ text: (err as Error).message, isError: true });
      }
    })();
    return () => {
      mounted = false;
    };
  }, []);

  const mutateActiveProgram = useCallback(
    (mutator: (draft: TpProgram) => void, pushHistory = true) => {
      if (!activeProgram) return;
      const prevSnap = cloneProgram(activeProgram);
      const next = cloneProgram(activeProgram);
      mutator(next);
      if (pushHistory) {
        setActiveHistory((h) => ({
          past: [...h.past.slice(-(SIM_CONSTANTS.MAX_UNDO_HISTORY - 1)), prevSnap],
          future: [],
        }));
      }
      setActiveProgram(next);
    },
    [activeProgram, setActiveHistory, setActiveProgram]
  );

  const undo = useCallback(() => {
    if (!activeProgram || activeHistory.past.length === 0) return;
    const previous = activeHistory.past[activeHistory.past.length - 1];
    setActiveHistory((h) => ({
      past: h.past.slice(0, -1),
      future: [cloneProgram(activeProgram), ...h.future],
    }));
    setActiveProgram(previous);
  }, [activeHistory.past, activeProgram, setActiveHistory, setActiveProgram]);

  const redo = useCallback(() => {
    if (!activeProgram || activeHistory.future.length === 0) return;
    const next = activeHistory.future[0];
    setActiveHistory((h) => ({
      past: [...h.past, cloneProgram(activeProgram)],
      future: h.future.slice(1),
    }));
    setActiveProgram(next);
  }, [activeHistory.future, activeProgram, setActiveHistory, setActiveProgram]);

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
      const t = Math.max(0, Math.min(trajectory.totalDuration, timeSec));
      setCurrentTime(t);
      setSeekSeq((s) => s + 1);
      const pose = evaluateAtTime(trajectory, t);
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
      mutateActiveProgram((draft) => {
        const line = draft.lines.find((l) => l.lineNumber === lineNumber);
        if (!line) return;
        Object.assign(line, patch);
        if (line.kind === "motion") {
          line.text = formatMotionLineText(line);
        } else if (line.kind === "remark") {
          const prefix = line.commented ? "//" : "";
          line.text = `${prefix}!${line.remarkText ?? ""}`;
        } else if (line.kind === "call") {
          const prefix = line.commented ? "//" : "";
          line.text = `${prefix}CALL ${line.callTarget ?? ""}`;
        } else if (line.kind === "wait" && line.waitSec !== undefined) {
          const prefix = line.commented ? "//" : "";
          line.text = `${prefix}WAIT   ${line.waitSec.toFixed(2)}(sec)`;
        }
      });
    },
    [mutateActiveProgram]
  );

  const insertLine = useCallback(
    (kind: NewLineKind) => {
      if (!activeProgram) return;
      let createdLineNum = 1;
      mutateActiveProgram((draft) => {
        const afterIdx = draft.lines.findIndex((l) => l.lineNumber === activeLineNumber);
        const insertAt = afterIdx === -1 ? draft.lines.length : afterIdx + 1;
        const posId = selectedPosId && draft.positions[String(selectedPosId)] ? selectedPosId : firstCartesianPosId(draft);
        let newLine: TpLine;

        if (kind === "motion") {
          newLine = {
            lineNumber: insertAt + 1,
            origLineNumber: null,
            kind: "motion",
            commented: false,
            motionType: "L",
            posType: "P",
            posIndex: posId,
            speed: 100,
            speedUnit: "mm/sec",
            termType: "FINE",
            termValue: 0,
            weldAction: null,
            weldParams: null,
            text: "",
          };
          newLine.text = formatMotionLineText(newLine);
        } else if (kind === "remark") {
          newLine = { lineNumber: insertAt + 1, origLineNumber: null, kind: "remark", commented: false, remarkText: "COMMENT", text: "!COMMENT" };
        } else if (kind === "call") {
          newLine = { lineNumber: insertAt + 1, origLineNumber: null, kind: "call", commented: false, callTarget: "HOME", text: "CALL HOME" };
        } else if (kind === "wait") {
          newLine = { lineNumber: insertAt + 1, origLineNumber: null, kind: "wait", commented: false, waitSec: 1.0, text: "WAIT   1.00(sec)" };
        } else {
          newLine = { lineNumber: insertAt + 1, origLineNumber: null, kind: "blank", commented: false, text: "" };
        }

        draft.lines.splice(insertAt, 0, newLine);
        draft.lines = renumberLines(draft.lines);
        createdLineNum = insertAt + 1;
      });
      setActiveLineNumber(createdLineNum);
    },
    [activeLineNumber, activeProgram, mutateActiveProgram, selectedPosId]
  );

  const duplicateLine = useCallback(
    (lineNumber: number) => {
      if (!activeProgram) return;
      let targetLn = lineNumber;
      mutateActiveProgram((draft) => {
        const idx = draft.lines.findIndex((l) => l.lineNumber === lineNumber);
        if (idx === -1) return;
        const copy = cloneProgram({ header: draft.header, lines: [draft.lines[idx]], positions: {}, warnings: [] }).lines[0];
        draft.lines.splice(idx + 1, 0, copy);
        draft.lines = renumberLines(draft.lines);
        targetLn = idx + 2;
      });
      setActiveLineNumber(targetLn);
    },
    [activeProgram, mutateActiveProgram]
  );

  const deleteLine = useCallback(
    (lineNumber: number) => {
      if (!activeProgram || activeProgram.lines.length <= 1) return;
      let nextActive = 1;
      mutateActiveProgram((draft) => {
        const idx = draft.lines.findIndex((l) => l.lineNumber === lineNumber);
        if (idx === -1) return;
        draft.lines.splice(idx, 1);
        draft.lines = renumberLines(draft.lines);
        nextActive = draft.lines[Math.min(idx, draft.lines.length - 1)].lineNumber;
      });
      setActiveLineNumber(nextActive);
    },
    [activeProgram, mutateActiveProgram]
  );

  const moveLine = useCallback(
    (lineNumber: number, delta: -1 | 1) => {
      if (!activeProgram) return;
      let movedLn = lineNumber;
      mutateActiveProgram((draft) => {
        const idx = draft.lines.findIndex((l) => l.lineNumber === lineNumber);
        const nextIdx = idx + delta;
        if (idx === -1 || nextIdx < 0 || nextIdx >= draft.lines.length) return;
        const [item] = draft.lines.splice(idx, 1);
        draft.lines.splice(nextIdx, 0, item);
        draft.lines = renumberLines(draft.lines);
        movedLn = nextIdx + 1;
      });
      setActiveLineNumber(movedLn);
    },
    [activeProgram, mutateActiveProgram]
  );

  const toggleCommentLine = useCallback(
    (lineNumber: number) => {
      mutateActiveProgram((draft) => {
        const line = draft.lines.find((l) => l.lineNumber === lineNumber);
        if (!line || line.kind === "blank") return;
        line.commented = !line.commented;
        if (line.kind === "motion") {
          line.text = formatMotionLineText(line);
        } else {
          line.text = line.commented
            ? `//${line.text.replace(/^\/\//, "")}`
            : line.text.replace(/^\/\//, "");
        }
      });
    },
    [mutateActiveProgram]
  );

  const updatePosition = useCallback(
    (posId: number, patch: Partial<TpCartesianPosition>, pushHistory = true) => {
      mutateActiveProgram((draft) => {
        const pos = draft.positions[String(posId)];
        if (!pos || pos.kind !== "cartesian") return;
        Object.assign(pos, patch);
      }, pushHistory);
    },
    [mutateActiveProgram]
  );

  const beginGizmoDrag = useCallback(() => {
    if (!activeProgram || dragUndoPushedRef.current) return;
    const snap = cloneProgram(activeProgram);
    setActiveHistory((h) => ({
      past: [...h.past.slice(-(SIM_CONSTANTS.MAX_UNDO_HISTORY - 1)), snap],
      future: [],
    }));
    dragUndoPushedRef.current = true;
  }, [activeProgram, setActiveHistory]);

  const endGizmoDrag = useCallback(() => {
    dragUndoPushedRef.current = false;
  }, []);

  const addOrClonePosition = useCallback(
    (sourcePosId: number | null) => {
      if (!activeProgram) return null;
      let newId = 1;
      mutateActiveProgram((draft) => {
        newId = nextFreePosId(draft);
        const refPos = sourcePosId ? draft.positions[String(sourcePosId)] : null;
        const base: TpCartesianPosition =
          refPos && refPos.kind === "cartesian"
            ? { ...refPos, id: newId, z: refPos.z + 10 }
            : {
                id: newId,
                kind: "cartesian",
                group: 1,
                uf: 1,
                ut: 1,
                x: 0,
                y: 0,
                z: 0,
                w: 0,
                p: 0,
                r: 0,
                turns: [0, 0, 0],
                configByte: 0x31,
                extAxisDeg: null,
              };
        draft.positions[String(newId)] = base;
        const line = draft.lines.find((l) => l.lineNumber === activeLineNumber);
        if (line?.kind === "motion") {
          line.posType = "P";
          line.posIndex = newId;
          line.text = formatMotionLineText(line);
        }
      });
      setSelectedPosId(newId);
      return newId;
    },
    [activeLineNumber, activeProgram, mutateActiveProgram]
  );

  const switchEnvironment = useCallback(
    (mode: EnvMode) => {
      if (!realProgram || mode === envMode) return;
      if (mode === "virtual") {
        setVirtualProgram(deriveVirtualProgram(realProgram, toolOffset, toolScope, customToolPointIds));
        setVirtHistory({ past: [], future: [] });
        setEnvMode("virtual");
      } else {
        setEnvMode("real");
      }
      setPlaying(false);
    },
    [customToolPointIds, envMode, realProgram, toolOffset, toolScope]
  );

  const updateToolOffset = useCallback(
    (patch: Partial<ToolOffset>) => {
      const next = { ...toolOffset, ...patch };
      setToolOffsetState(next);
      if (envMode === "virtual" && realProgram) {
        setVirtualProgram(deriveVirtualProgram(realProgram, next, toolScope, customToolPointIds));
      }
    },
    [customToolPointIds, envMode, realProgram, toolOffset, toolScope]
  );

  const updateToolScope = useCallback(
    (scope: ToolScope) => {
      setToolScopeState(scope);
      if (envMode === "virtual" && realProgram) {
        setVirtualProgram(deriveVirtualProgram(realProgram, toolOffset, scope, customToolPointIds));
      }
    },
    [customToolPointIds, envMode, realProgram, toolOffset]
  );

  const toggleCustomPoint = useCallback(
    (posId: number, checked: boolean) => {
      const nextCustom = { ...customToolPointIds, [posId]: checked };
      setCustomToolPointIds(nextCustom);
      if (envMode === "virtual" && realProgram) {
        setVirtualProgram(deriveVirtualProgram(realProgram, toolOffset, toolScope, nextCustom));
      }
    },
    [customToolPointIds, envMode, realProgram, toolOffset, toolScope]
  );

  const selectToolProfile = useCallback(
    (profileId: string) => {
      setSelectedProfileId(profileId);
      const prof = toolProfiles.find((p) => p.id === profileId);
      if (!prof) return;
      const nextOff: ToolOffset = {
        frame: prof.frame,
        dx: prof.dx,
        dy: prof.dy,
        dz: prof.dz,
        dw: prof.dw,
        dp: prof.dp,
        dr: prof.dr,
      };
      const nextScope = prof.scope ?? toolScope;
      setToolOffsetState(nextOff);
      setToolScopeState(nextScope);
      if (envMode === "virtual" && realProgram) {
        setVirtualProgram(deriveVirtualProgram(realProgram, nextOff, nextScope, customToolPointIds));
      }
    },
    [customToolPointIds, envMode, realProgram, toolProfiles, toolScope]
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
      setStatusMessage({ text: "", isError: false });
      try {
        const profs = await deleteToolProfileOnServer(id);
        setToolProfiles(profs);
        setSelectedProfileId("");
        setStatusMessage({ text: t("msg.profileDeleted"), isError: false });
      } catch (err) {
        setStatusMessage({ text: (err as Error).message, isError: true });
      }
    },
    [t]
  );

  const revertAllEdits = useCallback(() => {
    if (!originalReal) return;
    if (envMode === "virtual" && realProgram) {
      setVirtualProgram(deriveVirtualProgram(realProgram, toolOffset, toolScope, customToolPointIds));
      setVirtHistory({ past: [], future: [] });
      setStatusMessage({ text: t("msg.virtualReset"), isError: false });
    } else {
      setRealProgram(cloneProgram(originalReal));
      setRealHistory({ past: [], future: [] });
      setStatusMessage({ text: t("msg.editsReverted"), isError: false });
    }
  }, [customToolPointIds, envMode, originalReal, realProgram, t, toolOffset, toolScope]);

  const saveTp = useCallback(
    async (targetName: string, overwrite: boolean) => {
      if (!activeProgram) return;
      const cleanTarget = /\.tp$/i.test(targetName.trim()) ? targetName.trim() : `${targetName.trim()}.TP`;
      setBusy(true);
      setStatusMessage({
        text: envMode === "virtual" ? t("msg.compilingRealTp") : t("msg.saving"),
        isError: false,
      });

      try {
        const positionsPayload: Record<string, unknown> = {};
        const selectedIds = resolveScopePointIds(activeProgram, toolScope, customToolPointIds);
        const applyErrorBack = envMode === "virtual" && hasNonZeroOffset(toolOffset);

        for (const key of Object.keys(activeProgram.positions)) {
          const pos = activeProgram.positions[key];
          if (!pos || pos.kind !== "cartesian") continue;
          if (applyErrorBack && selectedIds.has(pos.id)) {
            positionsPayload[key] = {
              ...transformPoseWithOffset(pos, toolOffset, toolOffset.frame, 1),
              turns: pos.turns,
            };
          } else {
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
        }

        const res = await saveTpOnServer({
          sourceName: sourceMode === "server" && /\.tp$/i.test(sourceName) ? sourceName : undefined,
          sourceBase64: sourceBase64 || undefined,
          targetName: cleanTarget,
          overwrite,
          edits: {
            programLines: activeProgram.lines,
            positions: positionsPayload,
          },
        });

        await refreshFiles();
        initializeProgramState(res.program, res.filename, "server", null, true);
        setStatusMessage({
          text: t(envMode === "virtual" ? "msg.compiledRealTp" : "msg.savedFile", {
            name: res.filename,
            size: res.size,
          }),
          isError: false,
        });
      } catch (err) {
        setStatusMessage({ text: (err as Error).message, isError: true });
      } finally {
        setBusy(false);
      }
    },
    [
      activeProgram,
      customToolPointIds,
      envMode,
      initializeProgramState,
      refreshFiles,
      sourceBase64,
      sourceMode,
      sourceName,
      t,
      toolOffset,
      toolScope,
    ]
  );

  const downloadLs = useCallback(() => {
    if (!activeProgram) return;
    const lsText = exportProgramToLs(activeProgram);
    const blob = new Blob([lsText], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${activeProgram.header.name || "PROGRAM"}.LS`;
    a.click();
    URL.revokeObjectURL(url);
  }, [activeProgram]);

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
    const autos = extractAutoWeldDatums(activeProgram, t("datum.autoPrefix"));
    setVirtualDatums((prev) => {
      const manuals = prev.filter((d) => d.source === "manual");
      return [...autos, ...manuals];
    });
    if (autos.length > 0) setSelectedDatumId(autos[0].id);
  }, [activeProgram, t]);

  const createManualDatum = useCallback(
    (name: string, pointIds: number[], centerMode: VirtualCenterMode) => {
      const cleanName = name.trim() || `${t("datum.manualPrefix")} ${virtualDatums.length + 1}`;
      const id = `manual-${Date.now()}`;
      const color = DATUM_CONSTANTS.DEFAULT_COLORS[virtualDatums.length % DATUM_CONSTANTS.DEFAULT_COLORS.length];
      const next: VirtualWeldDatum = {
        id,
        name: cleanName,
        source: "manual",
        pointIds: [...pointIds],
        centerMode,
        visible: true,
        showPlane: true,
        showCenter: true,
        showCircle: true,
        planeScale: DATUM_CONSTANTS.DEFAULT_PLANE_SCALE,
        color,
      };
      setVirtualDatums((prev) => [...prev, next]);
      setSelectedDatumId(id);
    },
    [t, virtualDatums.length]
  );

  const updateDatum = useCallback((id: string, patch: Partial<VirtualWeldDatum>) => {
    setVirtualDatums((prev) => prev.map((d) => (d.id === id ? { ...d, ...patch } : d)));
  }, []);

  const deleteDatum = useCallback((id: string) => {
    setVirtualDatums((prev) => {
      const remaining = prev.filter((d) => d.id !== id);
      setSelectedDatumId((curr) => (curr === id ? remaining[0]?.id ?? null : curr));
      return remaining;
    });
  }, []);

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
      if (!realProgram) return;
      let target = datumId
        ? virtualDatums.find((d) => d.id === datumId)
        : virtualDatums.find((d) => d.id === selectedDatumId) ?? virtualDatums[0];
      if (!target) {
        target = extractAutoWeldDatums(realProgram, t("datum.autoPrefix"))[0];
      }
      if (!target) {
        setStatusMessage({ text: t("msg.noWeldCenter"), isError: true });
        return;
      }

      const realEval = evaluateWeldDatum(target, realProgram);
      if (!realEval.valid) {
        setStatusMessage({ text: t("msg.noWeldCenter"), isError: true });
        return;
      }

      const nextOffset: ToolOffset = {
        frame: "user",
        dx: Number(realEval.center.x.toFixed(4)),
        dy: Number(realEval.center.y.toFixed(4)),
        dz: Number(realEval.center.z.toFixed(4)),
        dw: 0,
        dp: 0,
        dr: 0,
      };
      const nextScope: ToolScope = "weld";
      const stem = (realProgram.header.name || sourceName.replace(/\.[^.]+$/, "") || "Program").trim();
      const basePart =
        virtualDatums.length > 1
          ? `${stem}_${target.name}_${t("tool.centerProfileSuffix")}`
          : `${stem}_${t("tool.centerProfileSuffix")}`;
      const profileName = basePart.slice(0, 64);

      setBusy(true);
      setStatusMessage({ text: "", isError: false });
      try {
        const profs = await saveToolProfileOnServer({
          name: profileName,
          scope: nextScope,
          ...nextOffset,
        });
        setToolProfiles(profs);
        const saved = profs.find((p) => p.name === profileName);
        if (saved) setSelectedProfileId(saved.id);

        setToolOffsetState(nextOffset);
        setToolScopeState(nextScope);
        setVirtualProgram(deriveVirtualProgram(realProgram, nextOffset, nextScope, customToolPointIds));
        setVirtHistory({ past: [], future: [] });
        setEnvMode("virtual");
        setPlaying(false);
        setCameraFocusRequest((prev) => ({ mode: "weld", seq: prev.seq + 1 }));
        setStatusMessage({
          text: t("msg.weldCentered", {
            name: profileName,
            x: nextOffset.dx.toFixed(2),
            y: nextOffset.dy.toFixed(2),
            z: nextOffset.dz.toFixed(2),
          }),
          isError: false,
        });
      } catch (err) {
        setStatusMessage({ text: (err as Error).message, isError: true });
      } finally {
        setBusy(false);
      }
    },
    [customToolPointIds, realProgram, selectedDatumId, sourceName, t, virtualDatums]
  );

  const applyDatumOrientation = useCallback(
    (datumId: string, target: "selected" | "all", params: TorchOrientationParams) => {
      const ev = evaluatedDatums.find((e) => e.datum.id === datumId);
      if (!ev || !ev.valid || !activeProgram) return;

      const candidateIds = target === "selected" ? (selectedPosId ? [selectedPosId] : []) : ev.datum.pointIds;
      const validIds = candidateIds.filter((pid) => {
        const pos = activeProgram.positions[String(pid)];
        return Boolean(pos && pos.kind === "cartesian");
      });
      if (validIds.length === 0) return;

      mutateActiveProgram((draft) => {
        for (const pid of validIds) {
          const pos = draft.positions[String(pid)];
          if (!pos || pos.kind !== "cartesian") continue;
          const angles = computeTorchAnglesForDatum(pos, ev, params);
          pos.w = angles.w;
          pos.p = angles.p;
          pos.r = angles.r;
        }
      }, true);
      setStatusMessage({ text: t("msg.orientationApplied", { count: validIds.length }), isError: false });
    },
    [activeProgram, evaluatedDatums, mutateActiveProgram, selectedPosId, t]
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
          envMode,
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
          playbackRate,
          loopPlayback,
        },
      };
    },
    [
      activeProgram,
      customToolPointIds,
      envMode,
      loopPlayback,
      playbackRate,
      projectionMode,
      realProgram,
      selectedProfileId,
      showGrid,
      showLabels,
      showShadow,
      showTorch,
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

  const saveCcmProject = useCallback(
    async (targetName: string, overwrite: boolean, embedWorkpiece: boolean) => {
      const project = buildCcmProject(embedWorkpiece);
      if (!project) return;
      const cleanTarget = /\.ccm$/i.test(targetName.trim()) ? targetName.trim() : `${targetName.trim()}.ccm`;
      setBusy(true);
      setStatusMessage({ text: t("msg.savingCcm"), isError: false });
      try {
        const res = await saveCcmOnServer({ targetName: cleanTarget, overwrite, project });
        await refreshFiles();
        setActiveCcmName(res.filename);
        setStatusMessage({ text: t("msg.savedCcm", { name: res.filename, size: res.size }), isError: false });
      } catch (err) {
        setStatusMessage({ text: (err as Error).message, isError: true });
      } finally {
        setBusy(false);
      }
    },
    [buildCcmProject, refreshFiles, t]
  );

  const downloadCcmProject = useCallback(
    (targetName: string, embedWorkpiece: boolean) => {
      const project = buildCcmProject(embedWorkpiece);
      if (!project) return;
      const cleanTarget = /\.ccm$/i.test(targetName.trim()) ? targetName.trim() : `${targetName.trim()}.ccm`;
      const jsonText = JSON.stringify(project, null, 2);
      const blob = new Blob([jsonText], { type: "application/json;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = cleanTarget;
      a.click();
      URL.revokeObjectURL(url);
      setStatusMessage({ text: t("msg.downloadedCcm", { name: cleanTarget }), isError: false });
    },
    [buildCcmProject, t]
  );

  return {
    workspaceFiles,
    sourceMode,
    sourceName,
    sourceBase64,
    activeProgram,
    activeCcmName,
    envMode,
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
    showShadow,
    showLabels,
    showGrid,
    showVirtualObjects,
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
    canUndo: activeHistory.past.length > 0,
    canRedo: activeHistory.future.length > 0,
    dirtyCount: activeHistory.past.length,
    setInspectorTab,
    setGizmoMode,
    setProjectionMode,
    setShowTorch,
    setShowShadow,
    setShowLabels,
    setShowGrid,
    setShowVirtualObjects,
    setSelectedDatumId,
    setPlaying,
    setLoopPlayback,
    setCurrentTime,
    setPlaybackRate,
    setSelectedPosId,
    refreshFiles,
    openWorkspaceFile,
    openLocalProgramFile,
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
    beginGizmoDrag,
    endGizmoDrag,
    addOrClonePosition,
    switchEnvironment,
    updateToolOffset,
    updateToolScope,
    toggleCustomPoint,
    selectToolProfile,
    saveToolProfile,
    deleteToolProfile,
    revertAllEdits,
    saveTp,
    saveCcmProject,
    downloadCcmProject,
    downloadLs,
    loadWorkpieceFile,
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
