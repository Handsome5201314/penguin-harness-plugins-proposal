/**
 * 页面到 WorkBuddy 这一侧的接口：这个工作台自己的 `/api` 挂载点。
 * 相对路径，让页面在机器前缀或反向代理下也能工作。
 */
import { apiAt } from "./http.js";
import { entryFromRow, inModelTableQueue, readModelTable, workbenchScope, writeModelTable, writeProvider } from "./project-models.js";
import type { ProjectModelEntry, ProjectModelRow } from "./project-models.js";
import { EDITIONS } from "./types.js";
import type { Edition, Snapshot } from "./types.js";

const api = apiAt("../api");

export interface AccountInput {
  id?: string;
  label: string;
  edition: Edition;
  priority: number;
  token?: string;
  clearToken?: boolean;
}

export interface SettingsInput {
  endpoints: Record<Edition, { catalogUrl: string; checkInUrl: string }>;
  timeoutMs: number;
  autoSwitch: boolean;
}

export interface RefreshResult {
  refreshed: { edition: Edition; count: number; accountLabel: string | null; switched: boolean };
  snapshot: Snapshot;
}

export interface CheckInResult {
  already: boolean;
  accountId: string;
  accountLabel: string;
  message?: string;
  reward?: number | null;
  switched?: boolean;
  snapshot: Snapshot;
}

export interface LocalScanResult {
  scan: {
    scannedAt: string;
    supported: boolean;
    detected: number;
    added: number;
    updated: number;
    skippedDismissed: number;
    errors: string[];
  };
  snapshot: Snapshot;
}

export const hub = {
  snapshot: () => api.get<{ snapshot: Snapshot }>("/snapshot"),
  scanLocal: (includeDismissed = true) => api.send<LocalScanResult>("/desktop/scan", { includeDismissed }),
  saveSettings: (body: SettingsInput) => api.send<{ snapshot: Snapshot }>("/settings", body),
  saveAccount: (body: AccountInput) => api.send<{ id: string; snapshot: Snapshot }>("/accounts", body),
  toggleAccount: (id: string, enabled: boolean) =>
    api.send<{ snapshot: Snapshot }>(`/accounts/${encodeURIComponent(id)}/toggle`, { enabled }),
  activateAccount: (id: string) =>
    api.send<{ snapshot: Snapshot }>(`/accounts/${encodeURIComponent(id)}/activate`, {}),
  deleteAccount: (id: string) =>
    api.send<{ snapshot: Snapshot }>(`/accounts/${encodeURIComponent(id)}`, undefined, "DELETE"),
  toggleImage: (body: { edition: Edition; modelId: string; enabled: boolean }) =>
    api.send<{ snapshot: Snapshot }>("/models/image", body),
  refresh: (edition: Edition) => api.send<RefreshResult>("/refresh", { edition }),
  checkin: (body: { edition?: Edition; accountId?: string; autoSwitch?: boolean }) =>
    api.send<CheckInResult>("/checkin", body),
};

/* ------------------------------------------------------------------ Project model library sync */

export const WORKBUDDY_PROVIDER = "workbuddy";
export const WORKBUDDY_PROXY_API_KEY = "wb-hub-local";
const LEGACY_WORKBUDDY_MODEL_ID = "workbuddy-cli";

export interface ProjectSyncResult {
  changedModels: boolean;
  changedProvider: boolean;
  workbuddyModels: number;
  totalModels: number;
  workbuddyBaseUrl: string | null;
}

/** 把工作台目录模型写入 Project 模型表（workbuddy 分组），并让 provider 指向本地聊天代理。 */
async function writeModels(snapshot: Snapshot): Promise<ProjectSyncResult> {
  const scope = workbenchScope();
  if (!scope) {
    throw new Error("无法从当前页面地址解析 Project 与 Agent，请从工作台页面打开后再同步。");
  }
  const { rows, providers } = await readModelTable(scope);
  const desiredBaseUrl = snapshot.chatProxy.running ? snapshot.chatProxy.baseUrl : null;

  const nonWorkbuddy: ProjectModelEntry[] = [];
  const existingWorkbuddy: ProjectModelRow[] = [];
  for (const row of rows) {
    if (row.provider === WORKBUDDY_PROVIDER) {
      existingWorkbuddy.push(row);
      continue;
    }
    const entry = entryFromRow(row);
    if (entry) nonWorkbuddy.push(entry);
  }

  const desiredWorkbuddy: ProjectModelEntry[] = [];
  const seenIds = new Set<string>();
  for (const row of existingWorkbuddy) {
    if (row.modelId !== LEGACY_WORKBUDDY_MODEL_ID) continue;
    const entry = entryFromRow(row) ?? { provider: WORKBUDDY_PROVIDER, modelId: LEGACY_WORKBUDDY_MODEL_ID };
    entry.provider = WORKBUDDY_PROVIDER;
    // 本组的地址统一由分组连接决定，不给这一行单独钉住旧地址。
    delete entry.baseUrl;
    desiredWorkbuddy.push(entry);
    seenIds.add(LEGACY_WORKBUDDY_MODEL_ID);
  }
  for (const edition of EDITIONS) {
    for (const model of snapshot.models) {
      if (model.edition !== edition) continue;
      const id = model.id.trim();
      if (!id || seenIds.has(id)) continue;
      seenIds.add(id);
      desiredWorkbuddy.push({
        provider: WORKBUDDY_PROVIDER,
        modelId: id,
        displayName: (model.name.trim() || id).slice(0, 100),
        vision: model.imageEnabled !== false,
      });
    }
  }

  const sameWorkbuddy =
    existingWorkbuddy.length === desiredWorkbuddy.length &&
    desiredWorkbuddy.every((entry) => {
      const row = existingWorkbuddy.find((item) => item.modelId === entry.modelId);
      if (!row) return false;
      if ((row.displayName ?? "") !== (entry.displayName ?? "")) return false;
      return (row.vision !== false) === (entry.vision !== false);
    });

  let changedModels = false;
  if (!sameWorkbuddy) {
    const nextModels = [...nonWorkbuddy, ...desiredWorkbuddy];
    await writeModelTable(scope, nextModels);
    changedModels = true;
  }

  let changedProvider = false;
  const currentProvider = providers[WORKBUDDY_PROVIDER];
  if (desiredBaseUrl) {
    const providerNeedsUpdate =
      !currentProvider ||
      currentProvider.baseUrl !== desiredBaseUrl ||
      currentProvider.clientType !== "openai-chat" ||
      !currentProvider.apiKeyMasked;
    if (providerNeedsUpdate) {
      await writeProvider(scope, WORKBUDDY_PROVIDER, {
        apiKey: WORKBUDDY_PROXY_API_KEY,
        baseUrl: desiredBaseUrl,
        clientType: "openai-chat",
      });
      changedProvider = true;
    }
  }

  return {
    changedModels,
    changedProvider,
    workbuddyModels: desiredWorkbuddy.length,
    totalModels: nonWorkbuddy.length + desiredWorkbuddy.length,
    workbuddyBaseUrl: desiredBaseUrl,
  };
}

/** 同步 WorkBuddy 分组；与 Codex 的同步排同一条队。 */
export function syncProjectModels(snapshot: Snapshot): Promise<ProjectSyncResult> {
  return inModelTableQueue(() => writeModels(snapshot));
}
