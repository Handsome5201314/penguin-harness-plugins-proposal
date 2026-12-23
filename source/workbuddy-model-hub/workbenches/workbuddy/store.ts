/**
 * 工作台自己的服务端文档，保存在宿主的 state.json 里（只属于这个工作台）。
 *
 * 账号令牌只存在这里，`api.ts` 在生成页面快照时只返回 `hasToken`。这里也保存最近一次
 * 成功读取到的模型目录：刷新失败时保留旧目录并在页面上标明失败，不会用示例数据填充。
 */
import type { Edition } from "./types.js";

export interface HostLike {
  getState(): unknown;
  setState(doc: unknown): Promise<void>;
  log(message: string): void;
}

export type AccountHealth = "ok" | "needs_login";

export interface CheckInDoc {
  lastDate: string | null;
  lastAt: string | null;
  lastOk: boolean | null;
  lastMessage: string | null;
  lastReward: number | null;
}

export type AccountSource = "manual" | "local";

export interface AccountDoc {
  id: string;
  label: string;
  edition: Edition;
  priority: number;
  enabled: boolean;
  token: string;
  addedAt: string;
  health: AccountHealth;
  cooldownUntil: string | null;
  lastCheckedAt: string | null;
  lastError: string | null;
  checkIn: CheckInDoc;
  /** manual = 手动添加；local = 从本机 WorkBuddy 登录态自动导入。 */
  source: AccountSource;
  /** 本机登录账号的稳定标识（用于重复扫描时去重）；手动账号为 null。 */
  sourceId: string | null;
  domain: string | null;
  uid: string | null;
  uin: string | null;
  enterpriseId: string | null;
  nickname: string | null;
  tokenExpiresAt: string | null;
  lastRefreshAt: string | null;
}

export interface ModelDoc {
  key: string;
  edition: Edition;
  id: string;
  name: string;
  creditMultiplier: number | null;
  imageSupported: boolean | null;
  accountId: string | null;
  accountLabel: string | null;
  updatedAt: string;
}

export interface EndpointDoc {
  catalogUrl: string;
  checkInUrl: string;
}

export interface CatalogMetaDoc {
  state: "not_configured" | "never_fetched" | "ok" | "failed";
  lastFetchedAt: string | null;
  lastError: string | null;
  lastAccountId: string | null;
  lastAccountLabel: string | null;
  lastHttpStatus: number | null;
}

export interface LogDoc {
  id: string;
  at: string;
  kind: "refresh" | "checkin" | "switch" | "account" | "settings" | "image";
  level: "info" | "success" | "warn" | "error";
  message: string;
  edition: Edition | null;
  accountLabel: string | null;
}

export interface SwitchDoc {
  id: string;
  at: string;
  edition: Edition;
  fromLabel: string | null;
  toLabel: string | null;
  reason: string;
}

export interface HubDoc {
  version: 1;
  accounts: AccountDoc[];
  activeByEdition: Record<Edition, string | null>;
  endpoints: Record<Edition, EndpointDoc>;
  timeoutMs: number;
  autoSwitch: boolean;
  imageOverrides: Record<string, boolean>;
  models: ModelDoc[];
  catalog: Record<Edition, CatalogMetaDoc>;
  logs: LogDoc[];
  switches: SwitchDoc[];
  /** 用户从账号池移除的本机登录账号 sourceId：自动扫描不再把它加回来，手动「重新扫描」可恢复。 */
  dismissedSources: string[];
  updatedAt: string;
}

export const MAX_ACCOUNTS = 24;
export const MAX_TOKEN_LENGTH = 8192;
const MAX_MODELS = 500;
const MAX_LOGS = 120;
const MAX_SWITCHES = 40;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(value: unknown, max = 400): string {
  return typeof value === "string" ? value.slice(0, max) : "";
}

function maybeText(value: unknown, max = 400): string | null {
  const out = text(value, max).trim();
  return out.length > 0 ? out : null;
}

function maybeNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function asEdition(value: unknown): Edition | null {
  return value === "cn" || value === "intl" ? value : null;
}

export function emptyCheckIn(): CheckInDoc {
  return { lastDate: null, lastAt: null, lastOk: null, lastMessage: null, lastReward: null };
}

export function emptyCatalog(): CatalogMetaDoc {
  return { state: "never_fetched", lastFetchedAt: null, lastError: null, lastAccountId: null, lastAccountLabel: null, lastHttpStatus: null };
}

export function defaultDoc(): HubDoc {
  return {
    version: 1,
    accounts: [],
    activeByEdition: { cn: null, intl: null },
    endpoints: { cn: { catalogUrl: "", checkInUrl: "" }, intl: { catalogUrl: "", checkInUrl: "" } },
    timeoutMs: 12_000,
    autoSwitch: true,
    imageOverrides: {},
    models: [],
    catalog: { cn: emptyCatalog(), intl: emptyCatalog() },
    logs: [],
    switches: [],
    dismissedSources: [],
    updatedAt: new Date().toISOString(),
  };
}

function normalizeCheckIn(raw: unknown): CheckInDoc {
  const base = emptyCheckIn();
  if (!isRecord(raw)) return base;
  return {
    lastDate: maybeText(raw.lastDate, 20),
    lastAt: maybeText(raw.lastAt, 40),
    lastOk: typeof raw.lastOk === "boolean" ? raw.lastOk : null,
    lastMessage: maybeText(raw.lastMessage, 300),
    lastReward: maybeNumber(raw.lastReward),
  };
}

function normalizeAccount(raw: unknown): AccountDoc | null {
  if (!isRecord(raw)) return null;
  const id = text(raw.id, 80).trim();
  const edition = asEdition(raw.edition);
  if (!id || !edition) return null;
  const priorityRaw = maybeNumber(raw.priority);
  const priority = priorityRaw === null ? 10 : Math.max(1, Math.min(99, Math.trunc(priorityRaw)));
  return {
    id,
    label: text(raw.label, 80).trim() || id,
    edition,
    priority,
    enabled: raw.enabled !== false,
    token: typeof raw.token === "string" ? raw.token.slice(0, MAX_TOKEN_LENGTH) : "",
    addedAt: maybeText(raw.addedAt, 40) ?? new Date().toISOString(),
    health: raw.health === "needs_login" ? "needs_login" : "ok",
    cooldownUntil: maybeText(raw.cooldownUntil, 40),
    lastCheckedAt: maybeText(raw.lastCheckedAt, 40),
    lastError: maybeText(raw.lastError, 400),
    checkIn: normalizeCheckIn(raw.checkIn),
    source: raw.source === "local" ? "local" : "manual",
    sourceId: maybeText(raw.sourceId, 80),
    domain: maybeText(raw.domain, 200),
    uid: maybeText(raw.uid, 120),
    uin: maybeText(raw.uin, 80),
    enterpriseId: maybeText(raw.enterpriseId, 120),
    nickname: maybeText(raw.nickname, 120),
    tokenExpiresAt: maybeText(raw.tokenExpiresAt, 40),
    lastRefreshAt: maybeText(raw.lastRefreshAt, 40),
  };
}

function normalizeModel(raw: unknown): ModelDoc | null {
  if (!isRecord(raw)) return null;
  const edition = asEdition(raw.edition);
  const id = text(raw.id, 200).trim();
  if (!edition || !id) return null;
  return {
    key: text(raw.key, 240) || `${edition}:${id}`,
    edition,
    id,
    name: text(raw.name, 200).trim() || id,
    creditMultiplier: maybeNumber(raw.creditMultiplier),
    imageSupported: typeof raw.imageSupported === "boolean" ? raw.imageSupported : null,
    accountId: maybeText(raw.accountId, 80),
    accountLabel: maybeText(raw.accountLabel, 80),
    updatedAt: maybeText(raw.updatedAt, 40) ?? new Date().toISOString(),
  };
}

function normalizeEndpoint(raw: unknown): EndpointDoc {
  if (!isRecord(raw)) return { catalogUrl: "", checkInUrl: "" };
  return { catalogUrl: text(raw.catalogUrl, 800), checkInUrl: text(raw.checkInUrl, 800) };
}

function normalizeCatalogMeta(raw: unknown): CatalogMetaDoc {
  const base = emptyCatalog();
  if (!isRecord(raw)) return base;
  const rawState = text(raw.state, 20);
  // 旧文档里的 not_configured 已经过时：现在内置官方接口，未拉取过应显示 never_fetched。
  const state: CatalogMetaDoc["state"] =
    rawState === "ok" || rawState === "failed" || rawState === "never_fetched" ? rawState : "never_fetched";
  return {
    state,
    lastFetchedAt: maybeText(raw.lastFetchedAt, 40),
    lastError: maybeText(raw.lastError, 400),
    lastAccountId: maybeText(raw.lastAccountId, 80),
    lastAccountLabel: maybeText(raw.lastAccountLabel, 80),
    lastHttpStatus: maybeNumber(raw.lastHttpStatus),
  };
}

function normalizeLog(raw: unknown): LogDoc | null {
  if (!isRecord(raw)) return null;
  const id = text(raw.id, 80);
  const message = text(raw.message, 500);
  if (!id || !message) return null;
  const kindRaw = text(raw.kind, 20);
  const levelRaw = text(raw.level, 20);
  return {
    id,
    at: maybeText(raw.at, 40) ?? new Date().toISOString(),
    kind: (["refresh", "checkin", "switch", "account", "settings", "image"].includes(kindRaw) ? kindRaw : "account") as LogDoc["kind"],
    level: (["info", "success", "warn", "error"].includes(levelRaw) ? levelRaw : "info") as LogDoc["level"],
    message,
    edition: asEdition(raw.edition),
    accountLabel: maybeText(raw.accountLabel, 80),
  };
}

function normalizeSwitch(raw: unknown): SwitchDoc | null {
  if (!isRecord(raw)) return null;
  const edition = asEdition(raw.edition);
  const id = text(raw.id, 80);
  if (!edition || !id) return null;
  return {
    id,
    at: maybeText(raw.at, 40) ?? new Date().toISOString(),
    edition,
    fromLabel: maybeText(raw.fromLabel, 80),
    toLabel: maybeText(raw.toLabel, 80),
    reason: text(raw.reason, 300),
  };
}

function normalizeDoc(raw: unknown): HubDoc {
  const doc = defaultDoc();
  if (!isRecord(raw)) return doc;
  if (Array.isArray(raw.accounts)) {
    doc.accounts = raw.accounts.map(normalizeAccount).filter((row): row is AccountDoc => row !== null).slice(0, MAX_ACCOUNTS);
  }
  if (isRecord(raw.activeByEdition)) {
    for (const edition of ["cn", "intl"] as const) {
      const id = maybeText(raw.activeByEdition[edition], 80);
      doc.activeByEdition[edition] = id && doc.accounts.some((row) => row.id === id && row.edition === edition) ? id : null;
    }
  }
  if (isRecord(raw.endpoints)) {
    doc.endpoints = {
      cn: normalizeEndpoint(raw.endpoints.cn),
      intl: normalizeEndpoint(raw.endpoints.intl),
    };
  }
  const timeout = maybeNumber(raw.timeoutMs);
  if (timeout !== null) doc.timeoutMs = Math.max(1_000, Math.min(60_000, Math.trunc(timeout)));
  if (typeof raw.autoSwitch === "boolean") doc.autoSwitch = raw.autoSwitch;
  if (isRecord(raw.imageOverrides)) {
    for (const [key, value] of Object.entries(raw.imageOverrides)) {
      if (typeof value === "boolean" && key.length <= 240) doc.imageOverrides[key] = value;
    }
  }
  if (Array.isArray(raw.models)) {
    const seen = new Set<string>();
    const models: ModelDoc[] = [];
    for (const row of raw.models) {
      const model = normalizeModel(row);
      if (!model || seen.has(model.key)) continue;
      seen.add(model.key);
      models.push(model);
      if (models.length >= MAX_MODELS) break;
    }
    doc.models = models;
  }
  if (isRecord(raw.catalog)) {
    doc.catalog = { cn: normalizeCatalogMeta(raw.catalog.cn), intl: normalizeCatalogMeta(raw.catalog.intl) };
  }
  if (Array.isArray(raw.logs)) {
    doc.logs = raw.logs.map(normalizeLog).filter((row): row is LogDoc => row !== null).slice(0, MAX_LOGS);
  }
  if (Array.isArray(raw.switches)) {
    doc.switches = raw.switches.map(normalizeSwitch).filter((row): row is SwitchDoc => row !== null).slice(0, MAX_SWITCHES);
  }
  if (Array.isArray(raw.dismissedSources)) {
    const seen = new Set<string>();
    const list: string[] = [];
    for (const row of raw.dismissedSources) {
      const id = maybeText(row, 80);
      if (!id || seen.has(id)) continue;
      seen.add(id);
      list.push(id);
      if (list.length >= 100) break;
    }
    doc.dismissedSources = list;
  }
  doc.updatedAt = maybeText(raw.updatedAt, 40) ?? new Date().toISOString();
  return doc;
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

export class HubStore {
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly host: HostLike) {}

  read(): HubDoc {
    return normalizeDoc(this.host.getState());
  }

  async write<T>(mutate: (draft: HubDoc) => T): Promise<T> {
    const run = async (): Promise<T> => {
      const draft = clone(this.read());
      const result = mutate(draft);
      if (draft.logs.length > MAX_LOGS) draft.logs = draft.logs.slice(0, MAX_LOGS);
      if (draft.switches.length > MAX_SWITCHES) draft.switches = draft.switches.slice(0, MAX_SWITCHES);
      if (draft.models.length > MAX_MODELS) draft.models = draft.models.slice(0, MAX_MODELS);
      draft.updatedAt = nowIso();
      await this.host.setState(draft);
      return result;
    };
    const next = this.queue.then(run, run);
    this.queue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  log(message: string): void {
    try {
      this.host.log(message);
    } catch {
      /* 宿主日志失败不影响业务 */
    }
  }
}

export function pushLog(
  doc: HubDoc,
  entry: { kind: LogDoc["kind"]; level: LogDoc["level"]; message: string; edition?: Edition | null; accountLabel?: string | null },
): void {
  doc.logs.unshift({
    id: newId("log"),
    at: nowIso(),
    kind: entry.kind,
    level: entry.level,
    message: entry.message,
    edition: entry.edition ?? null,
    accountLabel: entry.accountLabel ?? null,
  });
}

export function pushSwitch(
  doc: HubDoc,
  entry: { edition: Edition; fromLabel: string | null; toLabel: string | null; reason: string },
): void {
  doc.switches.unshift({
    id: newId("sw"),
    at: nowIso(),
    edition: entry.edition,
    fromLabel: entry.fromLabel,
    toLabel: entry.toLabel,
    reason: entry.reason,
  });
}

export function newId(prefix: string): string {
  const random = Math.random().toString(36).slice(2, 10);
  return `${prefix}-${Date.now().toString(36)}-${random}`;
}

export function nowIso(): string {
  return new Date().toISOString();
}

export function todayLocal(now = new Date()): string {
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}
