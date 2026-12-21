export interface ExecuteResponse {
  ok: boolean;
  result?: unknown;
  inspect?: SessionInspect;
  error?: string;
}

export interface SessionInspect {
  revision: number;
  machines: MachineDefinition[];
  enabledPlugins: Record<string, boolean>;
  document: Record<string, unknown> | null;
  trajectory: unknown;
  canUndo: boolean;
  canRedo: boolean;
  dirtyCount: number;
  plugins?: {
    manifests: PluginManifest[];
    contributions: Record<string, Record<string, unknown>>;
  };
  formats?: { open: string[]; save: string[] };
}

export interface MachineDefinition {
  id: string;
  vendor: string;
  name: string;
  controllerPluginId: string;
  processIds: string[];
  programFormats: string[];
  axes: number;
}

export interface PluginManifest {
  id: string;
  name: string;
  version: string;
  description: string;
  entries: { name: string; kind: string; extensions?: string[]; effect?: string }[];
  uiSlots: { kind: string; name: string }[];
}

async function parseJson<T>(res: Response): Promise<T> {
  const data = await res.json();
  if (!res.ok) {
    throw new Error((data as { error?: string }).error || "Server error.");
  }
  return data as T;
}

export async function inspectSession(): Promise<SessionInspect> {
  const res = await fetch("/api/inspect");
  return parseJson<SessionInspect>(res);
}

export async function executeCommand(command: string, params: Record<string, unknown> = {}): Promise<ExecuteResponse> {
  const res = await fetch("/api/execute", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ command, params }),
  });
  return parseJson<ExecuteResponse>(res);
}

export async function listCommands(): Promise<unknown> {
  const res = await fetch("/api/commands");
  return parseJson(res);
}
