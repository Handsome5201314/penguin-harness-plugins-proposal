/**
 * 页面到 Codex 这一侧的接口。服务端仍是原来的 bridge 工作台，只是界面搬到了这里：
 * 本页在 …/workbenches/workbuddy/ui/ 下，`../../bridge/api` 就是同源的 bridge 接口。
 */
import { apiAt } from "../http.js";
import { PENGUIN_LEVELS, entryFromRow, inModelTableQueue, readModelTable, workbenchScope, writeModelTable, writeProvider } from "../project-models.js";
import type { ProjectModelEntry, ProjectModelRow } from "../project-models.js";
import { CODEX_CLIENT_TYPE, CODEX_PROVIDER, CODEX_PROXY_API_KEY } from "./types.js";
import type { Snapshot } from "./types.js";

const api = apiAt("../../bridge/api");

export interface SnapshotResult {
  ok: true;
  snapshot: Snapshot;
  warning?: string | null;
}

export const bridge = {
  snapshot: () => api.get<SnapshotResult>("/snapshot"),
  reloadCodex: () => api.send<SnapshotResult>("/codex/reload", {}),
  refreshQuota: () => api.send<SnapshotResult>("/quota", {}),
  clearLogs: () => api.send<{ snapshot: Snapshot }>("/logs", undefined, "DELETE"),
};

/* ------------------------------------------------------------------ Project model library sync */

export interface ProjectSyncResult {
  changedModels: boolean;
  changedProvider: boolean;
  codexModels: number;
  totalModels: number;
  codexBaseUrl: string | null;
}

/** 把上游声明的推理档位映射为 Penguin 模型表的 thinkingLevels（仅保留支持的档位，且至少两档才写入）。 */
function thinkingLevelsOf(efforts: string[]): string[] | undefined {
  const levels = PENGUIN_LEVELS.filter((level) => efforts.includes(level));
  return levels.length >= 2 ? levels : undefined;
}

function sameLevels(a: string[] | undefined, b: string[] | undefined): boolean {
  const left = a ?? [];
  const right = b ?? [];
  return left.length === right.length && left.every((level, index) => level === right[index]);
}

/** 把 Codex 模型目录写入 Project 模型表（codex 分组），并让分组连接指向本机回环代理。 */
async function writeModels(snapshot: Snapshot): Promise<ProjectSyncResult> {
  const scope = workbenchScope();
  if (!scope) {
    throw new Error("无法从当前页面地址解析 Project 与 Agent，请从工作台页面打开后再同步。");
  }
  if (!snapshot.bridge.running || !snapshot.bridge.baseUrl) {
    throw new Error("本地 Codex 代理未运行，暂时不能同步模型库；请重启服务后再试。");
  }
  if (snapshot.models.length === 0) {
    throw new Error("Codex 模型目录为空，请先刷新目录再同步到模型库。");
  }
  const { rows, providers } = await readModelTable(scope);
  const desiredBaseUrl = snapshot.bridge.baseUrl;

  const nonCodex: ProjectModelEntry[] = [];
  const existingCodex: ProjectModelRow[] = [];
  for (const row of rows) {
    if (row.provider === CODEX_PROVIDER) {
      existingCodex.push(row);
      continue;
    }
    const entry = entryFromRow(row);
    if (entry) nonCodex.push(entry);
  }

  const desiredCodex: ProjectModelEntry[] = [];
  const seenIds = new Set<string>();
  for (const model of snapshot.models) {
    const id = model.id.trim();
    if (!id || seenIds.has(id)) continue;
    seenIds.add(id);
    const entry: ProjectModelEntry = {
      provider: CODEX_PROVIDER,
      modelId: id,
      displayName: (model.name.trim() || id).slice(0, 100),
      clientType: CODEX_CLIENT_TYPE,
      vision: model.vision,
    };
    if (typeof model.contextWindow === "number" && model.contextWindow > 0) entry.contextWindow = Math.trunc(model.contextWindow);
    const levels = thinkingLevelsOf(model.reasoningEfforts);
    if (levels) entry.thinkingLevels = levels;
    desiredCodex.push(entry);
  }

  const sameCodex =
    existingCodex.length === desiredCodex.length &&
    desiredCodex.every((entry) => {
      const row = existingCodex.find((item) => item.modelId === entry.modelId);
      if (!row) return false;
      return (
        (row.displayName ?? "") === (entry.displayName ?? "") &&
        (row.contextWindow ?? undefined) === (entry.contextWindow ?? undefined) &&
        (row.vision === true) === (entry.vision === true) &&
        (row.clientType ?? undefined) === (entry.clientType ?? undefined) &&
        sameLevels(row.thinkingLevels, entry.thinkingLevels)
      );
    });

  let changedModels = false;
  if (!sameCodex) {
    await writeModelTable(scope, [...nonCodex, ...desiredCodex]);
    changedModels = true;
  }

  let changedProvider = false;
  const currentProvider = providers[CODEX_PROVIDER];
  const providerNeedsUpdate =
    !currentProvider ||
    currentProvider.baseUrl !== desiredBaseUrl ||
    currentProvider.clientType !== CODEX_CLIENT_TYPE ||
    !currentProvider.apiKeyMasked;
  if (providerNeedsUpdate) {
    await writeProvider(scope, CODEX_PROVIDER, {
      apiKey: CODEX_PROXY_API_KEY,
      baseUrl: desiredBaseUrl,
      clientType: CODEX_CLIENT_TYPE,
    });
    changedProvider = true;
  }

  return {
    changedModels,
    changedProvider,
    codexModels: desiredCodex.length,
    totalModels: nonCodex.length + desiredCodex.length,
    codexBaseUrl: desiredBaseUrl,
  };
}

/** 同步 Codex 分组；与 WorkBuddy 的同步排同一条队。 */
export function syncProjectModels(snapshot: Snapshot): Promise<ProjectSyncResult> {
  return inModelTableQueue(() => writeModels(snapshot));
}
