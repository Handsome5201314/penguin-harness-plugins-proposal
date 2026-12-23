/**
 * 上游连接器：内置 WorkBuddy 官方目录/签到接口，同时兼容用户自定义的 http/https 地址。
 *
 * - 官方接口按账号的版本与 domain 路由（国内版网关 / 国际版网关），请求头、User-Agent、
 *   身份头与 WorkBuddy 客户端保持一致；目录优先读 `/v3/config`，国内版失败时回退
 *   `/v2/enterprises/personal/models`；国际版分别用 CLI 与 App 两个渠道读取并合并。
 * - 目录与签到响应按真实字段归一化；字段缺失时返回 null，由页面显示「—」，不编造倍率或奖励。
 * - 超时、大小上限与错误分类都走同一套结果结构，供上层决定是否换号。
 */
import type { Edition } from "./types.js";

const MAX_BYTES = 2 * 1024 * 1024;
export const MAX_MODELS = 500;

const CN_CHAT_BASE = "https://copilot.tencent.com";
const CN_BILLING_BASE = "https://www.codebuddy.cn";
const GLOBAL_BASE = "https://www.workbuddy.ai";
const GLOBAL_CONFIG_PATH = "/v3/config";
const CN_MODELS_FALLBACK_PATH = "/v2/enterprises/personal/models";
const DAILY_CHECKIN_PATH = "/v2/billing/meter/daily-checkin";
const PRODUCT_UA = "WorkBuddy/5.8.3 WorkBuddy/5.8.3 CLI/2.161.0";
const APP_CHANNEL_UA = "WorkBuddy/5.8.3";
const CATALOG_CLI_UA = "CLI/2.63.2 CodeBuddy/2.63.2";
const ROUTER_MODEL_IDS = new Set(["auto", "default-model"]);

export type UpstreamErrorKind = "auth" | "rate" | "http" | "network" | "timeout" | "too_large" | "parse" | "shape";

export interface UpstreamFailure {
  ok: false;
  kind: UpstreamErrorKind;
  status: number | null;
  message: string;
}

export interface UpstreamSuccess {
  ok: true;
  status: number;
  json: unknown;
}

export type UpstreamResult = UpstreamSuccess | UpstreamFailure;

export interface FetchOptions {
  token?: string;
  method?: "GET" | "POST";
  body?: unknown;
  timeoutMs: number;
  /** 额外请求头（例如 WorkBuddy 官方接口的 UA / Origin / X-User-Id 等）。 */
  headers?: Record<string, string>;
}

export interface ParsedModel {
  id: string;
  name: string;
  creditMultiplier: number | null;
  imageSupported: boolean | null;
}

export interface CheckInOutcome {
  message: string;
  reward: number | null;
}

export interface OfficialAccount {
  token: string;
  domain: string | null;
  uid: string | null;
  enterpriseId: string | null;
}

export interface OfficialRequest {
  url: string;
  headers: Record<string, string>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function clean(value: string | null | undefined): string {
  return typeof value === "string" ? value.trim() : "";
}

/**
 * 验证并规范化用户填写的上游地址。返回 null 表示不是可用的 http/https 地址。
 */
export function validateHttpUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const url = new URL(trimmed);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    if (!url.hostname) return null;
    // 地址会回显在设置快照里，不接受把账号密码塞进 URL 的写法。
    if (url.username || url.password) return null;
    return url.toString();
  } catch {
    return null;
  }
}

function failure(kind: UpstreamErrorKind, status: number | null, message: string): UpstreamFailure {
  return { ok: false, kind, status, message };
}

function describeError(error: unknown): string {
  if (error instanceof Error) {
    if (error.name === "AbortError") return "请求超时";
    return error.message || error.name;
  }
  return String(error);
}

function hasHeader(headers: Record<string, string>, name: string): boolean {
  const lower = name.toLowerCase();
  return Object.keys(headers).some((key) => key.toLowerCase() === lower);
}

export async function fetchUpstream(url: string, options: FetchOptions): Promise<UpstreamResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(500, options.timeoutMs));
  const method = options.method ?? "GET";
  const headers: Record<string, string> = { accept: "application/json" };
  if (options.headers) {
    for (const [name, value] of Object.entries(options.headers)) {
      if (typeof value === "string" && value.length > 0) headers[name] = value;
    }
  }
  if (options.token && !hasHeader(headers, "authorization")) headers.authorization = `Bearer ${options.token}`;
  if (method === "POST" && !hasHeader(headers, "content-type")) headers["content-type"] = "application/json";
  try {
    const response = await fetch(url, {
      method,
      signal: controller.signal,
      headers,
      ...(method === "POST" ? { body: JSON.stringify(options.body ?? {}) } : {}),
    });
    const contentLength = Number(response.headers.get("content-length") ?? "");
    if (Number.isFinite(contentLength) && contentLength > MAX_BYTES) {
      return failure("too_large", response.status, `上游响应超过 ${Math.round(MAX_BYTES / 1024)} KB 上限。`);
    }
    if (!response.ok) {
      let envelopeMessage = "";
      let rawText = "";
      try {
        rawText = await response.text();
        if (rawText.length > 0 && rawText.length <= 64 * 1024) {
          let parsed: unknown = null;
          try {
            parsed = JSON.parse(rawText);
          } catch {
            parsed = null;
          }
          const envelope = describeEnvelopeFailure(parsed);
          if (envelope) envelopeMessage = `：${envelope.message}`;
        }
      } catch {
        /* 读取错误响应体失败时只保留状态码 */
      }
      if (response.status === 401 || (response.status === 403 && forbiddenMeansLogin(rawText))) {
        return failure("auth", response.status, `上游拒绝访问（HTTP ${response.status}）${envelopeMessage}，账号可能需要重新登录。`);
      }
      if (response.status === 429) {
        return failure("rate", response.status, `上游返回 HTTP 429${envelopeMessage}，账号可能被限流或额度耗尽。`);
      }
      return failure("http", response.status, `上游返回 HTTP ${response.status}${envelopeMessage}。`);
    }
    const buffer = await response.arrayBuffer();
    if (buffer.byteLength > MAX_BYTES) {
      return failure("too_large", response.status, `上游响应超过 ${Math.round(MAX_BYTES / 1024)} KB 上限。`);
    }
    const raw = new TextDecoder().decode(buffer);
    let json: unknown;
    try {
      json = raw.length > 0 ? JSON.parse(raw) : null;
    } catch {
      return failure("parse", response.status, "上游响应不是合法的 JSON。");
    }
    return { ok: true, status: response.status, json };
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") {
      return failure("timeout", null, `上游在 ${Math.round(options.timeoutMs / 1000)} 秒内没有回答，请求已中止。`);
    }
    return failure("network", null, `连接上游失败：${describeError(error)}`);
  } finally {
    clearTimeout(timer);
  }
}

/** 账号级失败才值得换号；端点配置错误（解析/结构/体积）换号也不会变好。 */
export function shouldSwitchAccount(kind: UpstreamErrorKind): boolean {
  return kind === "auth" || kind === "rate" || kind === "http" || kind === "network" || kind === "timeout";
}

export function failureHint(kind: UpstreamErrorKind): string {
  switch (kind) {
    case "auth":
      return "本机 WorkBuddy 登录可能已过期：在 WorkBuddy 客户端重新登录后重新扫描，或在「账号池」更新令牌 / 换到同版本下一个可用账号。";
    case "rate":
      return "该账号可能被限流或额度耗尽；稍后重试，或在账号池里设置另一个当前账号。";
    case "http":
      return "上游返回了错误；稍后重试或换到同版本下一个可用账号。如果使用自定义地址，请确认它可用。";
    case "network":
    case "timeout":
      return "确认本机可以访问 WorkBuddy 上游（或你填写的自定义地址），并检查超时时间。";
    case "too_large":
    case "parse":
    case "shape":
      return "确认上游返回的是预期格式的 JSON 目录；本应用不会用示例数据替代。";
    default:
      return "检查上游地址与账号后重试。";
  }
}

/* ------------------------------------------------------------------ envelope helpers */

export interface EnvelopeFailure {
  code: number | null;
  message: string;
}

/** 识别 WorkBuddy 风格的 `{ code, msg, data }` 信封错误；没有错误码或 code 为 0 时返回 null。 */
export function describeEnvelopeFailure(json: unknown): EnvelopeFailure | null {
  if (!isRecord(json)) return null;
  const rawCode = json.code ?? json.errcode ?? json.errCode ?? json.errorCode;
  let code: number | null = null;
  if (typeof rawCode === "number" && Number.isFinite(rawCode)) code = rawCode;
  else if (typeof rawCode === "string" && rawCode.trim() !== "" && Number.isFinite(Number(rawCode))) code = Number(rawCode);
  if (code === null || code === 0) return null;
  const message = firstString(json, ["msg", "message", "detail", "description", "error_description", "error"]).slice(0, 300);
  return { code, message: message || `上游返回错误码 ${code}` };
}

const LOGIN_REJECTED =
  /登录|登陆|令牌|凭证|unauthenticated|(token|credential|session)[^.]{0,20}(expired|invalid)|(expired|invalid)[^.]{0,20}(token|credential|session)|log ?in\b|sign ?in\b/i;

/**
 * 403 不一定是登录失效：正文说的是模型、权限、账号类型、渠道、风控等原因时，换登录没有用。
 * 只有正文提到登录/令牌问题，或除了状态码和套话什么都没说时，才按登录失效处理。
 */
export function forbiddenMeansLogin(rawText: string): boolean {
  let body = rawText;
  try {
    const parsed = JSON.parse(rawText) as unknown;
    if (isRecord(parsed) && Number(parsed.code) === 401) return true;
    // 重新序列化一遍，把 \uXXXX 形式的中文还原出来。
    body = JSON.stringify(parsed);
  } catch {
    /* 非 JSON 正文按原文判断 */
  }
  if (LOGIN_REJECTED.test(body)) return true;
  const rest = body.replace(/上游返回错误码|unauthorized|forbidden|access denied|message|error|code|msg|data|null|false|http|[^\p{L}]/giu, "");
  return rest.length === 0;
}

export function mentionsLogin(message: string): boolean {
  return LOGIN_REJECTED.test(message);
}

export function envelopeFailureKind(code: number | null, message: string, status: number): UpstreamErrorKind {
  if (status === 401 || code === 401) return "auth";
  if (status === 403 || code === 403) return forbiddenMeansLogin(message) ? "auth" : "http";
  if (status === 429 || code === 429) return "rate";
  if (/登录|令牌|凭证|过期|失效|unauthor|token|credential|expired|login/i.test(message)) return "auth";
  return "http";
}

/* ------------------------------------------------------------------ formatting helpers */

function firstString(row: Record<string, unknown>, keys: readonly string[]): string {
  for (const key of keys) {
    const value = row[key];
    if (typeof value === "string" && value.trim()) return value.trim();
    if (typeof value === "number" && Number.isFinite(value)) return String(value);
  }
  return "";
}

function firstNumber(row: Record<string, unknown>, keys: readonly string[]): number | null {
  for (const key of keys) {
    const value = row[key];
    if (typeof value === "number" && Number.isFinite(value)) return value;
    if (typeof value === "string" && value.trim()) {
      const cleaned = value.trim().replace(/^[×xX]\s*/, "").replace(/,/g, "");
      const parsed = Number(cleaned);
      if (Number.isFinite(parsed)) return parsed;
    }
  }
  return null;
}

/** 解析 WorkBuddy 目录里的 `credits` 字符串（`"x0.11"`、`"x0.79 credits"` 等）。 */
function parseCreditText(value: unknown): number | null {
  if (typeof value !== "string") return null;
  const match = /x\s*([0-9]*\.?[0-9]+)/i.exec(value);
  if (!match) return null;
  const parsed = Number(match[1]);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

function firstBoolean(row: Record<string, unknown>, keys: readonly string[]): boolean | null {
  for (const key of keys) {
    const value = row[key];
    if (typeof value === "boolean") return value;
    if (typeof value === "string") {
      const lowered = value.trim().toLowerCase();
      if (lowered === "true" || lowered === "yes" || lowered === "1") return true;
      if (lowered === "false" || lowered === "no" || lowered === "0") return false;
    }
  }
  return null;
}

function modelRowsOf(json: unknown): unknown[] | null {
  if (Array.isArray(json)) return json;
  if (!isRecord(json)) return null;
  for (const key of ["models", "items", "list", "entries", "results"]) {
    if (Array.isArray(json[key])) return json[key] as unknown[];
  }
  if (Array.isArray(json.data)) return json.data as unknown[];
  if (isRecord(json.data)) {
    for (const key of ["models", "items", "list", "entries", "results"]) {
      if (Array.isArray(json.data[key])) return json.data[key] as unknown[];
    }
  }
  return null;
}

function cliRosterIds(json: unknown): string[] | null {
  if (!isRecord(json)) return null;
  const boxes: Record<string, unknown>[] = [json];
  if (isRecord(json.data)) boxes.push(json.data);
  for (const box of boxes) {
    if (!Array.isArray(box.agents)) continue;
    for (const agent of box.agents) {
      if (!isRecord(agent) || agent.name !== "cli" || !Array.isArray(agent.models)) continue;
      const ids = agent.models.filter((value): value is string => typeof value === "string" && value.length > 0);
      if (ids.length > 0) return ids;
    }
  }
  return null;
}

/* ------------------------------------------------------------------ catalog parsing */

export interface ParsedCatalog {
  ok: true;
  models: ParsedModel[];
}

export interface CatalogParseFailure {
  ok: false;
  message: string;
}

export interface CatalogParseOptions {
  /** 官方目录：跳过 disabled / 令牌上限 <= 0 的条目，优先采用 agents 里 cli 的模型清单并去掉路由模型。 */
  official?: boolean;
}

export function parseCatalog(json: unknown, options: CatalogParseOptions = {}): ParsedCatalog | CatalogParseFailure {
  if (options.official) {
    const envelope = describeEnvelopeFailure(json);
    if (envelope) return { ok: false, message: `上游返回错误：${envelope.message}` };
  }
  const rows = modelRowsOf(json);
  if (!rows) {
    return {
      ok: false,
      message: "目录响应不是模型数组，也不是包含 models / items / data 的对象。",
    };
  }
  const byId = new Map<string, ParsedModel>();
  for (const raw of rows) {
    if (!isRecord(raw)) continue;
    const id = firstString(raw, ["id", "model", "modelId", "model_id", "slug", "name"]).slice(0, 200);
    if (!id) continue;
    if (options.official) {
      if (raw.disabled === true) continue;
      const maxInput = typeof raw.maxInputTokens === "number" ? raw.maxInputTokens : null;
      const maxOutput = typeof raw.maxOutputTokens === "number" ? raw.maxOutputTokens : null;
      if ((maxInput !== null && maxInput <= 0) || (maxOutput !== null && maxOutput <= 0)) continue;
    }
    const name = firstString(raw, ["name", "displayName", "display_name", "title", "model", "id"]).slice(0, 200) || id;
    const creditMultiplier =
      firstNumber(raw, [
        "creditMultiplier",
        "credit_multiplier",
        "multiplier",
        "ratio",
        "pointsMultiplier",
        "points_multiplier",
        "creditRate",
        "credit_rate",
      ]) ?? parseCreditText(raw.credits ?? raw.credit);
    let imageSupported: boolean | null;
    if (raw.disabledMultimodal === true) {
      imageSupported = false;
    } else {
      imageSupported = firstBoolean(raw, [
        "supportsImage",
        "supports_image",
        "supportsImages",
        "supports_images",
        "imageInput",
        "image_input",
        "vision",
        "supportsVision",
        "supports_vision",
      ]);
      if (imageSupported === null && Array.isArray(raw.capabilities)) {
        const caps = raw.capabilities.filter((item): item is string => typeof item === "string").map((item) => item.toLowerCase());
        if (caps.some((item) => item.includes("image") || item.includes("vision"))) imageSupported = true;
      }
    }
    byId.set(id, { id, name, creditMultiplier, imageSupported });
    if (byId.size >= MAX_MODELS) break;
  }
  if (byId.size === 0) {
    return { ok: false, message: "目录响应里没有任何带 id / name 的模型条目。" };
  }
  if (options.official) {
    const roster = cliRosterIds(json);
    if (roster && roster.length > 0) {
      const seen = new Set<string>();
      const selected: ParsedModel[] = [];
      for (const id of roster) {
        if (ROUTER_MODEL_IDS.has(id) || seen.has(id)) continue;
        const model = byId.get(id);
        if (!model) continue;
        seen.add(id);
        selected.push(model);
        if (selected.length >= MAX_MODELS) break;
      }
      if (selected.length > 0) return { ok: true, models: selected };
    }
    const models = [...byId.values()].filter((model) => !ROUTER_MODEL_IDS.has(model.id)).slice(0, MAX_MODELS);
    if (models.length === 0) return { ok: false, message: "目录响应里没有可用的模型条目（可能全部被标记为 disabled）。" };
    return { ok: true, models };
  }
  return { ok: true, models: [...byId.values()] };
}

/* ------------------------------------------------------------------ official + custom catalog fetch */

export interface CatalogFetchSuccess {
  ok: true;
  status: number;
  models: ParsedModel[];
}

export type CatalogFetchResult = CatalogFetchSuccess | UpstreamFailure;

export function officialChatBase(edition: Edition, domain: string | null): string {
  if (edition === "intl") {
    const lowered = clean(domain).toLowerCase();
    if (lowered === "codebuddy.ai" || lowered.endsWith(".codebuddy.ai")) return "https://www.codebuddy.ai";
    return GLOBAL_BASE;
  }
  return CN_CHAT_BASE;
}

function officialOrigin(edition: Edition, domain: string | null): string {
  return edition === "intl" ? officialChatBase(edition, domain) : CN_BILLING_BASE;
}

function identityHeaders(account: OfficialAccount): Record<string, string> {
  const uid = clean(account.uid);
  const enterpriseId = clean(account.enterpriseId);
  const domain = clean(account.domain);
  const headers: Record<string, string> = {};
  if (uid) headers["X-User-Id"] = uid;
  if (uid && enterpriseId) {
    headers["X-Enterprise-Id"] = enterpriseId;
    headers["X-Tenant-Id"] = enterpriseId;
  }
  if (domain) headers["X-Domain"] = domain;
  return headers;
}

function catalogHeaders(account: OfficialAccount, edition: Edition, userAgent: string): Record<string, string> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${account.token}`,
    Accept: "application/json",
    "User-Agent": userAgent,
    ...identityHeaders(account),
  };
  if (edition === "intl") {
    headers["X-Product"] = "SaaS";
    headers["X-Requested-With"] = "XMLHttpRequest";
  } else {
    const origin = officialOrigin(edition, account.domain);
    headers.Origin = origin;
    headers.Referer = `${origin}/`;
  }
  return headers;
}

function billingHeaders(account: OfficialAccount, edition: Edition): Record<string, string> {
  const origin = officialOrigin(edition, account.domain);
  return {
    Authorization: `Bearer ${account.token}`,
    Accept: "application/json",
    "Content-Type": "application/json",
    "User-Agent": "WorkBuddy/5.8.3",
    "X-Requested-With": "XMLHttpRequest",
    "X-CodeBuddy-Request": "1",
    "Accept-Language": "zh-CN",
    Origin: origin,
    Referer: `${origin}/`,
    ...identityHeaders(account),
  };
}

export function officialCheckInRequest(account: OfficialAccount, edition: Edition): OfficialRequest {
  const base = edition === "intl" ? officialChatBase(edition, account.domain) : CN_BILLING_BASE;
  return { url: `${base}${DAILY_CHECKIN_PATH}`, headers: billingHeaders(account, edition) };
}

async function readOfficialCatalogOnce(
  account: OfficialAccount,
  edition: Edition,
  url: string,
  userAgent: string,
  timeoutMs: number,
): Promise<CatalogFetchResult> {
  const result = await fetchUpstream(url, {
    token: account.token,
    timeoutMs,
    headers: catalogHeaders(account, edition, userAgent),
  });
  if (!result.ok) return result;
  const envelope = describeEnvelopeFailure(result.json);
  if (envelope) {
    return {
      ok: false,
      kind: envelopeFailureKind(envelope.code, envelope.message, result.status),
      status: result.status,
      message: `上游拒绝读取目录：${envelope.message}`,
    };
  }
  const parsed = parseCatalog(result.json, { official: true });
  if (!parsed.ok) return { ok: false, kind: "shape", status: result.status, message: parsed.message };
  return { ok: true, status: result.status, models: parsed.models };
}

/** 用 WorkBuddy 官方接口读取一个版本的模型目录（不消耗积分，只读 GET）。 */
export async function fetchOfficialCatalog(
  account: OfficialAccount,
  edition: Edition,
  timeoutMs: number,
): Promise<CatalogFetchResult> {
  const chatBase = officialChatBase(edition, account.domain);
  if (edition === "intl") {
    const url = `${chatBase}${GLOBAL_CONFIG_PATH}`;
    const cliRead = await readOfficialCatalogOnce(account, edition, url, CATALOG_CLI_UA, timeoutMs);
    const appRead = await readOfficialCatalogOnce(account, edition, url, APP_CHANNEL_UA, timeoutMs);
    if (cliRead.ok && appRead.ok) {
      const seen = new Set(cliRead.models.map((model) => model.id));
      const merged = [...cliRead.models, ...appRead.models.filter((model) => !seen.has(model.id))].slice(0, MAX_MODELS);
      return { ok: true, status: cliRead.status, models: merged };
    }
    if (cliRead.ok) return cliRead;
    if (appRead.ok) return appRead;
    return cliRead;
  }
  const primary = await readOfficialCatalogOnce(account, edition, `${chatBase}${GLOBAL_CONFIG_PATH}`, PRODUCT_UA, timeoutMs);
  if (primary.ok) return primary;
  const fallback = await readOfficialCatalogOnce(account, edition, `${chatBase}${CN_MODELS_FALLBACK_PATH}`, PRODUCT_UA, timeoutMs);
  if (fallback.ok) return fallback;
  return primary.kind === "auth" ? primary : fallback;
}

/** 用用户填写的自定义地址读取模型目录（Bearer 认证，通用字段归一化）。 */
export async function fetchCustomCatalog(url: string, token: string, timeoutMs: number): Promise<CatalogFetchResult> {
  const result = await fetchUpstream(url, { token, timeoutMs });
  if (!result.ok) return result;
  const envelope = describeEnvelopeFailure(result.json);
  if (envelope) {
    return {
      ok: false,
      kind: envelopeFailureKind(envelope.code, envelope.message, result.status),
      status: result.status,
      message: `上游返回错误：${envelope.message}`,
    };
  }
  const parsed = parseCatalog(result.json);
  if (!parsed.ok) return { ok: false, kind: "shape", status: result.status, message: parsed.message };
  return { ok: true, status: result.status, models: parsed.models };
}

/* ------------------------------------------------------------------ check-in outcome */

export function extractCheckInOutcome(json: unknown): CheckInOutcome {
  const candidates: Record<string, unknown>[] = [];
  if (isRecord(json)) {
    candidates.push(json);
    if (isRecord(json.data)) candidates.push(json.data);
    if (isRecord(json.result)) candidates.push(json.result);
  }
  let message = "";
  let reward: number | null = null;
  for (const row of candidates) {
    if (!message) message = firstString(row, ["message", "msg", "detail", "description", "statusText"]).slice(0, 200);
    if (reward === null) {
      reward = firstNumber(row, [
        "credits",
        "credit",
        "credit_num",
        "reward",
        "points",
        "amount",
        "rewardCredits",
        "reward_credits",
        "balanceDelta",
        "balance_delta",
      ]);
    }
  }
  if (!message) {
    if (reward !== null) {
      message = "签到成功";
    } else {
      const okFlag = isRecord(json) ? json.ok ?? json.success : undefined;
      message = okFlag === false ? "上游回答失败" : "上游已回答，但没有返回可读的说明文字。";
    }
  }
  return { message, reward };
}
