export type EnvMode = "real" | "virtual";
export type GizmoMode = "off" | "translate" | "rotate";
export type ProjectionMode = "ortho" | "persp";
export type ToolFrameMode = "tool" | "user";
export type ToolScope = "weld" | "all" | "custom";
export type MotionType = "J" | "L" | "A" | "C";
export type PosRefType = "P" | "PR";
export type TermType = "FINE" | "CNT";
export type WeldAction = "start" | "end" | null;
export type CameraPresetKey = "iso" | "top" | "bottom" | "front" | "back" | "left" | "right";
export type CameraStepDir = "left" | "right" | "up" | "down";
export type InspectorTab = "edit" | "datum" | "workpiece" | "analysis" | "tool";

export interface TpHeader {
  name: string;
  owner: string;
  comment: string;
  progSize: number;
  created: string;
  modified: string;
  lineCount: number;
  memorySize: number;
  groupMask: number;
}

export interface TpLine {
  lineNumber: number;
  origLineNumber?: number | null;
  kind: string;
  commented: boolean;
  text: string;
  motionType?: MotionType;
  posType?: PosRefType;
  posIndex?: number;
  speed?: number;
  speedUnit?: string;
  termType?: TermType;
  termValue?: number;
  termNote?: string | null;
  weldAction?: WeldAction;
  weldParams?: [number, number] | null;
  remarkText?: string;
  callTarget?: string;
  waitSec?: number;
}

export interface TpCartesianPosition {
  id: number;
  kind: "cartesian";
  group: number;
  uf: number;
  ut: number;
  x: number;
  y: number;
  z: number;
  w: number;
  p: number;
  r: number;
  turns: [number, number, number];
  configByte: number;
  extAxisDeg: number | null;
}

export interface TpJointPosition {
  id: number;
  kind: "joint";
  group: number;
  uf: number;
  ut: number;
  joints: number[];
}

export type TpPosition = TpCartesianPosition | TpJointPosition;

export interface TpProgram {
  header: TpHeader;
  lines: TpLine[];
  positions: Record<string, TpPosition>;
  warnings: string[];
}

export interface WorkspaceFileItem {
  name: string;
  format: "tp" | "ls" | "ccm";
  size: number;
  modified: string;
}

export interface ServerCapabilities {
  desktopMode: boolean;
  recentFilesSupported: boolean;
  configStore: string;
}

export interface RecentFileItem {
  id: string;
  name: string;
  format: "tp" | "ls" | "ccm";
  folder: string;
  lastOpened: string;
  exists: boolean;
}

export interface OpenDocumentTab {
  key: string;
  name: string;
  folder?: string;
  format: "tp" | "ls" | "ccm";
  origin: "desktop" | "workspace" | "local";
  fileId?: string;
  recentId?: string;
}

export interface ToolOffset {
  frame: ToolFrameMode;
  dx: number;
  dy: number;
  dz: number;
  dw: number;
  dp: number;
  dr: number;
}

export interface ToolProfile extends ToolOffset {
  id: string;
  name: string;
  scope?: ToolScope;
  updatedAt: string;
}

export interface WorkpieceConfig {
  filename: string;
  format: "stl" | "obj";
  x: number;
  y: number;
  z: number;
  rx: number;
  ry: number;
  rz: number;
  scale: number;
  opacity: number;
  wireframe: boolean;
  visible: boolean;
}

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface WaypointNode {
  line: TpLine;
  pos: TpCartesianPosition;
  segWeldOn: boolean;
  endWeldOn: boolean;
}

export interface TrajectorySegment {
  from: TpCartesianPosition;
  to: TpCartesianPosition;
  line: TpLine;
  samples: Vec3[];
  lengthMm: number;
  weldOn: boolean;
  startTime: number;
  endTime: number;
  duration: number;
}

export interface TrajectoryData {
  segments: TrajectorySegment[];
  waypoints: WaypointNode[];
  lineToTime: Record<number, number>;
  lineWeldState: Record<number, boolean>;
  totalDuration: number;
}

export interface EvaluatedPose {
  pos: Vec3;
  w: number;
  p: number;
  r: number;
  line: TpLine;
  weldOn: boolean;
  segmentIndex: number;
  segmentU: number;
}

export type DiagnosticSeverity = "warning" | "error" | "info";

export interface PathDiagnostic {
  id: string;
  lineNumber: number;
  severity: DiagnosticSeverity;
  code: string;
  message: string;
}

export interface SegmentMetric {
  lineNumber: number;
  fromId: number;
  toId: number;
  motionType: string;
  weldOn: boolean;
  lengthMm: number;
  durationSec: number;
  angleDeltaDeg: number;
}

export interface PathAnalysis {
  totalDurationSec: number;
  weldDurationSec: number;
  airDurationSec: number;
  totalLengthMm: number;
  weldLengthMm: number;
  airLengthMm: number;
  maxAngleDeltaDeg: number;
  segmentMetrics: SegmentMetric[];
  diagnostics: PathDiagnostic[];
}

export type VirtualCenterMode = "auto" | "circle" | "centroid";

export interface VirtualWeldDatum {
  id: string;
  name: string;
  source: "auto" | "manual";
  pointIds: number[];
  centerMode: VirtualCenterMode;
  visible: boolean;
  showPlane: boolean;
  showCenter: boolean;
  showCircle: boolean;
  planeScale: number;
  color: string;
}

export interface PointDatumDeviation {
  posId: number;
  planeDevMm: number;
  radialDevMm: number | null;
}

export interface EvaluatedWeldDatum {
  datum: VirtualWeldDatum;
  valid: boolean;
  pointCount: number;
  fitKind: "circle" | "centroid";
  center: Vec3;
  centroid: Vec3;
  normal: Vec3;
  uAxis: Vec3;
  vAxis: Vec3;
  tiltDeg: number;
  radiusMm: number | null;
  diameterMm: number | null;
  planeSizeMm: number;
  planeRmsMm: number;
  planeMaxDevMm: number;
  radialRmsMm: number | null;
  radialMaxDevMm: number | null;
  deviations: PointDatumDeviation[];
}

export interface CcmProjectFile {
  format: "cellcam-project";
  version: 1;
  savedAt?: string;
  source: {
    filename: string;
    format: "tp" | "ls";
    tpBase64: string | null;
    lsText: string | null;
  };
  program: {
    realProgram: TpProgram;
    envMode: EnvMode;
  };
  tool: {
    selectedProfileId: string;
    offset: ToolOffset;
    scope: ToolScope;
    customPointIds: Record<number, boolean>;
  };
  virtualObjects: VirtualWeldDatum[];
  workpiece: {
    config: WorkpieceConfig | null;
    embeddedBase64: string | null;
  };
  viewport: {
    projectionMode: ProjectionMode;
    showTorch: boolean;
    showLabels: boolean;
    showGrid: boolean;
    showShadow: boolean;
    showVirtualObjects: boolean;
    showPushAngle?: boolean;
    showTorchAngle?: boolean;
    showAngleChart?: boolean;
    playbackRate: number;
    loopPlayback: boolean;
  };
}
