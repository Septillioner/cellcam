import type {
  CcmProjectFile,
  RecentFileItem,
  ServerCapabilities,
  ToolProfile,
  TpProgram,
  WorkspaceFileItem,
} from "../types/fanuc";

export interface LoadedProgramResponse {
  cancelled?: boolean;
  fileId?: string;
  filename: string;
  folder?: string;
  format: string;
  program?: TpProgram;
  rawBase64?: string;
  text?: string;
  project?: CcmProjectFile;
}

export interface LoadedWorkpieceResponse {
  cancelled: boolean;
  filename?: string;
  format?: "stl" | "obj";
  base64?: string;
}

export interface SavedTpResponse {
  cancelled?: boolean;
  fileId?: string;
  filename: string;
  folder?: string;
  size: number;
  program: TpProgram;
}

export interface SavedCcmResponse {
  cancelled?: boolean;
  fileId?: string;
  filename: string;
  folder?: string;
  size: number;
  project: CcmProjectFile;
}

async function parseJsonResponse<T>(res: Response): Promise<T> {
  const data = await res.json();
  if (!res.ok) {
    throw new Error((data as { error?: string }).error || "Sunucu hatası.");
  }
  return data as T;
}

async function postJson<T>(url: string, payload: unknown): Promise<T> {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  return parseJsonResponse<T>(res);
}

export async function getCapabilities(): Promise<ServerCapabilities> {
  const res = await fetch("/api/capabilities");
  return parseJsonResponse<ServerCapabilities>(res);
}

export async function listRecentFiles(): Promise<RecentFileItem[]> {
  const res = await fetch("/api/recent-files");
  const data = await parseJsonResponse<{ items: RecentFileItem[] }>(res);
  return data.items || [];
}

export async function clearRecentFilesOnServer(): Promise<RecentFileItem[]> {
  const res = await fetch("/api/recent-files", { method: "DELETE" });
  const data = await parseJsonResponse<{ items: RecentFileItem[] }>(res);
  return data.items || [];
}

export async function listWorkspaceFiles(): Promise<WorkspaceFileItem[]> {
  const res = await fetch("/api/files");
  const data = await parseJsonResponse<{ files: WorkspaceFileItem[] }>(res);
  return data.files || [];
}

export async function loadWorkspaceFile(name: string): Promise<LoadedProgramResponse> {
  const res = await fetch(`/api/file?name=${encodeURIComponent(name)}`);
  return parseJsonResponse<LoadedProgramResponse>(res);
}

export async function loadFileByHandle(fileId: string): Promise<LoadedProgramResponse> {
  const res = await fetch(`/api/file?fileId=${encodeURIComponent(fileId)}`);
  return parseJsonResponse<LoadedProgramResponse>(res);
}

export async function openRecentFileOnServer(id: string): Promise<LoadedProgramResponse> {
  return postJson<LoadedProgramResponse>("/api/open-recent", { id });
}

export async function openProgramWithDialog(
  currentFileId?: string | null,
  kind: "project" | "program" = "program"
): Promise<LoadedProgramResponse> {
  return postJson<LoadedProgramResponse>("/api/dialog/open-program", {
    currentFileId: currentFileId || "",
    kind,
  });
}

export async function openWorkpieceWithDialog(currentFileId?: string | null): Promise<LoadedWorkpieceResponse> {
  return postJson<LoadedWorkpieceResponse>("/api/dialog/open-workpiece", {
    currentFileId: currentFileId || "",
  });
}

export async function parseTpBytesOnServer(filename: string, base64: string): Promise<TpProgram> {
  const data = await postJson<{ program: TpProgram }>("/api/parse-tp", { filename, base64 });
  return data.program;
}

export async function saveTpOnServer(payload: {
  sourceFileId?: string;
  sourceName?: string;
  sourceBase64?: string;
  targetFileId?: string;
  targetName?: string;
  overwrite?: boolean;
  edits: Record<string, unknown>;
}): Promise<SavedTpResponse> {
  return postJson<SavedTpResponse>("/api/save-tp", payload);
}

export async function saveTpWithDialog(payload: {
  currentFileId?: string;
  sourceFileId?: string;
  sourceName?: string;
  sourceBase64?: string;
  suggestedName: string;
  edits: Record<string, unknown>;
}): Promise<SavedTpResponse> {
  return postJson<SavedTpResponse>("/api/dialog/save-tp", payload);
}

export async function exportTpOnServer(payload: {
  sourceFileId?: string;
  sourceName?: string;
  sourceBase64?: string;
  targetName: string;
  edits: Record<string, unknown>;
}): Promise<{ filename: string; size: number; base64: string }> {
  return postJson("/api/export-tp", payload);
}

export async function saveCcmOnServer(payload: {
  sourceFileId?: string;
  targetFileId?: string;
  targetName?: string;
  overwrite?: boolean;
  project?: CcmProjectFile;
}): Promise<SavedCcmResponse> {
  return postJson<SavedCcmResponse>("/api/save-ccm", payload);
}

export async function saveCcmWithDialog(payload: {
  currentFileId?: string;
  sourceFileId?: string;
  suggestedName: string;
  project?: CcmProjectFile;
}): Promise<SavedCcmResponse> {
  return postJson<SavedCcmResponse>("/api/dialog/save-ccm", payload);
}

export async function exportLsWithDialog(payload: {
  currentFileId?: string;
  suggestedName: string;
  lsText: string;
}): Promise<{ cancelled: boolean; filename?: string; folder?: string; size?: number }> {
  return postJson("/api/dialog/export-ls", payload);
}

export async function listToolProfiles(): Promise<ToolProfile[]> {
  const res = await fetch("/api/tool-profiles");
  const data = await parseJsonResponse<{ profiles: ToolProfile[] }>(res);
  return data.profiles || [];
}

export async function saveToolProfileOnServer(payload: Partial<ToolProfile>): Promise<ToolProfile[]> {
  const data = await postJson<{ profiles: ToolProfile[] }>("/api/tool-profiles", payload);
  return data.profiles || [];
}

export async function deleteToolProfileOnServer(id: string): Promise<ToolProfile[]> {
  const res = await fetch(`/api/tool-profiles?id=${encodeURIComponent(id)}`, { method: "DELETE" });
  const data = await parseJsonResponse<{ profiles: ToolProfile[] }>(res);
  return data.profiles || [];
}
