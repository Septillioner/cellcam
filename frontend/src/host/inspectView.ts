import { gcodeToTpProgram, type GcodeProgram } from "../../../plugins/cnc/ui";
import { DEFAULT_TOOL_OFFSET } from "../config/constants";
import type { SessionInspect } from "../engine/client";
import type {
  EvaluatedWeldDatum,
  ToolOffset,
  ToolScope,
  TpProgram,
  VirtualWeldDatum,
} from "../types/fanuc";

export const TEXT_PROGRAM_EXTS = ["ls", "nc", "gcode", "tap", "cnc", "ngc"] as const;
export const GCODE_PROGRAM_EXTS = ["nc", "gcode", "tap", "cnc", "ngc"] as const;

export interface SessionView {
  hasProject: boolean;
  machineId: string | null;
  machines: SessionInspect["machines"];
  enabledPlugins: Record<string, boolean>;
  fanucEnabled: boolean;
  cncEnabled: boolean;
  weldingEnabled: boolean;
  gcodeProgram: GcodeProgram | null;
  gcodeText: string | null;
  realProgram: TpProgram | null;
  activeProgram: TpProgram | null;
  sourceName: string;
  sourceFormat: string;
  sourceBase64: string | null;
  lsText: string | null;
  fileId: string | null;
  toolOffset: ToolOffset;
  toolScope: ToolScope;
  customToolPointIds: Record<number, boolean>;
  selectedProfileId: string;
  virtualDatums: VirtualWeldDatum[];
  evaluatedDatums: EvaluatedWeldDatum[];
  selectedDatumId: string | null;
  canUndo: boolean;
  canRedo: boolean;
  dirtyCount: number;
  openFormats: string[];
  trajectory: unknown;
}

function asProgram(value: unknown): TpProgram | null {
  if (!value || typeof value !== "object") return null;
  return value as TpProgram;
}

function asGcode(value: unknown): GcodeProgram | null {
  if (!value || typeof value !== "object") return null;
  return value as GcodeProgram;
}

export function fileExtension(name: string): string {
  const dot = name.lastIndexOf(".");
  if (dot < 0) return "";
  return name.slice(dot + 1).toLowerCase();
}

export function isTextProgramName(name: string): boolean {
  return (TEXT_PROGRAM_EXTS as readonly string[]).includes(fileExtension(name));
}

export function isGcodeProgramName(name: string): boolean {
  return (GCODE_PROGRAM_EXTS as readonly string[]).includes(fileExtension(name));
}

export function viewFromInspect(inspect: SessionInspect): SessionView {
  const fanuc = inspect.plugins?.contributions?.fanuc ?? {};
  const cnc = inspect.plugins?.contributions?.cnc ?? {};
  const welding = inspect.plugins?.contributions?.welding ?? {};
  const enabled = inspect.enabledPlugins ?? {};
  const machineId = (inspect.document?.machineId as string | undefined) ?? null;
  const machine = (inspect.machines ?? []).find((item) => item.id === machineId);
  const fanucEnabled =
    enabled.fanuc !== false &&
    Boolean(inspect.plugins?.contributions?.fanuc) &&
    (!machine || machine.controllerPluginId === "fanuc");
  const cncEnabled =
    enabled.cnc !== false &&
    Boolean(inspect.plugins?.contributions?.cnc) &&
    machine?.controllerPluginId === "cnc";
  const weldingEnabled =
    enabled.welding !== false &&
    Boolean(inspect.plugins?.contributions?.welding) &&
    (!machine || machine.processIds.includes("welding"));
  const gcodeProgram = cncEnabled ? asGcode(cnc.program) : null;
  const realProgram = fanucEnabled ? asProgram(fanuc.realProgram) : gcodeProgram ? gcodeToTpProgram(gcodeProgram) : null;
  const customRaw = (welding.customToolPointIds ?? {}) as Record<string, boolean>;
  const customToolPointIds: Record<number, boolean> = {};
  for (const [key, val] of Object.entries(customRaw)) {
    customToolPointIds[Number(key)] = Boolean(val);
  }
  const source = cncEnabled ? cnc : fanuc;
  return {
    hasProject: Boolean(inspect.document),
    machineId,
    machines: inspect.machines ?? [],
    enabledPlugins: enabled,
    fanucEnabled,
    cncEnabled,
    weldingEnabled,
    gcodeProgram,
    gcodeText: (cnc.text as string | null) ?? null,
    realProgram,
    activeProgram: realProgram,
    sourceName: String(source.sourceName ?? ""),
    sourceFormat: String(source.sourceFormat ?? ""),
    sourceBase64: (fanuc.rawBase64 as string | null) ?? null,
    lsText: ((cncEnabled ? cnc.text : fanuc.lsText) as string | null) ?? null,
    fileId: (source.fileId as string | null) ?? null,
    toolOffset: (welding.toolOffset as ToolOffset | undefined) ?? DEFAULT_TOOL_OFFSET,
    toolScope: (welding.toolScope as ToolScope | undefined) ?? "weld",
    customToolPointIds,
    selectedProfileId: String(welding.selectedProfileId ?? ""),
    virtualDatums: (welding.datums as VirtualWeldDatum[] | undefined) ?? [],
    evaluatedDatums: (welding.evaluatedDatums as EvaluatedWeldDatum[] | undefined) ?? [],
    selectedDatumId: (welding.selectedDatumId as string | null) ?? null,
    canUndo: inspect.canUndo,
    canRedo: inspect.canRedo,
    dirtyCount: inspect.dirtyCount,
    openFormats: inspect.formats?.open ?? ["ccm"],
    trajectory: inspect.trajectory,
  };
}
