/**
 * Project 模型表的读写，Codex 与 WorkBuddy 两边共用。
 *
 * 两边都是「读整张表 → 换掉自己那一组 → 写回整张表」，同时进行就会互相覆盖，
 * 所以每次同步都必须经过这里的同一条队列，一个写完下一个才开始读。
 */
import { ApiError, requestJson } from "./http.js";

/** Project 模型库接受的推理档位（与宿主一致）。 */
export const PENGUIN_LEVELS = ["none", "low", "medium", "high", "xhigh", "max"] as const;

const READ_TIMEOUT_MS = 30_000;

/** 页面上显示的同步进度。 */
export interface SyncState {
  state: "idle" | "syncing" | "done" | "error";
  message: string;
  count: number;
}

export const SYNC_IDLE: SyncState = { state: "idle", message: "", count: 0 };

let tail: Promise<unknown> = Promise.resolve();

/** 排队执行一次「读 + 写」；前一个失败不影响后一个。不要在 task 里再次排队。 */
export function inModelTableQueue<T>(task: () => Promise<T>): Promise<T> {
  const run = tail.then(task);
  tail = run.catch(() => undefined);
  return run;
}

export interface WorkbenchScope {
  apiBase: string;
  projectId: string;
  agentId: string;
}

/** 从工作台页面地址解析所在 Project / Agent 与同源 API 前缀（如 `/api` 或 `/server/<id>/api`）。 */
export function workbenchScope(): WorkbenchScope | null {
  if (typeof location === "undefined") return null;
  const match = /^(.*?)\/projects\/([^/]+)\/agents\/([^/]+)\/workbenches\//.exec(location.pathname);
  if (!match) return null;
  const prefix = match[1] ?? "";
  const apiBase = prefix.endsWith("/api") ? prefix : `${prefix}/api`;
  try {
    return {
      apiBase,
      projectId: decodeURIComponent(match[2] ?? ""),
      agentId: decodeURIComponent(match[3] ?? ""),
    };
  } catch {
    return null;
  }
}

export interface ProjectPricingRow {
  cacheRead?: number;
  cacheWrite?: number;
  output?: number;
  image?: { cacheRead?: number; cacheWrite?: number; output?: number };
  audio?: { cacheRead?: number; cacheWrite?: number; output?: number };
  video?: { cacheRead?: number; cacheWrite?: number; output?: number };
  tool?: { output?: number };
}

export interface ProjectModelRow {
  provider?: string;
  modelId?: string;
  displayName?: string;
  renamedFrom?: { provider?: string; modelId?: string };
  contextWindow?: number;
  clientType?: string;
  vision?: boolean;
  maxTokens?: number;
  fastMode?: boolean;
  thinkingLevels?: string[];
  envKey?: string;
  pricing?: ProjectPricingRow;
  discount?: number;
  credential?: { baseUrl?: string; apiKeyMasked?: string; createdAt?: string };
  isDefault?: boolean;
  effective?: Record<string, unknown>;
}

export interface ProjectProviderRow {
  baseUrl?: string;
  clientType?: string;
  apiKeyMasked?: string;
  createdAt?: string;
}

export interface ProjectModelsResponse {
  defaultModel?: unknown;
  visionModel?: unknown;
  toolModels?: unknown;
  updatedAt?: string;
  providers?: Record<string, ProjectProviderRow>;
  models?: ProjectModelRow[];
}

/** PUT /models 接受的单行结构：只保留可写字段，其它分组的字段原样带回去。 */
export interface ProjectModelEntry {
  provider: string;
  modelId: string;
  displayName?: string;
  renamedFrom?: { provider: string; modelId: string };
  contextWindow?: number;
  clientType?: string;
  vision?: boolean;
  maxTokens?: number;
  fastMode?: boolean;
  thinkingLevels?: string[];
  pricing?: ProjectPricingRow;
  discount?: number;
  baseUrl?: string;
}

function copyPricing(input: unknown): ProjectPricingRow | undefined {
  if (typeof input !== "object" || input === null || Array.isArray(input)) return undefined;
  const raw = input as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  let any = false;
  for (const key of ["cacheRead", "cacheWrite", "output"] as const) {
    if (typeof raw[key] === "number" && Number.isFinite(raw[key])) {
      out[key] = raw[key];
      any = true;
    }
  }
  for (const bucket of ["image", "audio", "video"] as const) {
    const value = raw[bucket];
    if (typeof value !== "object" || value === null || Array.isArray(value)) continue;
    const source = value as Record<string, unknown>;
    const sub: Record<string, number> = {};
    for (const key of ["cacheRead", "cacheWrite", "output"] as const) {
      if (typeof source[key] === "number" && Number.isFinite(source[key])) sub[key] = source[key] as number;
    }
    if (Object.keys(sub).length > 0) {
      out[bucket] = sub;
      any = true;
    }
  }
  const tool = raw.tool;
  if (typeof tool === "object" && tool !== null && typeof (tool as Record<string, unknown>).output === "number") {
    out.tool = { output: (tool as Record<string, number>).output };
    any = true;
  }
  return any ? (out as ProjectPricingRow) : undefined;
}

/**
 * 把 GET /models 读出来的一行转成 PUT /models 能接受的可写字段。
 * 保留其它分组的全部可写字段（含 thinkingLevels、discount 与分模态 pricing），
 * 只读字段（isDefault / effective / envKey / thinking 等）不写回。
 */
export function entryFromRow(row: ProjectModelRow): ProjectModelEntry | null {
  if (typeof row.provider !== "string" || !row.provider || typeof row.modelId !== "string" || !row.modelId) return null;
  const entry: ProjectModelEntry = { provider: row.provider, modelId: row.modelId };
  if (typeof row.displayName === "string") entry.displayName = row.displayName;
  if (
    row.renamedFrom &&
    typeof row.renamedFrom.provider === "string" &&
    typeof row.renamedFrom.modelId === "string" &&
    !(row.renamedFrom.provider === row.provider && row.renamedFrom.modelId === row.modelId)
  ) {
    entry.renamedFrom = { provider: row.renamedFrom.provider, modelId: row.renamedFrom.modelId };
  }
  if (typeof row.contextWindow === "number" && row.contextWindow > 0) entry.contextWindow = row.contextWindow;
  if (typeof row.clientType === "string" && row.clientType) entry.clientType = row.clientType;
  if (typeof row.vision === "boolean") entry.vision = row.vision;
  if (typeof row.maxTokens === "number" && row.maxTokens > 0) entry.maxTokens = row.maxTokens;
  if (row.fastMode === true) entry.fastMode = true;
  if (Array.isArray(row.thinkingLevels)) {
    const levels = row.thinkingLevels.filter((level): level is string => typeof level === "string" && (PENGUIN_LEVELS as readonly string[]).includes(level));
    if (levels.length > 0) entry.thinkingLevels = [...new Set(levels)];
  }
  const pricing = copyPricing(row.pricing);
  if (pricing) entry.pricing = pricing;
  if (typeof row.discount === "number" && Number.isFinite(row.discount) && row.discount > 0 && row.discount < 1) entry.discount = row.discount;
  if (row.credential && typeof row.credential.baseUrl === "string" && row.credential.baseUrl) entry.baseUrl = row.credential.baseUrl;
  return entry;
}

async function projectFetch(scope: WorkbenchScope, path: string, init: RequestInit): Promise<ProjectModelsResponse | null> {
  return await requestJson<ProjectModelsResponse | null>(
    `${scope.apiBase}/projects/${encodeURIComponent(scope.projectId)}${path}`,
    { ...init, credentials: "same-origin" },
    "同步到 Project 模型库失败",
    (status) =>
      status === 403
        ? new ApiError("只有项目所有者可以修改 Project 模型库（HTTP 403）。", "forbidden", "请让项目所有者在这个工作台里点「同步到模型库」。", 403)
        : null,
  );
}

/** 读整张模型表。读有时限，免得一次卡住就堵死整条队列；读不到完整的表就报错，绝不拿空表去覆盖。 */
export async function readModelTable(scope: WorkbenchScope): Promise<{ rows: ProjectModelRow[]; providers: Record<string, ProjectProviderRow> }> {
  const body = await projectFetch(scope, "/models", {
    headers: { accept: "application/json" },
    signal: AbortSignal.timeout(READ_TIMEOUT_MS),
  });
  if (!body || !Array.isArray(body.models)) {
    throw new ApiError("没有读到完整的 Project 模型表，为避免覆盖已有模型，这次没有写入。", "bad_response", null, 200);
  }
  return { rows: body.models, providers: body.providers ?? {} };
}

/** 写模型表。不设时限：中途放弃的写入可能晚到，反而盖掉后面刚写好的表。 */
async function put(scope: WorkbenchScope, path: string, body: unknown): Promise<void> {
  await projectFetch(scope, path, {
    method: "PUT",
    headers: { accept: "application/json", "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

export async function writeModelTable(scope: WorkbenchScope, models: ProjectModelEntry[]): Promise<void> {
  await put(scope, "/models", { models });
}

export async function writeProvider(
  scope: WorkbenchScope,
  provider: string,
  body: { apiKey: string; baseUrl: string; clientType: string },
): Promise<void> {
  await put(scope, `/models/providers/${encodeURIComponent(provider)}`, body);
}
