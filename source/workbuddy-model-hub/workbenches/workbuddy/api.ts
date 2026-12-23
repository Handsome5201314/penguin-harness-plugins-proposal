/**
 * WorkBuddy Model Hub 的服务端接口。
 *
 * 路由表见 docs/api.md；所有回答都是 JSON，成功 `{ ok: true, ... }`，失败
 * `{ ok: false, error: { code, message, hint, details } }`。没有一条路由会伪造模型、
 * 倍率、签到结果或在线状态；页面拿到的都是服务端真正观察到的东西。
 */
import type { WorkbenchRequest, WorkbenchResponse } from "@prismshadow/penguin-server/plugin";
import {
  CAPABILITIES_BASE,
  EDITION_LABEL,
  EDITIONS,
  LIMITATIONS,
} from "./types.js";
import type {
  AccountStatus,
  AccountView,
  CapabilityView,
  CatalogView,
  ChatProxyView,
  CheckInTodayState,
  Edition,
  EndpointView,
  LogView,
  ModelView,
  Snapshot,
  SwitchView,
} from "./types.js";
import {
  HubStore,
  MAX_ACCOUNTS,
  MAX_TOKEN_LENGTH,
  emptyCatalog,
  newId,
  nowIso,
  pushLog,
  pushSwitch,
  todayLocal,
} from "./store.js";
import type { AccountDoc, HubDoc } from "./store.js";
import {
  describeEnvelopeFailure,
  envelopeFailureKind,
  extractCheckInOutcome,
  failureHint,
  fetchCustomCatalog,
  fetchOfficialCatalog,
  fetchUpstream,
  officialCheckInRequest,
  shouldSwitchAccount,
  validateHttpUrl,
} from "./upstream.js";
import type { OfficialAccount, UpstreamFailure } from "./upstream.js";
import { scanLocalWorkBuddyCredentials } from "./desktop-auth.js";
import type { LocalCredential } from "./desktop-auth.js";
import type { ChatProxyHandle } from "./chat-proxy.js";

type Json = Record<string, unknown>;

export interface LocalScanSummary {
  scannedAt: string;
  supported: boolean;
  detected: number;
  added: number;
  updated: number;
  skippedDismissed: number;
  errors: string[];
}

export interface HubRuntime {
  refreshing: Set<Edition>;
  checkingIn: Set<string>;
  lastLocalScanAt: number;
  localScan: LocalScanSummary | null;
  scanningLocal: boolean;
  chatProxy: ChatProxyHandle | null;
}

const COOLDOWN_MS = 5 * 60 * 1000;
const LOCAL_SCAN_THROTTLE_MS = 8_000;

interface MutationResult {
  status: number;
  code?: string;
  message?: string;
  hint?: string;
  id?: string;
}

function ok(body: Json): WorkbenchResponse {
  return { status: 200, body: { ok: true, ...body } };
}

function fail(status: number, code: string, message: string, hint: string | null = null, details: unknown = null): WorkbenchResponse {
  return { status, body: { ok: false, error: { code, message, hint, details } } };
}

function isRecord(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(value: unknown, max = 400): string {
  return typeof value === "string" ? value.slice(0, max) : "";
}

function asEdition(value: unknown): Edition | null {
  return value === "cn" || value === "intl" ? value : null;
}

function isCooling(account: AccountDoc, nowMs: number): boolean {
  if (!account.cooldownUntil) return false;
  const until = Date.parse(account.cooldownUntil);
  return Number.isFinite(until) && until > nowMs;
}

function usable(account: AccountDoc, nowMs: number): boolean {
  return account.enabled && account.health === "ok" && !isCooling(account, nowMs);
}

function chooseCandidate(doc: HubDoc, edition: Edition, excludeId: string | null, nowMs: number): AccountDoc | null {
  const rows = doc.accounts
    .filter((row) => row.edition === edition && usable(row, nowMs) && row.id !== excludeId)
    .sort((a, b) => a.priority - b.priority || a.addedAt.localeCompare(b.addedAt));
  return rows[0] ?? null;
}

/** 让每个版本的当前账号保持指向一个可用账号；allowSwitch 为 false 时保留原指针，不自动换号。 */
function healActive(doc: HubDoc, edition: Edition, nowMs: number, allowSwitch = true): void {
  if (!allowSwitch) return;
  const currentId = doc.activeByEdition[edition];
  const current = currentId ? doc.accounts.find((row) => row.id === currentId) : undefined;
  if (current && usable(current, nowMs)) return;
  doc.activeByEdition[edition] = chooseCandidate(doc, edition, null, nowMs)?.id ?? null;
}

function candidatesFor(doc: HubDoc, edition: Edition, nowMs: number): AccountDoc[] {
  const activeId = doc.activeByEdition[edition];
  const rows = doc.accounts
    .filter((row) => row.edition === edition && usable(row, nowMs))
    .sort((a, b) => {
      if (a.id === activeId) return -1;
      if (b.id === activeId) return 1;
      return a.priority - b.priority || a.addedAt.localeCompare(b.addedAt);
    });
  return rows;
}

function markAccountFailure(account: AccountDoc, failure: UpstreamFailure): void {
  account.lastCheckedAt = nowIso();
  account.lastError = failure.message;
  if (failure.kind === "auth") {
    account.health = "needs_login";
  } else if (failure.kind === "rate") {
    account.cooldownUntil = new Date(Date.now() + COOLDOWN_MS).toISOString();
  }
}

function accountStatus(account: AccountDoc, doc: HubDoc, nowMs: number): AccountStatus {
  if (!account.enabled) return "disabled";
  if (account.health === "needs_login") return "needs_login";
  if (isCooling(account, nowMs)) return "cooldown";
  if (doc.activeByEdition[account.edition] === account.id) return "active";
  return "idle";
}

function accountView(account: AccountDoc, doc: HubDoc, nowMs: number, today: string): AccountView {
  const status = accountStatus(account, doc, nowMs);
  const todayState: CheckInTodayState =
    account.checkIn.lastDate === today ? (account.checkIn.lastOk === true ? "ok" : "failed") : "none";
  return {
    id: account.id,
    label: account.label,
    edition: account.edition,
    priority: account.priority,
    enabled: account.enabled,
    hasToken: account.token.length > 0,
    status,
    isActive: status === "active",
    cooldownUntil: account.cooldownUntil,
    lastCheckedAt: account.lastCheckedAt,
    lastError: account.lastError,
    addedAt: account.addedAt,
    checkIn: {
      lastDate: account.checkIn.lastDate,
      lastAt: account.checkIn.lastAt,
      lastOk: account.checkIn.lastOk,
      lastMessage: account.checkIn.lastMessage,
      lastReward: account.checkIn.lastReward,
      todayState,
    },
    source: account.source,
    sourceId: account.sourceId,
    nickname: account.nickname,
    uin: account.uin,
    uid: account.uid,
    domain: account.domain,
    tokenExpiresAt: account.tokenExpiresAt,
    lastRefreshAt: account.lastRefreshAt,
  };
}

function modelView(model: HubDoc["models"][number], doc: HubDoc): ModelView {
  const override = typeof doc.imageOverrides[model.key] === "boolean" ? (doc.imageOverrides[model.key] as boolean) : null;
  return {
    key: model.key,
    edition: model.edition,
    id: model.id,
    name: model.name,
    creditMultiplier: model.creditMultiplier,
    imageSupported: model.imageSupported,
    imageEnabled: override !== null ? override : model.imageSupported !== false,
    imageOverride: override,
    accountId: model.accountId,
    accountLabel: model.accountLabel,
    updatedAt: model.updatedAt,
  };
}

function catalogView(meta: HubDoc["catalog"][Edition], modelCount: number): CatalogView {
  const normalizedState: CatalogView["state"] =
    meta.state === "ok" || meta.state === "failed" || meta.state === "never_fetched" ? meta.state : "never_fetched";
  return {
    state: normalizedState,
    lastFetchedAt: meta.lastFetchedAt,
    lastError: meta.lastError,
    lastAccountId: meta.lastAccountId,
    lastAccountLabel: meta.lastAccountLabel,
    lastHttpStatus: meta.lastHttpStatus,
    modelCount,
  };
}

function capabilitiesOf(doc: HubDoc, runtime: HubRuntime | null = null): CapabilityView[] {
  const hasToken = (edition: Edition) => doc.accounts.some((account) => account.edition === edition && account.token.length > 0);
  const catalogEditions = EDITIONS.filter((edition) => doc.endpoints[edition].catalogUrl.length > 0 || hasToken(edition));
  const checkInEditions = EDITIONS.filter((edition) => doc.endpoints[edition].checkInUrl.length > 0 || hasToken(edition));
  const customCatalog = EDITIONS.filter((edition) => doc.endpoints[edition].catalogUrl.length > 0).map((edition) => EDITION_LABEL[edition]);
  const customCheckIn = EDITIONS.filter((edition) => doc.endpoints[edition].checkInUrl.length > 0).map((edition) => EDITION_LABEL[edition]);
  const autoSwitch: CapabilityView = {
    id: "auto-switch",
    label: "失败自动换号",
    state: doc.autoSwitch ? "ready" : "not_applicable",
    detail: doc.autoSwitch
      ? "已开启：刷新目录或签到遇到登录失效、限流或上游错误时，按优先级尝试同版本下一个可用账号。"
      : "已在「连接与限制」中关闭自动换号；失败时只记录，不切换当前账号。",
  };
  const catalog: CapabilityView = {
    id: "catalog-refresh",
    label: "上游目录刷新与积分倍率",
    state: catalogEditions.length > 0 ? "ready" : "not_configured",
    detail:
      catalogEditions.length > 0
        ? `内置 WorkBuddy 官方目录接口，自动跟随本机登录的区域与域名${customCatalog.length > 0 ? `（${customCatalog.join("、")}改用自定义地址）` : ""}；可用版本：${catalogEditions.map((e) => EDITION_LABEL[e]).join("、")}。刷新时按上游返回的真实字段读取积分倍率；缺失显示「—」。`
        : "还没有可用账号：在本机 WorkBuddy 登录后会自动导入账号，随后即可用内置官方目录接口刷新模型与积分倍率。",
  };
  const checkIn: CapabilityView = {
    id: "manual-checkin",
    label: "手动每日签到",
    state: checkInEditions.length > 0 ? "ready" : "not_configured",
    detail:
      checkInEditions.length > 0
        ? `内置 WorkBuddy 官方签到接口${customCheckIn.length > 0 ? `（${customCheckIn.join("、")}改用自定义地址）` : ""}，只在你点击按钮时发起请求，不创建定时任务。`
        : "还没有可用账号：在本机 WorkBuddy 登录并自动导入后，才能发起手动签到。",
  };
  const proxyInfo = runtime?.chatProxy ? runtime.chatProxy.info() : null;
  const modelRegistration: CapabilityView = {
    id: "model-registration",
    label: "同步到 Project 模型库",
    state: doc.models.length > 0 ? "ready" : "not_configured",
    detail:
      doc.models.length > 0
        ? `工作台会把当前目录（${doc.models.length} 个模型）写入 Project 模型表的 workbuddy 分组，provider 指向本地聊天代理；之后在 Agent 对话的模型选择器里即可选择 WorkBuddy 模型。`
        : "目录里还没有模型：先在「模型目录」刷新 WorkBuddy 官方目录，再点击「同步到模型库」。",
  };
  const chatProxy: CapabilityView = {
    id: "chat-proxy",
    label: "本地 OpenAI 兼容聊天代理",
    state: proxyInfo?.running ? "ready" : "not_configured",
    detail: proxyInfo?.running && proxyInfo.baseUrl
      ? `监听 ${proxyInfo.baseUrl}（仅回环）；用占位密钥 ${proxyInfo.apiKey} 调用，按账号池与自动换号转发到 WorkBuddy 上游；workbuddy-cli 转交给 ${proxyInfo.legacyBridgeUrl}。`
      : `本地聊天代理未运行${proxyInfo?.lastError ? `：${proxyInfo?.lastError}` : "（服务端模块尚未监听回环端口）"}；请重启服务后再试。`,
  };
  const byId = new Map<string, CapabilityView>();
  for (const row of CAPABILITIES_BASE) byId.set(row.id, row);
  byId.set(catalog.id, catalog);
  byId.set(autoSwitch.id, autoSwitch);
  byId.set(checkIn.id, checkIn);
  byId.set(modelRegistration.id, modelRegistration);
  byId.set(chatProxy.id, chatProxy);
  const order = [
    "account-pool",
    "local-login-import",
    "catalog-refresh",
    "model-registration",
    "chat-proxy",
    "auto-switch",
    "manual-checkin",
    "image-toggle",
    "readonly-capsule",
    "dsh-runtime",
    "host-input-capsule",
  ];
  const rows: CapabilityView[] = [];
  for (const id of order) {
    const row = byId.get(id);
    if (row) rows.push(row);
  }
  return rows;
}

function snapshotOf(store: HubStore, runtime: HubRuntime | null = null): Snapshot {
  const doc = store.read();
  const now = new Date();
  const today = todayLocal(now);
  const nowMs = now.getTime();
  const accounts = doc.accounts.map((account) => accountView(account, doc, nowMs, today));
  const models = doc.models.map((model) => modelView(model, doc));
  const catalog = {
    cn: catalogView(doc.catalog.cn, doc.models.filter((model) => model.edition === "cn").length),
    intl: catalogView(doc.catalog.intl, doc.models.filter((model) => model.edition === "intl").length),
  };
  const logs: LogView[] = doc.logs.map((row) => ({ ...row }));
  const switches: SwitchView[] = doc.switches.map((row) => ({ ...row }));
  const endpoints: Record<Edition, EndpointView> = {
    cn: { catalogUrl: doc.endpoints.cn.catalogUrl, checkInUrl: doc.endpoints.cn.checkInUrl },
    intl: { catalogUrl: doc.endpoints.intl.catalogUrl, checkInUrl: doc.endpoints.intl.checkInUrl },
  };
  const importedLocal = accounts.filter((row) => row.source === "local").length;
  const lastScan = runtime?.localScan ?? null;
  const chatProxy: ChatProxyView = runtime?.chatProxy
    ? runtime.chatProxy.info()
    : {
        running: false,
        port: null,
        baseUrl: null,
        provider: "workbuddy",
        apiKey: "wb-hub-local",
        requests: 0,
        failovers: 0,
        lastAt: null,
        lastModel: null,
        lastAccountLabel: null,
        lastError: null,
        legacyBridgeUrl: "http://127.0.0.1:7370",
      };
  return {
    now: now.toISOString(),
    today,
    settings: { endpoints, timeoutMs: doc.timeoutMs, autoSwitch: doc.autoSwitch },
    accounts,
    activeByEdition: { cn: doc.activeByEdition.cn, intl: doc.activeByEdition.intl },
    models,
    catalog,
    logs,
    switches,
    chatProxy,
    capabilities: capabilitiesOf(doc, runtime),
    limitations: LIMITATIONS.map((row) => ({ ...row })),
    local: {
      scannedAt: lastScan?.scannedAt ?? null,
      detected: lastScan?.detected ?? importedLocal,
      imported: importedLocal,
      errors: lastScan?.errors ?? [],
    },
    counts: {
      accounts: accounts.length,
      enabled: accounts.filter((row) => row.enabled).length,
      models: models.length,
      withMultiplier: models.filter((row) => row.creditMultiplier !== null).length,
      checkedInToday: accounts.filter((row) => row.checkIn.todayState === "ok").length,
    },
  };
}

/* ------------------------------------------------------------------ local WorkBuddy login sync */

function localLabelOf(credential: LocalCredential): string {
  const nickname = credential.nickname.trim();
  if (nickname) return nickname.slice(0, 80);
  if (credential.uin.trim()) return `本机 WorkBuddy ${credential.uin.trim()}`.slice(0, 80);
  if (credential.uid.trim()) return `本机 WorkBuddy ${credential.uid.trim().slice(0, 8)}`.slice(0, 80);
  return "本机 WorkBuddy 登录";
}

function sameText(a: string | null, b: string | null): boolean {
  return (a ?? "") === (b ?? "");
}

/**
 * 扫描本机 WorkBuddy 登录文件并同步到账号池：新增 / 更新令牌与账号信息，保留用户在页面上改过的
 * 标签、优先级、启用状态与签到记录。只写账号池，不写任何 WorkBuddy 登录文件，也不把令牌写进日志。
 */
async function syncLocalAccounts(
  store: HubStore,
  runtime: HubRuntime,
  opts: { force?: boolean; includeDismissed?: boolean; trigger?: string } = {},
): Promise<LocalScanSummary> {
  const nowMs = Date.now();
  if (!opts.force && runtime.localScan && nowMs - runtime.lastLocalScanAt < LOCAL_SCAN_THROTTLE_MS) {
    return runtime.localScan;
  }
  if (runtime.scanningLocal) {
    return (
      runtime.localScan ?? {
        scannedAt: new Date(nowMs).toISOString(),
        supported: true,
        detected: 0,
        added: 0,
        updated: 0,
        skippedDismissed: 0,
        errors: [],
      }
    );
  }
  runtime.scanningLocal = true;
  try {
    const scan = await scanLocalWorkBuddyCredentials();
    let added = 0;
    let updated = 0;
    let skippedDismissed = 0;
    const extraErrors: string[] = [];
    const extraLogs: Array<{ level: "info" | "success" | "warn"; message: string; edition: Edition | null; accountLabel: string | null }> = [];

    if (scan.credentials.length > 0 || opts.includeDismissed) {
      await store.write((doc) => {
        if (opts.includeDismissed && doc.dismissedSources.length > 0) doc.dismissedSources = [];
        const stamp = nowIso();
        for (const credential of scan.credentials) {
          if (!opts.includeDismissed && doc.dismissedSources.includes(credential.sourceId)) {
            skippedDismissed += 1;
            continue;
          }
          let found = doc.accounts.find((row) => row.source === "local" && row.sourceId === credential.sourceId);
          if (!found) {
            found = doc.accounts.find((row) => row.id === `local-${credential.sourceId}`);
          }
          const tokenExpiresAt = credential.expiresAtMs > 0 ? new Date(credential.expiresAtMs).toISOString() : null;
          const lastRefreshAt =
            credential.lastRefreshAtMs !== null && credential.lastRefreshAtMs > 0
              ? new Date(credential.lastRefreshAtMs).toISOString()
              : null;
          const domain = credential.domain || null;
          const uid = credential.uid || null;
          const uin = credential.uin || null;
          const enterpriseId = credential.enterpriseId || null;
          const nickname = credential.nickname || null;

          if (found) {
            let changed = false;
            if (found.token !== credential.accessToken) {
              found.token = credential.accessToken.slice(0, MAX_TOKEN_LENGTH);
              found.health = "ok";
              found.lastError = null;
              found.cooldownUntil = null;
              changed = true;
            } else if (opts.trigger === "manual" && found.health === "needs_login") {
              // 用户手动重新扫描、且本机确实有这个登录：令牌没变也给它一次重新验证的机会。
              found.health = "ok";
              found.lastError = null;
              healActive(doc, found.edition, Date.now());
              changed = true;
            }
            if (found.edition !== credential.edition) {
              const oldEdition = found.edition;
              found.edition = credential.edition;
              if (doc.activeByEdition[oldEdition] === found.id) doc.activeByEdition[oldEdition] = null;
              healActive(doc, oldEdition, Date.now());
              healActive(doc, credential.edition, Date.now());
              changed = true;
            }
            if (!sameText(found.sourceId, credential.sourceId)) {
              found.sourceId = credential.sourceId;
              changed = true;
            }
            if (!sameText(found.domain, domain)) {
              found.domain = domain;
              changed = true;
            }
            if (!sameText(found.uid, uid)) {
              found.uid = uid;
              changed = true;
            }
            if (!sameText(found.uin, uin)) {
              found.uin = uin;
              changed = true;
            }
            if (!sameText(found.enterpriseId, enterpriseId)) {
              found.enterpriseId = enterpriseId;
              changed = true;
            }
            if (!sameText(found.nickname, nickname)) {
              found.nickname = nickname;
              changed = true;
            }
            if (!sameText(found.tokenExpiresAt, tokenExpiresAt)) {
              found.tokenExpiresAt = tokenExpiresAt;
              changed = true;
            }
            if (!sameText(found.lastRefreshAt, lastRefreshAt)) {
              found.lastRefreshAt = lastRefreshAt;
              changed = true;
            }
            if (changed) updated += 1;
            continue;
          }
          if (doc.accounts.length >= MAX_ACCOUNTS) {
            extraErrors.push(`账号池已达 ${MAX_ACCOUNTS} 个上限，未能导入「${localLabelOf(credential)}」`);
            continue;
          }
          const id = `local-${credential.sourceId}`;
          if (doc.accounts.some((row) => row.id === id)) {
            // 极端的 id 冲突：加后缀保证唯一，下一次扫描按 sourceId 仍能匹配到它。
            extraErrors.push(`账号 id 冲突，未能导入「${localLabelOf(credential)}」`);
            continue;
          }
          const created: AccountDoc = {
            id,
            label: localLabelOf(credential),
            edition: credential.edition,
            priority: 10,
            enabled: true,
            token: credential.accessToken.slice(0, MAX_TOKEN_LENGTH),
            addedAt: stamp,
            health: "ok",
            cooldownUntil: null,
            lastCheckedAt: null,
            lastError: null,
            checkIn: { lastDate: null, lastAt: null, lastOk: null, lastMessage: null, lastReward: null },
            source: "local",
            sourceId: credential.sourceId,
            domain,
            uid,
            uin,
            enterpriseId,
            nickname,
            tokenExpiresAt,
            lastRefreshAt,
          };
          doc.accounts.push(created);
          added += 1;
          healActive(doc, credential.edition, Date.now());
          extraLogs.push({
            level: "success",
            message: `从本机 WorkBuddy 登录导入账号「${created.label}」（${EDITION_LABEL[created.edition]}）`,
            edition: created.edition,
            accountLabel: created.label,
          });
        }
        if (added > 0 || updated > 0) {
          pushLog(doc, {
            kind: "account",
            level: added > 0 ? "success" : "info",
            message: `本机 WorkBuddy 登录同步：新增 ${added} 个账号${updated > 0 ? `，更新 ${updated} 个` : ""}${skippedDismissed > 0 ? `，跳过 ${skippedDismissed} 个已移除账号` : ""}`,
          });
        }
        for (const entry of extraLogs) {
          pushLog(doc, { kind: "account", level: entry.level, message: entry.message, edition: entry.edition, accountLabel: entry.accountLabel });
        }
      });
    }

    const summary: LocalScanSummary = {
      scannedAt: scan.scannedAt,
      supported: scan.supported,
      detected: scan.credentials.length,
      added,
      updated,
      skippedDismissed,
      errors: [...new Set([...scan.errors, ...extraErrors])].slice(0, 8),
    };
    runtime.localScan = summary;
    runtime.lastLocalScanAt = Date.now();
    return summary;
  } catch (error) {
    const message = error instanceof Error ? error.message : "扫描本机 WorkBuddy 登录失败";
    const summary: LocalScanSummary = {
      scannedAt: new Date().toISOString(),
      supported: ["win32", "darwin", "linux"].includes(process.platform),
      detected: 0,
      added: 0,
      updated: 0,
      skippedDismissed: 0,
      errors: [message],
    };
    runtime.localScan = summary;
    runtime.lastLocalScanAt = Date.now();
    return summary;
  } finally {
    runtime.scanningLocal = false;
  }
}

/** 供聊天代理使用：重新读取本机登录。force 为 false 时沿用 8 秒节流。 */
export async function rescanLocalLogin(store: HubStore, runtime: HubRuntime, force: boolean): Promise<void> {
  await syncLocalAccounts(store, runtime, { force, trigger: "chat" });
}

/* ------------------------------------------------------------------ settings */

async function saveSettings(store: HubStore, body: Json): Promise<WorkbenchResponse> {
  const inputEndpoints = isRecord(body.endpoints) ? body.endpoints : null;
  const updates: Partial<Record<Edition, { catalogUrl: string; checkInUrl: string }>> = {};
  for (const edition of EDITIONS) {
    if (!inputEndpoints) continue;
    const incoming = inputEndpoints[edition];
    if (!isRecord(incoming)) continue;
    const before = store.read().endpoints[edition];
    let catalogUrl = before.catalogUrl;
    let checkInUrl = before.checkInUrl;
    for (const field of ["catalogUrl", "checkInUrl"] as const) {
      if (typeof incoming[field] !== "string") continue;
      const trimmed = (incoming[field] as string).trim();
      if (!trimmed) {
        if (field === "catalogUrl") catalogUrl = "";
        else checkInUrl = "";
        continue;
      }
      const valid = validateHttpUrl(trimmed);
      if (!valid) {
        return fail(400, "bad_url", `${EDITION_LABEL[edition]}的上游${field === "catalogUrl" ? "目录" : "签到"}地址不是可用的 http/https 地址。`, "填写以 http:// 或 https:// 开头的完整地址。");
      }
      if (field === "catalogUrl") catalogUrl = valid;
      else checkInUrl = valid;
    }
    updates[edition] = { catalogUrl, checkInUrl };
  }
  let timeoutValue: number | null = null;
  if (body.timeoutMs !== undefined) {
    const raw = body.timeoutMs;
    const parsed = typeof raw === "number" ? raw : typeof raw === "string" && raw.trim() ? Number(raw) : NaN;
    if (!Number.isFinite(parsed)) {
      return fail(400, "bad_timeout", "timeoutMs 需要是 1000 到 60000 之间的数字。");
    }
    timeoutValue = Math.max(1_000, Math.min(60_000, Math.trunc(parsed)));
  }
  const autoSwitch = typeof body.autoSwitch === "boolean" ? body.autoSwitch : null;
  const hasEndpointField = inputEndpoints !== null && EDITIONS.some((edition) => isRecord(inputEndpoints[edition]));
  if (!hasEndpointField && body.timeoutMs === undefined && autoSwitch === null) {
    return fail(400, "empty_settings", "没有要保存的设置项。");
  }
  await store.write((doc) => {
    const changed: string[] = [];
    for (const edition of EDITIONS) {
      const next = updates[edition];
      if (!next) continue;
      const before = doc.endpoints[edition];
      if (next.catalogUrl !== before.catalogUrl) {
        changed.push(`${EDITION_LABEL[edition]}目录地址${next.catalogUrl ? "（自定义）" : "（恢复自动）"}`);
        // 地址变了（自定义 ↔ 自动或换了自定义地址）：清掉旧目录留下的模型，等待重新刷新。
        doc.models = doc.models.filter((model) => model.edition !== edition);
        doc.catalog[edition] = emptyCatalog();
      }
      if (next.checkInUrl !== before.checkInUrl) changed.push(`${EDITION_LABEL[edition]}签到地址${next.checkInUrl ? "（自定义）" : "（恢复自动）"}`);
      doc.endpoints[edition] = { catalogUrl: next.catalogUrl, checkInUrl: next.checkInUrl };
    }
    if (timeoutValue !== null) {
      if (timeoutValue !== doc.timeoutMs) {
        doc.timeoutMs = timeoutValue;
        changed.push(`超时时间 ${timeoutValue}ms`);
      }
    }
    if (autoSwitch !== null && autoSwitch !== doc.autoSwitch) {
      doc.autoSwitch = autoSwitch;
      changed.push(autoSwitch ? "自动换号开启" : "自动换号关闭");
    }
    if (changed.length > 0) {
      pushLog(doc, { kind: "settings", level: "info", message: `更新设置：${changed.join("、")}` });
    }
  });
  return ok({ snapshot: snapshotOf(store) });
}

/* ------------------------------------------------------------------ accounts */

function priorityOf(value: unknown, fallback: number): number {
  const parsed = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(1, Math.min(99, Math.trunc(parsed)));
}

async function upsertAccount(store: HubStore, body: Json): Promise<WorkbenchResponse> {
  const id = text(body.id, 80).trim();
  const label = text(body.label, 80).trim();
  const edition = asEdition(body.edition);
  if (!label) return fail(400, "label_required", "账号标签不能为空。", "给账号起一个便于辨认的名字，例如「国内主号」。");
  if (!edition) return fail(400, "bad_edition", "账号版本只能是国内版（cn）或国际版（intl）。");
  const tokenInput = typeof body.token === "string" ? body.token.trim() : "";
  const clearToken = body.clearToken === true;

  const outcome = await store.write<MutationResult>((doc) => {
    const now = nowIso();
    if (id) {
      const found = doc.accounts.find((row) => row.id === id);
      if (!found) return { status: 404, code: "no_account", message: "账号池里没有这个账号。" };
      const oldEdition = found.edition;
      found.label = label;
      found.edition = edition;
      found.priority = priorityOf(body.priority, found.priority);
      if (clearToken) found.token = "";
      if (tokenInput) {
        found.token = tokenInput.slice(0, MAX_TOKEN_LENGTH);
        found.health = "ok";
        found.lastError = null;
        found.cooldownUntil = null;
      }
      if (oldEdition !== edition && doc.activeByEdition[oldEdition] === found.id) {
        doc.activeByEdition[oldEdition] = null;
      }
      healActive(doc, oldEdition, Date.now());
      healActive(doc, edition, Date.now());
      pushLog(doc, {
        kind: "account",
        level: "info",
        message: `更新账号「${found.label}」（${EDITION_LABEL[found.edition]}）${tokenInput ? "并更新访问令牌" : ""}`,
        edition: found.edition,
        accountLabel: found.label,
      });
      return { status: 200, id: found.id };
    }
    if (doc.accounts.length >= MAX_ACCOUNTS) {
      return { status: 400, code: "too_many_accounts", message: `账号池最多 ${MAX_ACCOUNTS} 个账号。` };
    }
    const created: AccountDoc = {
      id: newId("acct"),
      label,
      edition,
      priority: priorityOf(body.priority, 10),
      enabled: true,
      token: tokenInput.slice(0, MAX_TOKEN_LENGTH),
      addedAt: now,
      health: "ok",
      cooldownUntil: null,
      lastCheckedAt: null,
      lastError: null,
      checkIn: { lastDate: null, lastAt: null, lastOk: null, lastMessage: null, lastReward: null },
      source: "manual",
      sourceId: null,
      domain: null,
      uid: null,
      uin: null,
      enterpriseId: null,
      nickname: null,
      tokenExpiresAt: null,
      lastRefreshAt: null,
    };
    doc.accounts.push(created);
    healActive(doc, edition, Date.now());
    pushLog(doc, {
      kind: "account",
      level: "success",
      message: `添加账号「${created.label}」（${EDITION_LABEL[created.edition]}，优先级 ${created.priority}）`,
      edition: created.edition,
      accountLabel: created.label,
    });
    return { status: 200, id: created.id };
  });
  if (outcome.status !== 200) return fail(outcome.status, String(outcome.code ?? "error"), String(outcome.message ?? "保存失败"));
  return ok({ id: outcome.id, snapshot: snapshotOf(store) });
}

async function toggleAccount(store: HubStore, accountId: string, body: Json): Promise<WorkbenchResponse> {
  const outcome = await store.write<MutationResult>((doc) => {
    const found = doc.accounts.find((row) => row.id === accountId);
    if (!found) return { status: 404, code: "no_account", message: "账号池里没有这个账号。" };
    const nextEnabled = typeof body.enabled === "boolean" ? body.enabled : !found.enabled;
    found.enabled = nextEnabled;
    if (!nextEnabled && doc.activeByEdition[found.edition] === found.id) {
      doc.activeByEdition[found.edition] = null;
    }
    healActive(doc, found.edition, Date.now());
    pushLog(doc, {
      kind: "account",
      level: "info",
      message: `${nextEnabled ? "启用" : "停用"}账号「${found.label}」`,
      edition: found.edition,
      accountLabel: found.label,
    });
    return { status: 200 };
  });
  if (outcome.status !== 200) return fail(outcome.status, String(outcome.code ?? "error"), String(outcome.message ?? "操作失败"));
  return ok({ snapshot: snapshotOf(store) });
}

async function activateAccount(store: HubStore, accountId: string): Promise<WorkbenchResponse> {
  const outcome = await store.write<MutationResult>((doc) => {
    const found = doc.accounts.find((row) => row.id === accountId);
    if (!found) return { status: 404, code: "no_account", message: "账号池里没有这个账号。" };
    if (!found.enabled) return { status: 409, code: "disabled", message: "已停用的账号不能设为当前账号。", hint: "先启用这个账号。" };
    if (found.health === "needs_login") {
      return {
        status: 409,
        code: "needs_login",
        message: "这个账号需要重新登录后才能设为当前账号。",
        hint: found.source === "local" ? "在本机 WorkBuddy 重新登录后重新扫描，或在账号池里更新它的访问令牌。" : "在账号池里更新它的访问令牌。",
      };
    }
    if (isCooling(found, Date.now())) {
      return { status: 409, code: "cooldown", message: "这个账号正在冷却中，暂时不能设为当前账号。", hint: `冷却到 ${found.cooldownUntil ?? "稍后"}。` };
    }
    doc.activeByEdition[found.edition] = found.id;
    pushLog(doc, {
      kind: "account",
      level: "info",
      message: `设为当前账号：「${found.label}」（${EDITION_LABEL[found.edition]}）`,
      edition: found.edition,
      accountLabel: found.label,
    });
    return { status: 200 };
  });
  if (outcome.status !== 200) {
    return fail(outcome.status, String(outcome.code ?? "error"), String(outcome.message ?? "操作失败"), typeof outcome.hint === "string" ? outcome.hint : null);
  }
  return ok({ snapshot: snapshotOf(store) });
}

async function deleteAccount(store: HubStore, accountId: string): Promise<WorkbenchResponse> {
  const outcome = await store.write<MutationResult>((doc) => {
    const found = doc.accounts.find((row) => row.id === accountId);
    if (!found) return { status: 404, code: "no_account", message: "账号池里没有这个账号。" };
    doc.accounts = doc.accounts.filter((row) => row.id !== accountId);
    if (doc.activeByEdition[found.edition] === accountId) doc.activeByEdition[found.edition] = null;
    let dismissedNote = "";
    if (found.source === "local" && found.sourceId) {
      if (!doc.dismissedSources.includes(found.sourceId)) doc.dismissedSources.push(found.sourceId);
      if (doc.dismissedSources.length > 100) doc.dismissedSources = doc.dismissedSources.slice(-100);
      dismissedNote = "；它来自本机 WorkBuddy 登录，自动扫描不再导入，可在「重新扫描本机登录」时恢复";
    }
    healActive(doc, found.edition, Date.now());
    pushLog(doc, {
      kind: "account",
      level: "warn",
      message: `移除账号「${found.label}」（${EDITION_LABEL[found.edition]}）；最近一次目录读数保留到下次刷新${dismissedNote}`,
      edition: found.edition,
      accountLabel: found.label,
    });
    return { status: 200 };
  });
  if (outcome.status !== 200) return fail(outcome.status, String(outcome.code ?? "error"), String(outcome.message ?? "操作失败"));
  return ok({ snapshot: snapshotOf(store) });
}

/* ------------------------------------------------------------------ image toggles */

async function toggleImage(store: HubStore, body: Json): Promise<WorkbenchResponse> {
  const edition = asEdition(body.edition);
  const modelId = text(body.modelId, 200).trim();
  if (!edition || !modelId) return fail(400, "bad_model", "缺少版本或模型 id。");
  if (typeof body.enabled !== "boolean") return fail(400, "bad_toggle", "enabled 必须是布尔值。");
  const enabled = body.enabled;
  const outcome = await store.write<MutationResult>((doc) => {
    const model = doc.models.find((row) => row.edition === edition && row.id === modelId);
    if (!model) return { status: 404, code: "no_model", message: "目录里没有这个模型，可能尚未刷新或已被移除。", hint: "先刷新该版本的上游目录。" };
    doc.imageOverrides[model.key] = enabled;
    pushLog(doc, {
      kind: "image",
      level: "info",
      message: `模型「${model.name}」图片输入：${enabled ? "开启" : "关闭"}`,
      edition,
      accountLabel: model.accountLabel,
    });
    return { status: 200 };
  });
  if (outcome.status !== 200) {
    return fail(outcome.status, String(outcome.code ?? "error"), String(outcome.message ?? "操作失败"), typeof outcome.hint === "string" ? outcome.hint : null);
  }
  return ok({ snapshot: snapshotOf(store) });
}

/* ------------------------------------------------------------------ catalog refresh */

interface RefreshOutcome {
  ok: boolean;
  status: number;
  code?: string;
  message?: string;
  hint?: string | null;
  count?: number;
  accountLabel?: string | null;
  switched?: boolean;
}

function officialAccountOf(account: AccountDoc): OfficialAccount {
  return { token: account.token, domain: account.domain, uid: account.uid, enterpriseId: account.enterpriseId };
}

async function refreshEdition(store: HubStore, runtime: HubRuntime, edition: Edition): Promise<RefreshOutcome> {
  await syncLocalAccounts(store, runtime, { force: false, trigger: "refresh" });
  const initial = store.read();
  // 留空 = 自动使用内置 WorkBuddy 官方接口；非空 = 用户指定的自定义地址。
  const customCatalogUrl = initial.endpoints[edition].catalogUrl;
  if (runtime.refreshing.has(edition)) {
    return { ok: false, status: 409, code: "busy", message: "正在刷新这个版本的目录，请稍候。", hint: null };
  }
  runtime.refreshing.add(edition);
  try {
    const doc = initial;
    const nowMs = Date.now();
    let candidates = candidatesFor(doc, edition, nowMs);
    if (!doc.autoSwitch) {
      const active = doc.accounts.find((row) => row.id === doc.activeByEdition[edition]);
      candidates = active && usable(active, nowMs) ? [active] : [];
    }
    if (candidates.length === 0) {
      return {
        ok: false,
        status: 400,
        code: "no_account",
        message:
          !doc.autoSwitch && doc.accounts.some((row) => row.edition === edition && row.enabled)
            ? "当前账号不可用，且自动换号已关闭。"
            : `${EDITION_LABEL[edition]}没有可用账号（需要已启用、未失效、不在冷却中）。`,
        hint: "在本机 WorkBuddy 登录该版本后在「账号池」重新扫描，或添加/修复一个该版本的账号，或在连接设置里开启自动换号。",
      };
    }
    const initialActive = doc.accounts.find((row) => row.id === doc.activeByEdition[edition]) ?? null;
    let lastFailure: UpstreamFailure | null = null;
    let lastAccount: AccountDoc | null = null;
    let previousLabel: string | null = initialActive?.label ?? null;
    let previousId: string | null = initialActive?.id ?? null;
    let switchedAny = false;
    const attempts: string[] = [];

    for (const candidate of candidates) {
      // 每次尝试前重新读账号，并发请求改过状态或令牌时不再用过期的候选。
      const fresh = store.read().accounts.find((row) => row.id === candidate.id);
      if (!fresh || !usable(fresh, Date.now())) {
        lastFailure = { ok: false, kind: "http", status: 409, message: "候选账号当前不可用，已跳过" };
        lastAccount = candidate;
        attempts.push(`${candidate.label}：当前不可用，已跳过`);
        continue;
      }
      if (doc.autoSwitch && previousId !== null && previousId !== fresh.id) {
        const fromLabel = previousLabel;
        const reason = lastFailure?.message ?? "当前账号不可用";
        await store.write((draft) => {
          draft.activeByEdition[edition] = fresh.id;
          pushSwitch(draft, { edition, fromLabel, toLabel: fresh.label, reason });
          pushLog(draft, {
            kind: "switch",
            level: "warn",
            message: `自动换号：${fromLabel ?? "—"} → ${fresh.label}（${reason}）`,
            edition,
            accountLabel: fresh.label,
          });
        });
        switchedAny = true;
      }
      const result = customCatalogUrl
        ? await fetchCustomCatalog(customCatalogUrl, fresh.token, initial.timeoutMs)
        : await fetchOfficialCatalog(officialAccountOf(fresh), edition, initial.timeoutMs);
      if (result.ok) {
        const now = nowIso();
        const models = result.models.map((model) => ({
          key: `${edition}:${model.id}`,
          edition,
          id: model.id,
          name: model.name,
          creditMultiplier: model.creditMultiplier,
          imageSupported: model.imageSupported,
          accountId: fresh.id,
          accountLabel: fresh.label,
          updatedAt: now,
        }));
        const switched = switchedAny;
        await store.write((draft) => {
          const account = draft.accounts.find((row) => row.id === fresh.id);
          if (account) {
            account.health = "ok";
            account.cooldownUntil = null;
            account.lastCheckedAt = now;
            account.lastError = null;
          }
          draft.activeByEdition[edition] = fresh.id;
          draft.models = [...draft.models.filter((model) => model.edition !== edition), ...models];
          draft.catalog[edition] = {
            state: "ok",
            lastFetchedAt: now,
            lastError: null,
            lastAccountId: fresh.id,
            lastAccountLabel: fresh.label,
            lastHttpStatus: result.status,
          };
          pushLog(draft, {
            kind: "refresh",
            level: "success",
            message: `刷新成功：${models.length} 个模型${switched ? `（已自动换号到「${fresh.label}」）` : ""}`,
            edition,
            accountLabel: fresh.label,
          });
        });
        return { ok: true, status: 200, count: models.length, accountLabel: fresh.label, switched };
      }

      lastFailure = result;
      lastAccount = fresh;
      attempts.push(`${fresh.label}：${result.message}`);
      await store.write((draft) => {
        const account = draft.accounts.find((row) => row.id === fresh.id);
        if (account) markAccountFailure(account, result);
        pushLog(draft, {
          kind: "refresh",
          level: "error",
          message: `读取目录失败：${result.message}`,
          edition,
          accountLabel: fresh.label,
        });
      });
      previousLabel = fresh.label;
      previousId = fresh.id;
      if (!shouldSwitchAccount(result.kind)) break;
    }

    const failure = lastFailure ?? { ok: false as const, kind: "shape" as const, status: null, message: "刷新失败" };
    const hadModels = store.read().models.some((model) => model.edition === edition);
    await store.write((draft) => {
      draft.catalog[edition] = {
        state: "failed",
        lastFetchedAt: nowIso(),
        lastError: failure.message,
        lastAccountId: lastAccount?.id ?? null,
        lastAccountLabel: lastAccount?.label ?? null,
        lastHttpStatus: failure.status,
      };
      healActive(draft, edition, Date.now(), draft.autoSwitch);
      pushLog(draft, {
        kind: "refresh",
        level: "error",
        message: `刷新${EDITION_LABEL[edition]}目录失败${hadModels ? "，未清除上一次成功读取的目录" : ""}：${failure.message}`,
        edition,
        accountLabel: lastAccount?.label ?? null,
      });
    });
    return {
      ok: false,
      status: 502,
      code: "refresh_failed",
      message: `刷新${EDITION_LABEL[edition]}目录失败：${failure.message}`,
      hint: `${failureHint(failure.kind)}${attempts.length > 1 ? ` 已尝试 ${attempts.length} 个账号。` : ""}`,
    };
  } finally {
    runtime.refreshing.delete(edition);
  }
}

/* ------------------------------------------------------------------ manual check-in */

function checkInSuccessMessage(outcome: { message: string; reward: number | null }): string {
  return outcome.reward !== null ? `${outcome.message}（积分奖励：${outcome.reward}）` : outcome.message;
}

async function attemptCheckIn(
  store: HubStore,
  account: AccountDoc,
  endpoint: string,
  timeoutMs: number,
  today: string,
): Promise<{ ok: true; message: string; reward: number | null } | { ok: false; failure: UpstreamFailure }> {
  // endpoint 为空 = 使用内置 WorkBuddy 官方签到接口；非空 = 用户自定义地址。
  const request = endpoint
    ? { url: endpoint, headers: {} as Record<string, string> }
    : officialCheckInRequest(officialAccountOf(account), account.edition);
  const result = await fetchUpstream(request.url, {
    token: account.token,
    method: "POST",
    body: {},
    timeoutMs,
    ...(Object.keys(request.headers).length > 0 ? { headers: request.headers } : {}),
  });
  if (!result.ok) return { ok: false, failure: result };
  const outcome = extractCheckInOutcome(result.json);
  const record = isRecord(result.json) ? result.json : null;
  const envelope = describeEnvelopeFailure(result.json);
  const explicitFailure = envelope !== null || (record !== null && (record.ok === false || record.success === false));
  if (explicitFailure) {
    const message = envelope?.message ?? outcome.message;
    const kind = envelope ? envelopeFailureKind(envelope.code, message, result.status) : result.status === 429 ? "rate" : "http";
    return {
      ok: false,
      failure: { ok: false, kind, status: result.status, message },
    };
  }
  const now = nowIso();
  await store.write((draft) => {
    const found = draft.accounts.find((row) => row.id === account.id);
    if (!found) return;
    found.checkIn = {
      lastDate: today,
      lastAt: now,
      lastOk: true,
      lastMessage: outcome.message,
      lastReward: outcome.reward,
    };
    found.lastCheckedAt = now;
    found.lastError = null;
    pushLog(draft, {
      kind: "checkin",
      level: "success",
      message: `签到成功：${checkInSuccessMessage(outcome)}`,
      edition: found.edition,
      accountLabel: found.label,
    });
  });
  return { ok: true, message: outcome.message, reward: outcome.reward };
}

async function recordCheckInFailure(
  store: HubStore,
  account: AccountDoc,
  failure: UpstreamFailure,
  today: string,
  allowSwitch: boolean,
): Promise<void> {
  const now = nowIso();
  await store.write((draft) => {
    const found = draft.accounts.find((row) => row.id === account.id);
    if (!found) return;
    markAccountFailure(found, failure);
    found.checkIn = {
      lastDate: today,
      lastAt: now,
      lastOk: false,
      lastMessage: failure.message,
      lastReward: null,
    };
    healActive(draft, found.edition, Date.now(), allowSwitch);
    pushLog(draft, {
      kind: "checkin",
      level: "error",
      message: `签到失败：${failure.message}`,
      edition: found.edition,
      accountLabel: found.label,
    });
  });
}

async function checkInExplicit(store: HubStore, runtime: HubRuntime, accountId: string): Promise<WorkbenchResponse> {
  await syncLocalAccounts(store, runtime, { force: false, trigger: "checkin" });
  const doc = store.read();
  const account = doc.accounts.find((row) => row.id === accountId);
  if (!account) return fail(404, "no_account", "账号池里没有这个账号。");
  if (!account.enabled) return fail(409, "disabled", "已停用的账号不能签到。", "先启用这个账号。");
  const today = todayLocal();
  if (account.checkIn.lastDate === today && account.checkIn.lastOk === true) {
    return ok({
      already: true,
      accountId: account.id,
      accountLabel: account.label,
      message: "今天已经签到过了。",
      snapshot: snapshotOf(store, runtime),
    });
  }
  if (account.health === "needs_login") {
    return fail(
      409,
      "needs_login",
      "这个账号需要重新登录后才能签到。",
      account.source === "local" ? "在本机 WorkBuddy 重新登录后重新扫描，或在「账号池」更新它的访问令牌。" : "在「账号池」更新它的访问令牌。",
    );
  }
  if (isCooling(account, Date.now())) {
    return fail(409, "cooldown", "这个账号正在冷却中，暂时不能签到。", `冷却到 ${account.cooldownUntil ?? "稍后"}。`);
  }
  // 留空 = 自动使用内置官方签到接口；非空 = 自定义地址。
  const endpoint = doc.endpoints[account.edition].checkInUrl;
  const busyKey = `account:${account.id}`;
  if (runtime.checkingIn.has(busyKey)) return fail(409, "busy", "这个账号正在签到，请稍候。");
  runtime.checkingIn.add(busyKey);
  try {
    const result = await attemptCheckIn(store, account, endpoint, doc.timeoutMs, today);
    if (result.ok) {
      return ok({
        already: false,
        accountId: account.id,
        accountLabel: account.label,
        message: result.message,
        reward: result.reward,
        snapshot: snapshotOf(store),
      });
    }
    // 指定账号的手动签到只针对这个账号，不移动当前账号指针。
    await recordCheckInFailure(store, account, result.failure, today, false);
    return fail(502, "checkin_failed", `账号「${account.label}」签到失败：${result.failure.message}`, failureHint(result.failure.kind));
  } finally {
    runtime.checkingIn.delete(busyKey);
  }
}

async function checkInWithPool(store: HubStore, runtime: HubRuntime, edition: Edition, body: Json): Promise<WorkbenchResponse> {
  await syncLocalAccounts(store, runtime, { force: false, trigger: "checkin" });
  const initial = store.read();
  // 留空 = 自动使用内置官方签到接口；非空 = 自定义地址。
  const endpoint = initial.endpoints[edition].checkInUrl;
  const busyKey = `edition:${edition}`;
  if (runtime.checkingIn.has(busyKey)) return fail(409, "busy", "正在为这个版本签到，请稍候。");
  const today = todayLocal();
  const allowSwitch = initial.autoSwitch && body.autoSwitch !== false;
  const nowMs = Date.now();
  let candidates = candidatesFor(initial, edition, nowMs);
  if (!allowSwitch) {
    const active = initial.accounts.find((row) => row.id === initial.activeByEdition[edition]);
    candidates = active && usable(active, nowMs) ? [active] : [];
  }
  if (candidates.length === 0) {
    return fail(
      400,
      "no_account",
      allowSwitch
        ? `${EDITION_LABEL[edition]}没有可用账号（需要已启用、未失效、不在冷却中）。`
        : "当前账号不可用，且自动换号已关闭。",
      "在「账号池」添加或修复一个该版本的账号。",
    );
  }
  runtime.checkingIn.add(busyKey);
  try {
    const initialActive = initial.accounts.find((row) => row.id === initial.activeByEdition[edition]) ?? null;
    let lastFailure: UpstreamFailure | null = null;
    let lastLabel: string | null = null;
    let previousLabel: string | null = initialActive?.label ?? null;
    let previousId: string | null = initialActive?.id ?? null;
    let switchedAny = false;
    for (const candidate of candidates) {
      const fresh = store.read().accounts.find((row) => row.id === candidate.id);
      if (!fresh || !usable(fresh, Date.now())) {
        lastFailure = { ok: false, kind: "http", status: 409, message: "候选账号当前不可用，已跳过" };
        lastLabel = candidate.label;
        continue;
      }
      const accountKey = `account:${fresh.id}`;
      if (runtime.checkingIn.has(accountKey)) {
        // 不把“锁被占用”当成账号失败，也不因此自动换号。
        return fail(409, "busy", `账号「${fresh.label}」正在另一个签到请求中，请稍候再试。`);
      }
      runtime.checkingIn.add(accountKey);
      try {
        const needSwitch = allowSwitch && previousId !== null && previousId !== fresh.id;
        if (needSwitch) {
          const fromLabel = previousLabel;
          const reason = lastFailure?.message ?? "当前账号不可用";
          await store.write((draft) => {
            draft.activeByEdition[edition] = fresh.id;
            pushSwitch(draft, { edition, fromLabel, toLabel: fresh.label, reason });
            pushLog(draft, {
              kind: "switch",
              level: "warn",
              message: `自动换号：${fromLabel ?? "—"} → ${fresh.label}（${reason}）`,
              edition,
              accountLabel: fresh.label,
            });
          });
          switchedAny = true;
        }
        if (fresh.checkIn.lastDate === today && fresh.checkIn.lastOk === true) {
          await store.write((draft) => {
            draft.activeByEdition[edition] = fresh.id;
          });
          return ok({
            already: true,
            accountId: fresh.id,
            accountLabel: fresh.label,
            message: "今天已经签到过了。",
            switched: switchedAny,
            snapshot: snapshotOf(store),
          });
        }
        const result = await attemptCheckIn(store, fresh, endpoint, initial.timeoutMs, today);
        if (result.ok) {
          await store.write((draft) => {
            draft.activeByEdition[edition] = fresh.id;
          });
          return ok({
            already: false,
            accountId: fresh.id,
            accountLabel: fresh.label,
            message: result.message,
            reward: result.reward,
            switched: switchedAny,
            snapshot: snapshotOf(store),
          });
        }
        lastFailure = result.failure;
        lastLabel = fresh.label;
        // 换号由本循环按 allowSwitch 统一记录；这里只记录失败本身。
        await recordCheckInFailure(store, fresh, result.failure, today, false);
        previousLabel = fresh.label;
        previousId = fresh.id;
        if (!shouldSwitchAccount(result.failure.kind)) break;
      } finally {
        runtime.checkingIn.delete(accountKey);
      }
    }
    const failure = lastFailure ?? { ok: false as const, kind: "http" as const, status: null, message: "签到失败" };
    await store.write((draft) => {
      healActive(draft, edition, Date.now(), allowSwitch);
    });
    return fail(
      502,
      "checkin_failed",
      `签到${EDITION_LABEL[edition]}失败：${failure.message}`,
      `${failureHint(failure.kind)}${lastLabel ? ` 最后尝试的账号：${lastLabel}。` : ""}`,
    );
  } finally {
    runtime.checkingIn.delete(busyKey);
  }
}

/* ------------------------------------------------------------------ router */

async function handleApiRoute(store: HubStore, runtime: HubRuntime, req: WorkbenchRequest): Promise<WorkbenchResponse> {
  const method = req.method.toUpperCase();
  const parts = (req.path.split("?")[0] ?? req.path).split("/").filter((part) => part.length > 0);
  const body: Json = isRecord(req.body) ? req.body : {};
  const query = req.query ?? {};

  try {
    if (method === "GET" && (parts.length === 0 || parts[0] === "snapshot")) {
      // 首次进入/刷新页面时自动只读扫描本机 WorkBuddy 登录；8 秒内重复请求走缓存。
      await runtime.chatProxy?.ready.catch(() => undefined);
      await syncLocalAccounts(store, runtime, { force: false, trigger: "snapshot" });
      return ok({ snapshot: snapshotOf(store, runtime) });
    }

    if (method === "POST" && parts[0] === "desktop" && parts[1] === "scan") {
      const includeDismissed = body.includeDismissed === true || query.includeDismissed === "true";
      const scan = await syncLocalAccounts(store, runtime, { force: true, includeDismissed, trigger: "manual" });
      return ok({ scan, snapshot: snapshotOf(store, runtime) });
    }

    if (method === "POST" && parts[0] === "settings") {
      return await saveSettings(store, body);
    }

    if (method === "POST" && parts[0] === "accounts" && parts.length === 1) {
      return await upsertAccount(store, body);
    }

    if (method === "POST" && parts[0] === "accounts" && parts.length === 3 && parts[2] === "toggle") {
      return await toggleAccount(store, parts[1], body);
    }

    if (method === "POST" && parts[0] === "accounts" && parts.length === 3 && parts[2] === "activate") {
      return await activateAccount(store, parts[1]);
    }

    if (method === "DELETE" && parts[0] === "accounts" && parts.length === 2) {
      return await deleteAccount(store, parts[1]);
    }

    if (method === "POST" && parts[0] === "models" && parts[1] === "image") {
      return await toggleImage(store, body);
    }

    if (method === "POST" && parts[0] === "refresh") {
      const edition = asEdition(body.edition) ?? asEdition(query.edition);
      if (!edition) return fail(400, "bad_edition", "请指定要刷新的版本（cn 或 intl）。");
      const result = await refreshEdition(store, runtime, edition);
      if (!result.ok) {
        return fail(result.status, result.code ?? "refresh_failed", result.message ?? "刷新失败", result.hint ?? null);
      }
      return ok({
        refreshed: {
          edition,
          count: result.count ?? 0,
          accountLabel: result.accountLabel ?? null,
          switched: result.switched === true,
        },
        snapshot: snapshotOf(store, runtime),
      });
    }

    if (method === "POST" && parts[0] === "checkin") {
      const accountId = text(body.accountId, 80).trim();
      if (accountId) return await checkInExplicit(store, runtime, accountId);
      const edition = asEdition(body.edition) ?? asEdition(query.edition);
      if (!edition) return fail(400, "bad_edition", "请指定要签到的版本（cn 或 intl），或指定具体账号。");
      return await checkInWithPool(store, runtime, edition, body);
    }

    if (method === "GET" && parts[0] === "logs") {
      const limitRaw = Number(query.limit ?? 50);
      const limit = Number.isFinite(limitRaw) ? Math.max(1, Math.min(120, Math.trunc(limitRaw))) : 50;
      return ok({ logs: store.read().logs.slice(0, limit) });
    }

    if (method === "GET" && parts[0] === "limitations") {
      return ok({ limitations: LIMITATIONS });
    }

    return fail(404, "no_route", `没有这个接口：${method} ${req.path}`);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    store.log(`[workbuddy] ${method} ${req.path} 失败：${message}`);
    return fail(500, "internal", `服务端内部错误：${message}`);
  }
}

export async function handleApi(store: HubStore, runtime: HubRuntime, req: WorkbenchRequest): Promise<WorkbenchResponse> {
  const response = await handleApiRoute(store, runtime, req);
  const rawBody = response.body;
  if (isRecord(rawBody) && rawBody.ok === true && isRecord(rawBody.snapshot)) {
    // 所有成功响应里的快照都带上最新一次本机登录扫描摘要。
    return { ...response, body: { ...rawBody, snapshot: snapshotOf(store, runtime) } };
  }
  return response;
}

