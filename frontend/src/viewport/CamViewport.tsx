import React, { useCallback, useEffect, useRef } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { TransformControls } from "three/examples/jsm/controls/TransformControls.js";
import { CAMERA_PRESET_DIRS, SIM_CONSTANTS, VIEWPORT_CONSTANTS } from "../config/constants";
import { normalizeAngleDeg } from "../core/kinematics";
import { evaluateAtTime } from "../core/trajectory";
import { resolvePoseReferenceDatum } from "../core/weldGeometry";
import type {
  CameraPresetKey,
  CameraStepDir,
  EvaluatedWeldDatum,
  GizmoMode,
  ProjectionMode,
  TpCartesianPosition,
  TpProgram,
  TrajectoryData,
  Vec3,
  WorkpieceConfig,
} from "../types/fanuc";
import { buildDatumScene, type BuiltDatumScene } from "./datumBuilder";
import { buildPathScene, type BuiltPathScene, type ShadowDataInput } from "./pathBuilder";
import { buildAxisTriad } from "./axisTriadBuilder";
import { buildMillCutter, type MillCutterRig } from "./millCutterBuilder";
import { buildWeldingTorch, type TorchRig } from "./torchBuilder";
import { ViewCube } from "./ViewCube";
import { buildWeldAngleOverlay, type WeldAngleOverlay } from "./weldAngleBuilder";
import { createWorkpieceFromBuffer, type LoadedWorkpiece } from "./workpieceLoader";

interface CamViewportProps {
  program: TpProgram | null;
  trajectory: TrajectoryData;
  shadowData: ShadowDataInput | null;
  evaluatedDatums: EvaluatedWeldDatum[];
  selectedDatumId: string | null;
  showVirtualObjects: boolean;
  currentTime: number;
  seekSeq: number;
  playing: boolean;
  loopPlayback: boolean;
  playbackRate: number;
  projectionMode: ProjectionMode;
  showTorch: boolean;
  showCutter: boolean;
  millLabels: boolean;
  showLabels: boolean;
  showGrid: boolean;
  showPushAngle: boolean;
  showTorchAngle: boolean;
  gizmoMode: GizmoMode;
  selectedPosId: number | null;
  activeLineNumber: number;
  cameraFocusRequest: {
    mode: "all" | "weld" | "preset" | "step" | "plane";
    preset?: CameraPresetKey;
    stepDir?: CameraStepDir;
    planeCenter?: Vec3;
    planeNormal?: Vec3;
    planeSpan?: number;
    seq: number;
  };
  workpieceBuffer: ArrayBuffer | null;
  workpieceConfig: WorkpieceConfig | null;
  onTimeAdvance: (nextTime: number, stopPlaying: boolean, lineNumber: number | null) => void;
  onSelectPos: (posId: number) => void;
  onGizmoDragStart: () => void;
  onGizmoDragChange: (posId: number, patch: Partial<TpCartesianPosition>) => void;
  onGizmoDragEnd: () => void;
  onSelectCameraPreset: (preset: CameraPresetKey) => void;
  onStepCameraView: (dir: CameraStepDir) => void;
  onFitAll: () => void;
  onToggleProjection: () => void;
}

function computePointsSpan(points: { x: number; y: number; z: number }[]): { center: THREE.Vector3; span: number } {
  if (points.length === 0) {
    return { center: new THREE.Vector3(0, 0, 0), span: 600 };
  }
  const box = new THREE.Box3();
  for (const p of points) {
    box.expandByPoint(new THREE.Vector3(p.x, p.y, p.z));
  }
  const size = new THREE.Vector3();
  const center = new THREE.Vector3();
  box.getSize(size);
  box.getCenter(center);
  const span = Math.max(SIM_CONSTANTS.MIN_BOUND_SPAN_MM, size.x, size.y, size.z);
  return { center, span };
}

function createStudioBackgroundTexture(): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = 2;
  canvas.height = 256;
  const ctx = canvas.getContext("2d")!;
  const grad = ctx.createLinearGradient(0, 0, 0, 256);
  grad.addColorStop(0, VIEWPORT_CONSTANTS.COLORS.BG_TOP);
  grad.addColorStop(1, VIEWPORT_CONSTANTS.COLORS.BG_BOTTOM);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 2, 256);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function buildCadGrid(): { group: THREE.Group; dispose: () => void } {
  const group = new THREE.Group();
  const extent = VIEWPORT_CONSTANTS.GRID_EXTENT_MM;
  const minorStep = VIEWPORT_CONSTANTS.GRID_MINOR_STEP_MM;
  const majorStep = VIEWPORT_CONSTANTS.GRID_MAJOR_STEP_MM;

  const minorVerts: number[] = [];
  const majorVerts: number[] = [];

  for (let v = -extent; v <= extent; v += minorStep) {
    if (v === 0) continue;
    const target = v % majorStep === 0 ? majorVerts : minorVerts;
    target.push(-extent, v, 0, extent, v, 0);
    target.push(v, -extent, 0, v, extent, 0);
  }

  const geos: THREE.BufferGeometry[] = [];
  const mats: THREE.Material[] = [];

  const addSegments = (verts: number[], color: number, opacity: number) => {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute(verts, 3));
    const mat = new THREE.LineBasicMaterial({ color, transparent: opacity < 1, opacity });
    geos.push(geo);
    mats.push(mat);
    group.add(new THREE.LineSegments(geo, mat));
  };

  addSegments(minorVerts, VIEWPORT_CONSTANTS.COLORS.GRID_MINOR, 0.55);
  addSegments(majorVerts, VIEWPORT_CONSTANTS.COLORS.GRID_MAJOR, 0.85);
  addSegments([-extent, 0, 0, extent, 0, 0], VIEWPORT_CONSTANTS.COLORS.AXIS_X, 0.72);
  addSegments([0, -extent, 0, 0, extent, 0], VIEWPORT_CONSTANTS.COLORS.AXIS_Y, 0.72);
  addSegments([0, 0, 0, 0, 0, VIEWPORT_CONSTANTS.AXIS_HELPER_MM], VIEWPORT_CONSTANTS.COLORS.AXIS_Z, 0.85);

  return {
    group,
    dispose() {
      geos.forEach((g) => g.dispose());
      mats.forEach((m) => m.dispose());
    },
  };
}

function updateOrthoFrustum(camera: THREE.OrthographicCamera, halfHeight: number, aspect: number): void {
  camera.left = -halfHeight * aspect;
  camera.right = halfHeight * aspect;
  camera.top = halfHeight;
  camera.bottom = -halfHeight;
  camera.updateProjectionMatrix();
}

export const CamViewport: React.FC<CamViewportProps> = ({
  program,
  trajectory,
  shadowData,
  evaluatedDatums,
  selectedDatumId,
  showVirtualObjects,
  currentTime,
  seekSeq,
  playing,
  loopPlayback,
  playbackRate,
  projectionMode,
  showTorch,
  showCutter,
  millLabels,
  showLabels,
  showGrid,
  showPushAngle,
  showTorchAngle,
  gizmoMode,
  selectedPosId,
  activeLineNumber,
  cameraFocusRequest,
  workpieceBuffer,
  workpieceConfig,
  onTimeAdvance,
  onSelectPos,
  onGizmoDragStart,
  onGizmoDragChange,
  onGizmoDragEnd,
  onSelectCameraPreset,
  onStepCameraView,
  onFitAll,
  onToggleProjection,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const viewCubeRef = useRef<HTMLDivElement | null>(null);
  const sceneRef = useRef<THREE.Scene | null>(null);
  const orthoCamRef = useRef<THREE.OrthographicCamera | null>(null);
  const perspCamRef = useRef<THREE.PerspectiveCamera | null>(null);
  const activeCamRef = useRef<THREE.Camera | null>(null);
  const orbitRef = useRef<OrbitControls | null>(null);
  const transformRef = useRef<TransformControls | null>(null);
  const gizmoProxyRef = useRef<THREE.Object3D | null>(null);
  const torchRef = useRef<TorchRig | null>(null);
  const cutterRef = useRef<MillCutterRig | null>(null);
  const pathSceneRef = useRef<BuiltPathScene | null>(null);
  const datumSceneRef = useRef<BuiltDatumScene | null>(null);
  const angleOverlayRef = useRef<WeldAngleOverlay | null>(null);
  const workpieceRef = useRef<LoadedWorkpiece | null>(null);
  const cadGridRef = useRef<{ group: THREE.Group; dispose: () => void } | null>(null);

  const orthoHalfHeightRef = useRef<number>(360);
  const spanRef = useRef<number>(600);
  const gizmoDraggingRef = useRef<boolean>(false);

  const latestPropsRef = useRef({
    trajectory,
    evaluatedDatums,
    selectedDatumId,
    currentTime,
    seekSeq,
    playing,
    loopPlayback,
    playbackRate,
    projectionMode,
    showTorch,
    showCutter,
    showPushAngle,
    showTorchAngle,
    selectedPosId,
    activeLineNumber,
    onTimeAdvance,
    onSelectPos,
    onGizmoDragStart,
    onGizmoDragChange,
    onGizmoDragEnd,
  });
  latestPropsRef.current = {
    trajectory,
    evaluatedDatums,
    selectedDatumId,
    currentTime,
    seekSeq,
    playing,
    loopPlayback,
    playbackRate,
    projectionMode,
    showTorch,
    showCutter,
    showPushAngle,
    showTorchAngle,
    selectedPosId,
    activeLineNumber,
    onTimeAdvance,
    onSelectPos,
    onGizmoDragStart,
    onGizmoDragChange,
    onGizmoDragEnd,
  };

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const scene = new THREE.Scene();
    const bgTex = createStudioBackgroundTexture();
    scene.background = bgTex;
    sceneRef.current = scene;

    const aspect = Math.max(1, container.clientWidth) / Math.max(1, container.clientHeight);
    const halfH = orthoHalfHeightRef.current;

    const orthoCamera = new THREE.OrthographicCamera(
      -halfH * aspect,
      halfH * aspect,
      halfH,
      -halfH,
      -VIEWPORT_CONSTANTS.ORTHO_CLIP_RANGE,
      VIEWPORT_CONSTANTS.ORTHO_CLIP_RANGE
    );
    orthoCamera.up.set(0, 0, 1);
    orthoCamera.position.set(1400, -1550, 1150);
    orthoCamRef.current = orthoCamera;

    const perspCamera = new THREE.PerspectiveCamera(
      VIEWPORT_CONSTANTS.CAMERA_FOV_DEG,
      aspect,
      VIEWPORT_CONSTANTS.CAMERA_NEAR,
      VIEWPORT_CONSTANTS.CAMERA_FAR
    );
    perspCamera.up.set(0, 0, 1);
    perspCamera.position.set(800, -900, 600);
    perspCamRef.current = perspCamera;

    const initialCam: THREE.Camera =
      latestPropsRef.current.projectionMode === "ortho" ? orthoCamera : perspCamera;
    activeCamRef.current = initialCam;

    const renderer = new THREE.WebGLRenderer({ antialias: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(container.clientWidth, container.clientHeight);
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.05;
    container.appendChild(renderer.domElement);

    const hemi = new THREE.HemisphereLight(0xdbeafe, 0x1e293b, 1.05);
    hemi.position.set(0, 0, 1500);
    scene.add(hemi);

    const keyLight = new THREE.DirectionalLight(0xffffff, 1.35);
    keyLight.position.set(900, -900, 1600);
    scene.add(keyLight);

    const rimLight = new THREE.DirectionalLight(0x93c5fd, 0.55);
    rimLight.position.set(-1000, 800, 700);
    scene.add(rimLight);

    const cadGrid = buildCadGrid();
    cadGridRef.current = cadGrid;
    scene.add(cadGrid.group);

    const worldAxes = new THREE.AxesHelper(VIEWPORT_CONSTANTS.AXIS_HELPER_MM);
    scene.add(worldAxes);

    const axisTriad = buildAxisTriad();

    const orbit = new OrbitControls(initialCam, renderer.domElement);
    orbit.enableDamping = true;
    orbit.dampingFactor = 0.09;
    orbitRef.current = orbit;

    const proxy = new THREE.Object3D();
    proxy.rotation.order = "ZYX";
    scene.add(proxy);
    gizmoProxyRef.current = proxy;

    const transform = new TransformControls(initialCam, renderer.domElement);
    transform.setSize(0.85);
    transform.enabled = false;
    const transformHelper = transform.getHelper();
    transformHelper.visible = false;
    scene.add(transformHelper);
    transformRef.current = transform;

    transform.addEventListener("dragging-changed", (event) => {
      const isDragging = Boolean(event.value);
      orbit.enabled = !isDragging;
      gizmoDraggingRef.current = isDragging;
      if (isDragging) {
        latestPropsRef.current.onGizmoDragStart();
      } else {
        latestPropsRef.current.onGizmoDragEnd();
      }
    });

    transform.addEventListener("objectChange", () => {
      const pid = latestPropsRef.current.selectedPosId;
      if (!pid || !gizmoDraggingRef.current) return;
      latestPropsRef.current.onGizmoDragChange(pid, {
        x: Number(proxy.position.x.toFixed(3)),
        y: Number(proxy.position.y.toFixed(3)),
        z: Number(proxy.position.z.toFixed(3)),
        w: Number(normalizeAngleDeg(proxy.rotation.x * SIM_CONSTANTS.RAD_TO_DEG).toFixed(3)),
        p: Number(normalizeAngleDeg(proxy.rotation.y * SIM_CONSTANTS.RAD_TO_DEG).toFixed(3)),
        r: Number(normalizeAngleDeg(proxy.rotation.z * SIM_CONSTANTS.RAD_TO_DEG).toFixed(3)),
      });
    });

    const torch = buildWeldingTorch();
    scene.add(torch.root);
    torchRef.current = torch;

    const cutter = buildMillCutter();
    cutter.root.visible = false;
    scene.add(cutter.root);
    cutterRef.current = cutter;

    const angleOverlay = buildWeldAngleOverlay();
    scene.add(angleOverlay.group);
    angleOverlayRef.current = angleOverlay;

    const raycaster = new THREE.Raycaster();
    const pointer = new THREE.Vector2();
    let downPos = { x: 0, y: 0 };

    const handlePointerDown = (e: PointerEvent) => {
      downPos = { x: e.clientX, y: e.clientY };
    };

    const handlePointerUp = (e: PointerEvent) => {
      if (e.button !== 0 || gizmoDraggingRef.current) return;
      const moved = Math.hypot(e.clientX - downPos.x, e.clientY - downPos.y);
      const cam = activeCamRef.current;
      if (moved > 5 || !pathSceneRef.current || !cam) return;

      const rect = renderer.domElement.getBoundingClientRect();
      pointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      pointer.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(pointer, cam);
      const hits = raycaster.intersectObjects(pathSceneRef.current.waypointMeshes, false);
      if (hits.length > 0) {
        const pid = hits[0].object.userData.posId as number | undefined;
        if (pid) latestPropsRef.current.onSelectPos(pid);
      }
    };

    renderer.domElement.addEventListener("pointerdown", handlePointerDown);
    renderer.domElement.addEventListener("pointerup", handlePointerUp);

    const observer = new ResizeObserver(() => {
      const w = Math.max(1, container.clientWidth);
      const h = Math.max(1, container.clientHeight);
      const asp = w / h;
      perspCamera.aspect = asp;
      perspCamera.updateProjectionMatrix();
      updateOrthoFrustum(orthoCamera, orthoHalfHeightRef.current, asp);
      renderer.setSize(w, h);
    });
    observer.observe(container);

    let rafId = 0;
    let simTime = 0;
    let lastFrameTs = 0;
    let wasPlaying = false;
    let lastSeekSeq = -1;
    let lastUiSyncTs = 0;
    let lastEmittedLine: number | null = null;
    const camRightTmp = new THREE.Vector3();
    const camUpTmp = new THREE.Vector3();
    const camBackTmp = new THREE.Vector3();

    const animate = (ts: number) => {
      rafId = requestAnimationFrame(animate);
      const state = latestPropsRef.current;

      if (state.seekSeq !== lastSeekSeq || !state.playing) {
        simTime = state.currentTime;
        lastSeekSeq = state.seekSeq;
        lastEmittedLine = state.activeLineNumber;
      }

      if (state.playing && state.trajectory.totalDuration > 0) {
        if (!wasPlaying) {
          lastFrameTs = ts;
        }
        const dt = Math.min(SIM_CONSTANTS.MAX_FRAME_DT_SEC, Math.max(0, (ts - lastFrameTs) / 1000));
        let nextTime = simTime + dt * state.playbackRate;
        let stopNow = false;

        if (nextTime >= state.trajectory.totalDuration) {
          if (state.loopPlayback) {
            nextTime = 0;
          } else {
            nextTime = state.trajectory.totalDuration;
            stopNow = true;
          }
        }

        simTime = nextTime;
        const evalPose = evaluateAtTime(state.trajectory, nextTime);
        const poseLine = evalPose?.line.lineNumber ?? null;
        if (stopNow || poseLine !== lastEmittedLine || ts - lastUiSyncTs >= SIM_CONSTANTS.PLAYBACK_UI_SYNC_MS) {
          lastUiSyncTs = ts;
          lastEmittedLine = poseLine;
          state.onTimeAdvance(nextTime, stopNow, poseLine);
        }
      }

      wasPlaying = state.playing;
      lastFrameTs = ts;

      orbit.update();
      const activeCam = activeCamRef.current ?? initialCam;
      activeCam.updateMatrixWorld();
      activeCam.matrixWorld.extractBasis(camRightTmp, camUpTmp, camBackTmp);

      const viewH = Math.max(1, container.clientHeight);
      let worldPerPx: number;
      if (activeCam === orthoCamera) {
        worldPerPx = (orthoCamera.top - orthoCamera.bottom) / (Math.max(0.001, orthoCamera.zoom) * viewH);
      } else {
        const dist = Math.max(1, perspCamera.position.distanceTo(orbit.target));
        worldPerPx =
          (2 * dist * Math.tan((VIEWPORT_CONSTANTS.CAMERA_FOV_DEG * SIM_CONSTANTS.DEG_TO_RAD) / 2)) / viewH;
      }

      const pose = evaluateAtTime(state.trajectory, simTime);
      if (pose) {
        torch.root.visible = state.showTorch;
        torch.root.position.set(pose.pos.x, pose.pos.y, pose.pos.z);
        torch.root.rotation.set(
          pose.w * SIM_CONSTANTS.DEG_TO_RAD,
          pose.p * SIM_CONSTANTS.DEG_TO_RAD,
          pose.r * SIM_CONSTANTS.DEG_TO_RAD,
          "ZYX"
        );
        cutter.root.visible = state.showCutter;
        cutter.root.position.set(pose.pos.x, pose.pos.y, pose.pos.z);
        cutter.root.rotation.set(0, 0, 0);
      } else {
        torch.root.visible = false;
        cutter.root.visible = false;
      }

      const activeWp = state.trajectory.waypoints.find((w) => w.line.lineNumber === state.activeLineNumber);
      pathSceneRef.current?.updateActiveWeld(
        pose ? pose.segmentIndex : -1,
        pose ? pose.segmentU : 0,
        state.selectedPosId,
        activeWp?.pos.id ?? null,
        worldPerPx,
        camUpTmp
      );
      datumSceneRef.current?.updateScreenScale(worldPerPx);

      const refDatum = pose
        ? resolvePoseReferenceDatum(state.evaluatedDatums, state.selectedDatumId, pose.line.posIndex)
        : null;
      angleOverlayRef.current?.update(pose, refDatum, worldPerPx, state.showTorchAngle, state.showPushAngle);

      if (viewCubeRef.current) {
        const e = activeCam.matrixWorldInverse.elements;
        viewCubeRef.current.style.transform = `matrix3d(${e[0]},${-e[1]},${e[2]},0,${-e[8]},${e[9]},${-e[10]},0,${-e[4]},${e[5]},${-e[6]},0,0,0,0,1)`;
      }

      renderer.render(scene, activeCam);

      const viewW = Math.max(1, container.clientWidth);
      const viewHpx = Math.max(1, container.clientHeight);
      const triadSize = VIEWPORT_CONSTANTS.AXIS_TRIAD_PX;
      const triadMargin = VIEWPORT_CONSTANTS.AXIS_TRIAD_MARGIN_PX;
      axisTriad.syncFromCamera(activeCam);
      renderer.autoClear = false;
      renderer.clearDepth();
      renderer.setScissorTest(true);
      renderer.setViewport(viewW - triadSize - triadMargin, triadMargin, triadSize, triadSize);
      renderer.setScissor(viewW - triadSize - triadMargin, triadMargin, triadSize, triadSize);
      renderer.render(axisTriad.scene, axisTriad.camera);
      renderer.setScissorTest(false);
      renderer.setViewport(0, 0, viewW, viewHpx);
      renderer.autoClear = true;
    };

    rafId = requestAnimationFrame(animate);

    return () => {
      cancelAnimationFrame(rafId);
      observer.disconnect();
      renderer.domElement.removeEventListener("pointerdown", handlePointerDown);
      renderer.domElement.removeEventListener("pointerup", handlePointerUp);
      transform.dispose();
      orbit.dispose();
      torch.dispose();
      cutter.dispose();
      angleOverlay.dispose();
      cadGrid.dispose();
      axisTriad.dispose();
      bgTex.dispose();
      pathSceneRef.current?.dispose();
      datumSceneRef.current?.dispose();
      workpieceRef.current?.dispose();
      renderer.dispose();
      container.removeChild(renderer.domElement);
    };
  }, []);

  useEffect(() => {
    const orthoCam = orthoCamRef.current;
    const perspCam = perspCamRef.current;
    const orbit = orbitRef.current;
    const transform = transformRef.current;
    if (!orthoCam || !perspCam || !orbit || !transform) return;

    const currentCam = activeCamRef.current;
    const fovRad = VIEWPORT_CONSTANTS.CAMERA_FOV_DEG * SIM_CONSTANTS.DEG_TO_RAD;

    if (projectionMode === "persp") {
      if (currentCam === orthoCam) {
        const dir = orthoCam.position.clone().sub(orbit.target).normalize();
        const visHalfH = orthoHalfHeightRef.current / Math.max(0.01, orthoCam.zoom);
        const dist = visHalfH / Math.tan(fovRad / 2);
        perspCam.position.copy(orbit.target).addScaledVector(dir, Math.max(40, dist));
        perspCam.updateProjectionMatrix();
      }
      activeCamRef.current = perspCam;
      orbit.object = perspCam;
      transform.camera = perspCam;
    } else {
      if (currentCam === perspCam) {
        const dir = perspCam.position.clone().sub(orbit.target).normalize();
        const dist = Math.max(40, perspCam.position.distanceTo(orbit.target));
        const visHalfH = dist * Math.tan(fovRad / 2);
        orthoCam.zoom = orthoHalfHeightRef.current / Math.max(1, visHalfH);
        const safeDist = Math.max(
          spanRef.current * VIEWPORT_CONSTANTS.ORTHO_CAMERA_DIST_FACTOR,
          VIEWPORT_CONSTANTS.ORTHO_MIN_CAMERA_DIST
        );
        orthoCam.position.copy(orbit.target).addScaledVector(dir, safeDist);
        orthoCam.updateProjectionMatrix();
      }
      activeCamRef.current = orthoCam;
      orbit.object = orthoCam;
      transform.camera = orthoCam;
    }
    orbit.update();
  }, [projectionMode]);

  useEffect(() => {
    if (cadGridRef.current) {
      cadGridRef.current.group.visible = showGrid;
    }
  }, [showGrid]);

  useEffect(() => {
    const scene = sceneRef.current;
    if (!scene) return;

    pathSceneRef.current?.dispose();
    if (pathSceneRef.current) scene.remove(pathSceneRef.current.group);

    const bounds = computePointsSpan(trajectory.waypoints.map((w) => w.pos));
    spanRef.current = bounds.span;
    torchRef.current?.setScaleFromSpan(bounds.span);
    cutterRef.current?.setScaleFromSpan(bounds.span);

    const built = buildPathScene(
      trajectory,
      bounds.span,
      shadowData,
      program?.positions ?? {},
      millLabels ? "cnc" : "fanuc"
    );
    built.setLabelsVisible(showLabels);
    scene.add(built.group);
    pathSceneRef.current = built;
  }, [millLabels, program?.positions, shadowData, trajectory]);

  useEffect(() => {
    pathSceneRef.current?.setLabelsVisible(showLabels);
  }, [showLabels]);

  useEffect(() => {
    const scene = sceneRef.current;
    if (!scene) return;

    if (datumSceneRef.current) {
      scene.remove(datumSceneRef.current.group);
      datumSceneRef.current.dispose();
      datumSceneRef.current = null;
    }

    if (!showVirtualObjects || evaluatedDatums.length === 0) return;

    const built = buildDatumScene(evaluatedDatums, selectedDatumId);
    scene.add(built.group);
    datumSceneRef.current = built;
  }, [evaluatedDatums, selectedDatumId, showVirtualObjects]);

  useEffect(() => {
    const transform = transformRef.current;
    const proxy = gizmoProxyRef.current;
    if (!transform || !proxy) return;

    const pos = selectedPosId && program ? program.positions[String(selectedPosId)] : null;
    if (gizmoMode === "off" || !pos || pos.kind !== "cartesian") {
      transform.detach();
      transform.getHelper().visible = false;
      transform.enabled = false;
      return;
    }

    if (!gizmoDraggingRef.current) {
      proxy.position.set(pos.x, pos.y, pos.z);
      proxy.rotation.set(
        pos.w * SIM_CONSTANTS.DEG_TO_RAD,
        pos.p * SIM_CONSTANTS.DEG_TO_RAD,
        pos.r * SIM_CONSTANTS.DEG_TO_RAD,
        "ZYX"
      );
    }

    transform.setMode(gizmoMode);
    transform.attach(proxy);
    transform.getHelper().visible = true;
    transform.enabled = true;
  }, [gizmoMode, program, selectedPosId]);

  useEffect(() => {
    const orthoCam = orthoCamRef.current;
    const perspCam = perspCamRef.current;
    const orbit = orbitRef.current;
    const container = containerRef.current;
    if (!orthoCam || !perspCam || !orbit || !container || cameraFocusRequest.seq === 0) return;

    if (cameraFocusRequest.mode === "step") {
      const activeCam = activeCamRef.current ?? orthoCam;
      const stepDir = cameraFocusRequest.stepDir;
      if (!stepDir) return;

      const offset = activeCam.position.clone().sub(orbit.target);
      const dist = Math.max(40, offset.length());
      activeCam.updateMatrixWorld();

      const camRight = new THREE.Vector3();
      const camUp = new THREE.Vector3();
      const camBack = new THREE.Vector3();
      activeCam.matrixWorld.extractBasis(camRight, camUp, camBack);

      let axis = camUp;
      let angle = Math.PI / 2;
      if (stepDir === "left") {
        axis = camUp;
        angle = -Math.PI / 2;
      } else if (stepDir === "up") {
        axis = camRight;
        angle = -Math.PI / 2;
      } else if (stepDir === "down") {
        axis = camRight;
        angle = Math.PI / 2;
      }

      const nextDir = offset.clone().normalize().applyAxisAngle(axis, angle);
      if (Math.abs(nextDir.x) < 1e-3) nextDir.x = 0;
      if (Math.abs(nextDir.y) < 1e-3) nextDir.y = 0;
      if (Math.abs(nextDir.z) < 1e-3) nextDir.z = 0;
      nextDir.normalize();

      if (Math.abs(nextDir.z) > 0.999) {
        nextDir.set(0, nextDir.z > 0 ? -0.0005 : 0.0005, Math.sign(nextDir.z)).normalize();
      }

      activeCam.position.copy(orbit.target).addScaledVector(nextDir, dist);
      orbit.update();
      return;
    }

    if (cameraFocusRequest.mode === "preset") {
      const presetDir = CAMERA_PRESET_DIRS[cameraFocusRequest.preset ?? "iso"];
      const dirVec = new THREE.Vector3(presetDir.x, presetDir.y, presetDir.z).normalize();
      const activeCam = activeCamRef.current ?? orthoCam;
      const curDist = Math.max(40, activeCam.position.distanceTo(orbit.target));
      activeCam.position.copy(orbit.target).addScaledVector(dirVec, curDist);
      orbit.update();
      return;
    }

    if (cameraFocusRequest.mode === "plane" && cameraFocusRequest.planeCenter && cameraFocusRequest.planeNormal) {
      const center = new THREE.Vector3(
        cameraFocusRequest.planeCenter.x,
        cameraFocusRequest.planeCenter.y,
        cameraFocusRequest.planeCenter.z
      );
      const normalDir = new THREE.Vector3(
        cameraFocusRequest.planeNormal.x,
        cameraFocusRequest.planeNormal.y,
        cameraFocusRequest.planeNormal.z
      ).normalize();
      if (Math.abs(normalDir.z) > 0.999) {
        normalDir.set(0, normalDir.z > 0 ? -0.0005 : 0.0005, Math.sign(normalDir.z)).normalize();
      }
      const planeSpan = cameraFocusRequest.planeSpan ?? 40;
      orbit.target.copy(center);

      const nextHalfH = Math.max(12, planeSpan * 0.85);
      orthoHalfHeightRef.current = nextHalfH;
      orthoCam.zoom = 1;
      const aspect = Math.max(1, container.clientWidth) / Math.max(1, container.clientHeight);
      updateOrthoFrustum(orthoCam, nextHalfH, aspect);
      const safeDist = Math.max(
        spanRef.current * VIEWPORT_CONSTANTS.ORTHO_CAMERA_DIST_FACTOR,
        VIEWPORT_CONSTANTS.ORTHO_MIN_CAMERA_DIST
      );
      orthoCam.position.copy(center).addScaledVector(normalDir, safeDist);

      perspCam.position.copy(center).addScaledVector(normalDir, Math.max(40, planeSpan * 2.0));
      perspCam.updateProjectionMatrix();

      orbit.update();
      return;
    }

    let targetPoints: { x: number; y: number; z: number }[] = trajectory.waypoints.map((w) => w.pos);
    if (cameraFocusRequest.mode === "weld") {
      const weldPts: { x: number; y: number; z: number }[] = [];
      for (const seg of trajectory.segments) {
        if (seg.weldOn) weldPts.push(...seg.samples);
      }
      if (weldPts.length > 0) targetPoints = weldPts;
    }

    const { center, span } = computePointsSpan(targetPoints);
    spanRef.current = span;
    torchRef.current?.setScaleFromSpan(span);
    cutterRef.current?.setScaleFromSpan(span);
    orbit.target.copy(center);

    const dir = CAMERA_PRESET_DIRS.iso;
    const isoVec = new THREE.Vector3(dir.x, dir.y, dir.z).normalize();

    const nextHalfH = Math.max(25, span * VIEWPORT_CONSTANTS.ORTHO_FIT_PADDING);
    orthoHalfHeightRef.current = nextHalfH;
    orthoCam.zoom = 1;
    const aspect = Math.max(1, container.clientWidth) / Math.max(1, container.clientHeight);
    updateOrthoFrustum(orthoCam, nextHalfH, aspect);
    const orthoDist = Math.max(
      span * VIEWPORT_CONSTANTS.ORTHO_CAMERA_DIST_FACTOR,
      VIEWPORT_CONSTANTS.ORTHO_MIN_CAMERA_DIST
    );
    orthoCam.position.copy(center).addScaledVector(isoVec, orthoDist);

    perspCam.position.copy(center).addScaledVector(isoVec, span * 1.75);
    perspCam.updateProjectionMatrix();

    orbit.update();
  }, [cameraFocusRequest, trajectory]);

  const handleCubeDragOrbit = useCallback((dx: number, dy: number) => {
    const activeCam = activeCamRef.current;
    const orbit = orbitRef.current;
    if (!activeCam || !orbit) return;

    const offset = activeCam.position.clone().sub(orbit.target);
    const dist = Math.max(40, offset.length());

    const worldUp = new THREE.Vector3(0, 0, 1);
    offset.applyAxisAngle(worldUp, -dx * 0.009);

    activeCam.updateMatrixWorld();
    const camRight = new THREE.Vector3();
    const camUp = new THREE.Vector3();
    const camBack = new THREE.Vector3();
    activeCam.matrixWorld.extractBasis(camRight, camUp, camBack);

    const candidate = offset.clone().applyAxisAngle(camRight, -dy * 0.009);
    const candNormZ = candidate.clone().normalize().z;
    if (candNormZ >= -0.999 && candNormZ <= 0.999) {
      offset.copy(candidate);
    }

    activeCam.position.copy(orbit.target).add(offset.normalize().multiplyScalar(dist));
    orbit.update();
  }, []);

  useEffect(() => {
    const scene = sceneRef.current;
    if (!scene) return;

    if (!workpieceBuffer || !workpieceConfig) {
      if (workpieceRef.current) {
        scene.remove(workpieceRef.current.group);
        workpieceRef.current.dispose();
        workpieceRef.current = null;
      }
      return;
    }

    if (workpieceRef.current) {
      scene.remove(workpieceRef.current.group);
      workpieceRef.current.dispose();
    }
    const loaded = createWorkpieceFromBuffer(workpieceBuffer, workpieceConfig);
    scene.add(loaded.group);
    workpieceRef.current = loaded;
  }, [workpieceBuffer]);

  useEffect(() => {
    if (workpieceRef.current && workpieceConfig) {
      workpieceRef.current.applyConfig(workpieceConfig);
    }
  }, [workpieceConfig]);

  return (
    <div ref={containerRef} className="viewport-canvas-host">
      <ViewCube
        cubeRef={viewCubeRef}
        projectionMode={projectionMode}
        onSelectPreset={onSelectCameraPreset}
        onStepView={onStepCameraView}
        onDragOrbit={handleCubeDragOrbit}
        onFitAll={onFitAll}
        onToggleProjection={onToggleProjection}
      />
    </div>
  );
};
