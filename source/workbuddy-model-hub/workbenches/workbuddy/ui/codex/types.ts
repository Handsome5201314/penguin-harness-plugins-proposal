/** Codex 订阅：页面侧类型副本（与 bridge 工作台的 types.ts 保持一致）。 */

export type LogKind = "auth" | "catalog" | "quota" | "proxy" | "note";
export type LogLevel = "info" | "success" | "warn" | "error";

export interface CodexModelDoc {
  id: string;
  name: string;
  description: string;
  contextWindow: number | null;
  vision: boolean;
  reasoningEfforts: string[];
  defaultEffort: string | null;
  priority: number | null;
}

export interface AuthView {
  connected: boolean;
  authMode: string | null;
  plan: string | null;
  expiresAt: string | null;
  expired: boolean;
  source: string;
  error: string | null;
}

export interface QuotaWindowView {
  usedPercent: number;
  windowSeconds: number | null;
  resetAt: string | null;
  resetAfterSeconds: number | null;
}

export interface CodexQuotaView {
  planType: string | null;
  allowed: boolean | null;
  limitReached: boolean | null;
  primary: QuotaWindowView | null;
  secondary: QuotaWindowView | null;
  hasCredits: boolean | null;
  unlimited: boolean | null;
  fetchedAt: string | null;
  error: string | null;
}

export interface CodexProxyView {
  running: boolean;
  port: number | null;
  baseUrl: string | null;
  provider: string;
  apiKey: string;
  requests: number;
  lastAt: string | null;
  lastModel: string | null;
  lastError: string | null;
}

export interface CapabilityView {
  id: string;
  title: string;
  detail: string;
  ported: boolean;
}

export interface LimitationView {
  id: string;
  title: string;
  detail: string;
}

export interface LogView {
  id: string;
  at: string;
  kind: LogKind;
  level: LogLevel;
  message: string;
}

export interface CatalogMetaView {
  state: "never_fetched" | "ok" | "failed";
  lastFetchedAt: string | null;
  lastError: string | null;
  count: number;
}

export interface Snapshot {
  version: number;
  generatedAt: string;
  bridge: CodexProxyView;
  auth: AuthView;
  catalog: CatalogMetaView;
  models: CodexModelDoc[];
  quota: CodexQuotaView | null;
  capabilities: CapabilityView[];
  limitations: LimitationView[];
  logs: LogView[];
  note: string;
}

/** 写入 Project 模型表的 codex 分组名与本地占位密钥（与 bridge 工作台的 codex-bridge.ts 一致）。 */
export const CODEX_PROVIDER = "codex";
export const CODEX_PROXY_API_KEY = "codex-bridge-local";
export const CODEX_CLIENT_TYPE = "openai-responses";
