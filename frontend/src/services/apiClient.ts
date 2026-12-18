import type { CcmProjectFile, ToolProfile, TpProgram, WorkspaceFileItem } from "../types/fanuc";

async function parseJsonResponse<T>(res: Response): Promise<T> {
  const data = await res.json();
  if (!res.ok) {
    throw new Error((data as { error?: string }).error || "Sunucu hatası.");
  }
  return data as T;
}

export async function listWorkspaceFiles(): Promise<WorkspaceFileItem[]> {
  const res = await fetch("/api/files");
  const data = await parseJsonResponse<{ files: WorkspaceFileItem[] }>(res);
  return data.files || [];
}

export async function loadWorkspaceFile(name: string): Promise<{
  filename: string;
  format: "tp" | "ls" | "ccm";
  program?: TpProgram;
  rawBase64?: string;
  text?: string;
  project?: CcmProjectFile;
}> {
  const res = await fetch(`/api/file?name=${encodeURIComponent(name)}`);
  return parseJsonResponse(res);
}

export async function saveCcmOnServer(payload: {
  targetName: string;
  overwrite: boolean;
  project: CcmProjectFile;
}): Promise<{ filename: string; size: number; project: CcmProjectFile }> {
  const res = await fetch("/api/save-ccm", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  return parseJsonResponse(res);
}

export async function parseTpBytesOnServer(filename: string, base64: string): Promise<TpProgram> {
  const res = await fetch("/api/parse-tp", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ filename, base64 }),
  });
  const data = await parseJsonResponse<{ program: TpProgram }>(res);
  return data.program;
}

export async function saveTpOnServer(payload: {
  sourceName?: string;
  sourceBase64?: string;
  targetName: string;
  overwrite: boolean;
  edits: Record<string, unknown>;
}): Promise<{ filename: string; size: number; program: TpProgram }> {
  const res = await fetch("/api/save-tp", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  return parseJsonResponse(res);
}

export async function listToolProfiles(): Promise<ToolProfile[]> {
  const res = await fetch("/api/tool-profiles");
  const data = await parseJsonResponse<{ profiles: ToolProfile[] }>(res);
  return data.profiles || [];
}

export async function saveToolProfileOnServer(payload: Partial<ToolProfile>): Promise<ToolProfile[]> {
  const res = await fetch("/api/tool-profiles", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const data = await parseJsonResponse<{ profiles: ToolProfile[] }>(res);
  return data.profiles || [];
}

export async function deleteToolProfileOnServer(id: string): Promise<ToolProfile[]> {
  const res = await fetch(`/api/tool-profiles?id=${encodeURIComponent(id)}`, { method: "DELETE" });
  const data = await parseJsonResponse<{ profiles: ToolProfile[] }>(res);
  return data.profiles || [];
}
