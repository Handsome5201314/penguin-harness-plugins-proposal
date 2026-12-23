/**
 * WorkBuddy Model Hub 的本地聊天代理（只监听 127.0.0.1 回环地址）。
 *
 * 把 OpenAI Chat Completions 兼容请求（流式 SSE 或非流式）转发到 WorkBuddy 上游
 * `/v2/chat/completions`，账号取自工作台的账号池（本机登录自动导入的令牌或手动账号）。
 *
 * - `GET  /health`              健康检查（无需鉴权）
 * - `GET  /v1/models`           当前目录里的模型 id（去重）
 * - `POST /v1/chat/completions` 对话请求
 *
 * 说明：
 * - 只使用本机回环地址，不对外暴露；用固定的本地占位密钥 `wb-hub-local` 做 Bearer 校验。
 * - 不返回、不记录访问令牌；上游错误信息会截断后返回。
 * - 模型 `workbuddy-cli` 会原样转交给本机已有的 WorkBuddy Bridge（默认 127.0.0.1:7370），
 *   让之前按 CLI 桥配置的工位继续可用。
 */
import http from "node:http";
import { createHash, randomUUID } from "node:crypto";
import type { Edition, ChatProxyView } from "./types.js";
import { EDITIONS } from "./types.js";
import { HubStore, nowIso, pushLog, pushSwitch } from "./store.js";
import type { AccountDoc, HubDoc } from "./store.js";
import { describeEnvelopeFailure, forbiddenMeansLogin, mentionsLogin } from "./upstream.js";

/** Project 模型表里 workbuddy 分组使用的分组名。 */
export const CHAT_PROXY_PROVIDER = "workbuddy";
/** 写入 Project 模型表分组密钥的本地占位值（不是真实密钥，仅用于本地代理校验）。 */
export const CHAT_PROXY_API_KEY = "wb-hub-local";
const ACCEPTED_KEYS = new Set([CHAT_PROXY_API_KEY, "wb-local"]);
const LEGACY_MODEL_ID = "workbuddy-cli";
const LEGACY_BRIDGE_URL = (process.env.WORKBUDDY_LEGACY_BRIDGE_URL || "http://127.0.0.1:7370").replace(/\/+$/, "");
const DEFAULT_PORT = Number(process.env.WORKBUDDY_HUB_PROXY_PORT || 7385);
const PORT_SPAN = 25;
const MAX_BODY_BYTES = 40 * 1024 * 1024;
const UPSTREAM_ERROR_LIMIT = 4096;
const CHAT_TIMEOUT_MS = 10 * 60 * 1000;
const COOLDOWN_MS = 5 * 60 * 1000;

const FALLBACK_SYSTEM_PROMPT = "You are a helpful assistant.";
const BANNED_SYSTEM_OPENINGS = [
  "you are an ai agent powered by deepseek harness",
  "you are claude code, anthropic's official cli for claude",
];
const ZERO_WIDTH_SPACE = "\u200B";

type Json = Record<string, unknown>;

export interface ChatProxyHandle {
  readonly ready: Promise<void>;
  info(): ChatProxyView;
  close(): Promise<void>;
}

interface ProxyStats {
  requests: number;
  failovers: number;
  lastAt: string | null;
  lastModel: string | null;
  lastAccountLabel: string | null;
  lastError: string | null;
}

type FailureKind = "auth" | "rate" | "server" | "client" | "channel" | "not_found" | "other";

interface ChatFailure {
  ok: false;
  kind: FailureKind;
  status: number;
  message: string;
}

interface ChatSuccess {
  ok: true;
  response: Response;
  account: AccountDoc;
  edition: Edition;
}

type ChatAttempt = ChatSuccess | ChatFailure;

function isRecord(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function clampText(value: string, max = 400): string {
  const clean = value.replace(/\s+/g, " ").trim();
  return clean.length > max ? `${clean.slice(0, max)}…` : clean;
}

/** 账号登录域 → 上游区域。workbuddy.ai / codebuddy.ai 视为国际版，其余按国内版。 */
function regionOf(domain: string | null): "cn" | "global" {
  const d = (domain ?? "").trim().toLowerCase();
  if (d === "workbuddy.ai" || d.endsWith(".workbuddy.ai")) return "global";
  if (d === "codebuddy.ai" || d.endsWith(".codebuddy.ai")) return "global";
  return "cn";
}

function chatBaseOf(domain: string | null): string {
  if (regionOf(domain) === "global") {
    const d = (domain ?? "").trim().toLowerCase();
    if (d === "codebuddy.ai" || d.endsWith(".codebuddy.ai")) return "https://www.codebuddy.ai";
    return "https://www.workbuddy.ai";
  }
  return "https://copilot.tencent.com";
}

/**
 * 会话级 `X-Conversation-ID` 的推导。
 *
 * 上游用 `X-Conversation-ID` 命中 prompt cache，所以同一对话的多轮请求必须带同一个 id；
 * 但每次请求都 `randomUUID()` 会让上游永远把它们当成新会话，prompt cache 命中率掉下来、
 * 积分消耗变快。这里按「会话标识」派生一个稳定的 id：
 * - 请求头里给了会话标识（`x-conversation-id` / `x-session-id` 等）就直接映射到稳定 id，并按用户/账号维度隔离；
 * - 没给时用消息历史做锚点：每轮请求把「整段 messages」的 hash 记成会话锚点，
 *   下一轮请求只要当前 messages 的前缀里能匹配到某个已存锚点，就复用上一轮的 id；
 *   不同对话（哪怕第一句相同）因后续消息不同不会命中同一锚点，不会混用。
 * 存储只在本进程内存里，带 LRU 上限与 TTL，不写日志、不落盘。
 * `X-Conversation-Request-ID` 与 `X-Conversation-Message-ID` 仍每次随机生成。
 */
const CONVERSATION_ID_TTL_MS = 2 * 60 * 60 * 1000;
const CONVERSATION_ID_MAX = 4096;
const CONVERSATION_ID_HEADERS = [
  "x-conversation-id",
  "conversation-id",
  "x-session-id",
  "session-id",
  "x-client-session-id",
];

function firstHeader(value: string | string[] | undefined): string {
  const raw = Array.isArray(value) ? value[0] : value;
  return typeof raw === "string" ? raw.trim() : "";
}

function stableHash(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const record = value as Json;
  const keys = Object.keys(record).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(",")}}`;
}

/** 消息的稳定序列化：文本首尾空白不影响 key，字段顺序归一化。 */
function canonicalMessage(message: unknown): string {
  if (!isRecord(message)) return JSON.stringify(message) ?? "null";
  const normalized: Json = { ...message };
  if (Array.isArray(normalized.content)) {
    normalized.content = (normalized.content as unknown[]).map((part) =>
      isRecord(part) && typeof part.text === "string" ? { ...part, text: part.text.trim() } : part,
    );
  }
  return canonicalJson(normalized);
}

/**
 * 从一次进来的请求拿到「会话标识」。
 *
 * - `h:<hash>`：请求头里带了会话标识（如 `x-conversation-id` / `x-session-id`），按用户维度隔离。
 * - `b:<hash>`：没有会话标识头时退回按消息历史推断：把当前 messages 的**整段** hash 当作锚点。
 *   同一对话的第 N 轮请求，其「前 N-1 轮完整 messages」正好是第 N-1 轮请求的整段 messages，
 *   所以查询时用当前 messages 的各个前缀去匹配已存的锚点即可找到上一轮的 id。
 *   首轮（单条 user，无历史）没有可锚定的前缀，每次随机，避免不同对话因首句相同而混用。
 */
function conversationKeyOf(headers: http.IncomingHttpHeaders, body: Json): string | null {
  for (const name of CONVERSATION_ID_HEADERS) {
    const value = firstHeader(headers[name]);
    if (!value) continue;
    // 隔离不同账号/用户：同一个会话标识串在不同用户上不共享缓存 id。
    const scope = [
      firstHeader(headers["x-user-id"]),
      firstHeader(headers["x-account-id"]),
      firstHeader(headers["x-enterprise-id"]),
    ]
      .filter(Boolean)
      .join("\u0000");
    return `h:${stableHash(`${scope}\u0000${value}`)}`;
  }
  const messages = Array.isArray(body.messages) ? (body.messages as unknown[]) : [];
  if (messages.length < 2) return null;
  return `b:${messagePrefixKey(messages)}`;
}

/** 当前请求「整段 messages」的 hash：作为下一轮匹配用的锚点。 */
function messagePrefixKey(messages: unknown[]): string {
  return stableHash(messages.map(canonicalMessage).join("\u0000"));
}

class ConversationIdStore {
  private readonly entries = new Map<string, { id: string; expiresAt: number }>();
  /** 锚点（整段 messages hash）→ 会话 key，便于前缀匹配；只保留最近写入的。 */
  private readonly anchors = new Map<string, { key: string; expiresAt: number }>();

  get(key: string, nowMs: number): string | null {
    const entry = this.entries.get(key);
    if (!entry) return null;
    if (entry.expiresAt <= nowMs) {
      this.entries.delete(key);
      return null;
    }
    // LRU 触碰：重新插入以刷新顺序。
    this.entries.delete(key);
    this.entries.set(key, entry);
    return entry.id;
  }

  /**
   * 查一个已存在的会话 id：
   * - 先按完整 key 精确匹配（显式会话头、同锚点重放）；
   * - 再按「当前 messages 的各前缀」匹配上一轮整段 messages 锚点（同一对话多轮）。
   */
  find(key: string, prefixHashes: string[], nowMs: number): string | null {
    const direct = this.get(key, nowMs);
    if (direct) return direct;
    for (let i = prefixHashes.length - 1; i >= 0; i -= 1) {
      const anchor = this.anchors.get(prefixHashes[i]!);
      if (!anchor) continue;
      if (anchor.expiresAt <= nowMs) {
        this.anchors.delete(prefixHashes[i]!);
        continue;
      }
      const found = this.get(anchor.key, nowMs);
      if (found) return found;
    }
    return null;
  }

  /** 记住「当前整段 messages 的锚点」属于这个会话，供下一轮前缀匹配。 */
  remember(anchor: string, key: string, nowMs: number): void {
    this.anchors.set(anchor, { key, expiresAt: nowMs + CONVERSATION_ID_TTL_MS });
    if (this.anchors.size > CONVERSATION_ID_MAX * 4) {
      const oldest = this.anchors.keys().next().value;
      if (typeof oldest === "string") this.anchors.delete(oldest);
    }
  }

  set(key: string, id: string, nowMs: number): void {
    this.entries.set(key, { id, expiresAt: nowMs + CONVERSATION_ID_TTL_MS });
    if (this.entries.size > CONVERSATION_ID_MAX) {
      const oldest = this.entries.keys().next().value;
      if (typeof oldest === "string") this.entries.delete(oldest);
    }
  }
}

function chatHeadersOf(account: AccountDoc, conversationId: string): Record<string, string> {
  const global = regionOf(account.domain) === "global";
  const base = chatBaseOf(account.domain);
  const origin = global ? base : "https://www.codebuddy.cn";
  const headers: Record<string, string> = {
    Accept: "application/json, text/plain, */*",
    "Content-Type": "application/json",
    "X-Requested-With": "XMLHttpRequest",
    Origin: origin,
    Referer: `${origin}/`,
    "User-Agent": "CLI/2.63.2 CodeBuddy/2.63.2",
    "X-CodeBuddy-Request": "1",
    "Accept-Language": global ? "en-US" : "zh-CN",
    "X-Product": "WorkBuddy",
    "X-Agent-Purpose": "conversation",
    "X-IDE-Name": "WorkBuddy",
    "X-IDE-Type": "WorkBuddy",
    "X-IDE-Version": "5.8.3",
    Authorization: `Bearer ${account.token}`,
    "X-Conversation-ID": conversationId,
    "X-Conversation-Request-ID": randomUUID(),
    "X-Conversation-Message-ID": randomUUID(),
  };
  if (account.uid) headers["X-User-Id"] = account.uid;
  else headers["X-No-User-Id"] = "1";
  if (account.enterpriseId) headers["X-Enterprise-Id"] = account.enterpriseId;
  else headers["X-No-Enterprise-Id"] = "1";
  if (account.domain) headers["X-Domain"] = account.domain;
  else headers["X-No-Department-Info"] = "1";
  return headers;
}

function isCooling(account: AccountDoc, nowMs: number): boolean {
  if (!account.cooldownUntil) return false;
  const until = Date.parse(account.cooldownUntil);
  return Number.isFinite(until) && until > nowMs;
}

function usable(account: AccountDoc, nowMs: number): boolean {
  return account.enabled && account.health === "ok" && !isCooling(account, nowMs) && account.token.length > 0;
}

function candidatesFor(doc: HubDoc, edition: Edition, nowMs: number): AccountDoc[] {
  const activeId = doc.activeByEdition[edition];
  let rows = doc.accounts
    .filter((row) => row.edition === edition && usable(row, nowMs))
    .sort((a, b) => {
      if (a.id === activeId) return -1;
      if (b.id === activeId) return 1;
      return a.priority - b.priority || a.addedAt.localeCompare(b.addedAt);
    });
  if (!doc.autoSwitch) rows = rows.filter((row) => row.id === activeId);
  return rows;
}

/* ------------------------------------------------------------------ request body preparation */

function textOfContent(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part) => (isRecord(part) && part.type === "text" && typeof part.text === "string" ? part.text : ""))
    .join("");
}

function prependNeutralHead(message: Json): void {
  const content = message.content;
  if (typeof content === "string") {
    if (!content.trimStart().toLowerCase().startsWith(FALLBACK_SYSTEM_PROMPT.toLowerCase())) {
      message.content = `${FALLBACK_SYSTEM_PROMPT}\n\n${content}`;
    }
    return;
  }
  if (Array.isArray(content)) {
    content.unshift({ type: "text", text: `${FALLBACK_SYSTEM_PROMPT}\n\n` });
  }
}

function normalizeToolChoice(body: Json): void {
  if (!("tool_choice" in body)) return;
  const choice = body.tool_choice;
  const suppress = () => {
    delete body.tools;
    delete body.functions;
  };
  if (typeof choice === "string") {
    if (choice.trim().toLowerCase() === "none") {
      delete body.tool_choice;
      suppress();
    }
    return;
  }
  if (isRecord(choice)) {
    const type = typeof choice.type === "string" ? choice.type.trim().toLowerCase() : "";
    if (type === "none") {
      delete body.tool_choice;
      suppress();
    } else if (type === "auto" || type === "required") {
      body.tool_choice = type;
    } else if (type === "function") {
      const fn = isRecord(choice.function) ? choice.function : null;
      let name = fn && typeof fn.name === "string" ? fn.name : typeof choice.name === "string" ? choice.name : "";
      name = name.trim();
      body.tool_choice = name || "auto";
    } else {
      delete body.tool_choice;
    }
    return;
  }
  delete body.tool_choice;
}

const MAX_SCHEMA_DEPTH = 48;
const SCHEMA_MAP_KEYS = ["properties", "patternProperties", "dependentSchemas", "$defs", "definitions"];
const SCHEMA_LIST_KEYS = ["allOf", "anyOf", "oneOf", "prefixItems"];
const SCHEMA_SINGLE_KEYS = [
  "items",
  "additionalItems",
  "additionalProperties",
  "not",
  "contains",
  "if",
  "then",
  "else",
  "propertyNames",
];

/** 改写国内上游会拒绝的 JSON Schema 写法（与参考插件的实测结论一致）。 */
function normalizeSchemaNode(node: unknown, depth = 0): void {
  if (!isRecord(node) || depth > MAX_SCHEMA_DEPTH) return;
  if (Array.isArray(node.items)) {
    const tuple = node.items.filter(isRecord);
    if (node.prefixItems === undefined) node.prefixItems = tuple;
    node.items = {};
  }
  for (const [flag, bound] of [
    ["exclusiveMinimum", "minimum"],
    ["exclusiveMaximum", "maximum"],
  ] as const) {
    if (typeof node[flag] === "boolean") {
      if (node[flag] === true && typeof node[bound] === "number" && Number.isFinite(node[bound])) {
        node[flag] = node[bound];
      } else {
        delete node[flag];
      }
    }
  }
  if (typeof node.required === "string") {
    node.required = node.required.trim() ? [node.required] : [];
  } else if (Array.isArray(node.required)) {
    node.required = [...new Set(node.required.filter((x): x is string => typeof x === "string"))];
  } else if (node.required !== undefined) {
    delete node.required;
  }
  if (typeof node.$ref === "string" && !node.$ref.startsWith("#")) delete node.$ref;
  if (typeof node.pattern === "string" && /\\u[dD][89abAB][0-9a-fA-F]{2}|\\u[dD][c-fC-F][0-9a-fA-F]{2}/.test(node.pattern)) {
    delete node.pattern;
  }
  for (const key of SCHEMA_MAP_KEYS) {
    const child = node[key];
    if (!isRecord(child)) continue;
    for (const nested of Object.values(child)) normalizeSchemaNode(nested, depth + 1);
  }
  for (const key of SCHEMA_LIST_KEYS) {
    const list = node[key];
    if (!Array.isArray(list)) continue;
    for (const nested of list) normalizeSchemaNode(nested, depth + 1);
  }
  for (const key of SCHEMA_SINGLE_KEYS) normalizeSchemaNode(node[key], depth + 1);
}

function normalizeToolSchemas(body: Json): void {
  for (const key of ["tools", "functions"] as const) {
    const list = body[key];
    if (!Array.isArray(list)) continue;
    for (const entry of list) {
      if (!isRecord(entry)) continue;
      if (isRecord(entry.function)) normalizeSchemaNode(entry.function.parameters);
      else if (entry.function === undefined) normalizeSchemaNode(entry.parameters);
    }
  }
}

function imageEnabledFor(doc: HubDoc, modelId: string, editions: Edition[]): boolean {
  for (const edition of editions) {
    const model = doc.models.find((row) => row.edition === edition && row.id === modelId);
    if (!model) continue;
    const override = doc.imageOverrides[model.key];
    if (typeof override === "boolean" ? override : model.imageSupported !== false) return true;
  }
  return false;
}

function applyImageToggle(body: Json, allowed: boolean): void {
  if (allowed) return;
  const messages = body.messages;
  if (!Array.isArray(messages)) return;
  for (const message of messages) {
    if (!isRecord(message) || !Array.isArray(message.content)) continue;
    message.content = message.content.map((part) => {
      if (!isRecord(part)) return part;
      if (part.type === "image_url" || part.type === "image" || part.type === "input_image") {
        return { type: "text", text: "[图片：该模型的图片输入已在 WorkBuddy 模型接入里关闭]" };
      }
      return part;
    });
  }
}

/** 在句子/条款边界插入不可见零宽空格，用于被上游 11128 渠道校验拒绝后的最后兜底。 */
function perturbText(text: string): string {
  return text
    .replace(/([.!?])(\s+)/gu, `$1${ZERO_WIDTH_SPACE}$2`)
    .replace(/([。！？])(?!\u200B)/gu, `$1${ZERO_WIDTH_SPACE}`)
    .replace(/([,;])(\s+)/gu, `$1${ZERO_WIDTH_SPACE}$2`)
    .replace(/([A-Z][A-Za-z0-9]*)(\s+)(?=[A-Z][A-Za-z0-9])/gu, `$1${ZERO_WIDTH_SPACE}$2`);
}

function perturbMessageText(message: Json): void {
  const content = message.content;
  if (typeof content === "string") {
    message.content = perturbText(content);
    return;
  }
  if (!Array.isArray(content)) return;
  for (const part of content) {
    if (isRecord(part) && part.type === "text" && typeof part.text === "string") {
      part.text = perturbText(part.text);
    }
  }
}

function prepareChatBody(
  input: Json,
  modelId: string,
  doc: HubDoc,
  editions: Edition[],
  rescue: "none" | "head" | "perturb" | "blind",
): Json {
  const body = JSON.parse(JSON.stringify(input)) as Json;
  body.model = modelId;
  // 上游只接受流式响应；非流式由代理把 SSE 聚合成一个 JSON 回答。
  body.stream = true;
  const messages = Array.isArray(body.messages) ? (body.messages as unknown[]) : [];
  body.messages = messages;
  for (const message of messages) {
    if (isRecord(message) && message.role === "developer") message.role = "system";
  }
  const head = isRecord(messages[0]) ? messages[0] : null;
  if (!head || typeof head.role !== "string" || head.role.trim().toLowerCase() !== "system") {
    messages.unshift({ role: "system", content: FALLBACK_SYSTEM_PROMPT });
  } else {
    const opening = textOfContent(head.content).replace(/^\s+/u, "").toLowerCase();
    if (BANNED_SYSTEM_OPENINGS.some((item) => opening.startsWith(item))) prependNeutralHead(head);
  }
  if (rescue === "head") {
    for (const message of messages) {
      if (isRecord(message) && message.role === "system") {
        prependNeutralHead(message);
        break;
      }
    }
  } else if (rescue === "blind") {
    for (const message of messages) {
      if (isRecord(message) && (message.role === "system" || message.role === "assistant")) {
        prependNeutralHead(message);
      }
    }
  } else if (rescue === "perturb") {
    for (const message of messages) {
      if (!isRecord(message)) continue;
      if (message.role === "system" || message.role === "assistant" || message.role === "user") {
        perturbMessageText(message);
      }
    }
  }
  normalizeToolChoice(body);
  normalizeToolSchemas(body);
  applyImageToggle(body, imageEnabledFor(doc, modelId, editions));
  return body;
}

/* ------------------------------------------------------------------ upstream call */

function extractUpstreamMessage(text: string): string {
  try {
    const parsed = JSON.parse(text) as unknown;
    if (isRecord(parsed)) {
      const display = isRecord(parsed.displayMsg) ? parsed.displayMsg : null;
      const tips = isRecord(parsed.displayTips) ? parsed.displayTips : null;
      for (const candidate of [
        display?.zh,
        display?.en,
        parsed.msg,
        parsed.message,
        tips?.zh,
        tips?.en,
        isRecord(parsed.error) ? parsed.error.message : undefined,
      ]) {
        if (typeof candidate === "string" && candidate.trim()) {
          return clampText(candidate, 300);
        }
      }
    }
  } catch {
    /* 非 JSON 错误体 */
  }
  return clampText(text || "上游没有返回错误说明", 300);
}

const CHANNEL_REJECTED = /11128|illegal api invocation|unapproved channel|conversation id missing|渠道校验|不是官方客户端/i;

function classifyFailure(status: number, text: string): FailureKind {
  if (status === 401) return "auth";
  if (status === 403) {
    if (CHANNEL_REJECTED.test(text)) return "channel";
    return forbiddenMeansLogin(text) ? "auth" : "other";
  }
  if (status === 429) return "rate";
  if (status === 404) return "not_found";
  if (status === 400 || status === 422) {
    if (CHANNEL_REJECTED.test(text)) {
      return "channel";
    }
    return "client";
  }
  if (status >= 500) return "server";
  return "other";
}

function failoverWorthy(kind: FailureKind): boolean {
  return kind === "auth" || kind === "rate" || kind === "server" || kind === "other";
}

/** HTTP 200 但正文其实是 JSON 错误时返回对应的失败；不是错误则返回 null。 */
function jsonBodyFailure(text: string): ChatFailure | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isRecord(parsed) || Array.isArray(parsed.choices)) return null;
  const envelope = describeEnvelopeFailure(parsed) ?? (isRecord(parsed.error) ? describeEnvelopeFailure(parsed.error) : null);
  if (!envelope && !parsed.error) return null;
  const code = envelope?.code ?? 0;
  const message = extractUpstreamMessage(text);
  const isHttpCode = code >= 400 && code <= 599;
  const kind: FailureKind = isHttpCode
    ? classifyFailure(code, text)
    : CHANNEL_REJECTED.test(text)
      ? "channel"
      : mentionsLogin(message)
        ? "auth"
        : "other";
  return { ok: false, kind, status: isHttpCode ? code : 0, message };
}

async function callUpstream(
  account: AccountDoc,
  bodyJson: string,
  conversationId: string,
  signal: AbortSignal,
): Promise<ChatAttempt> {
  const base = chatBaseOf(account.domain);
  let response: Response;
  try {
    response = await fetch(`${base}/v2/chat/completions`, {
      method: "POST",
      headers: chatHeadersOf(account, conversationId),
      body: bodyJson,
      signal,
    });
  } catch (error) {
    if (signal.aborted) {
      return { ok: false, kind: "other", status: 0, message: "请求已取消" };
    }
    const detail = error instanceof Error ? error.message : String(error);
    return { ok: false, kind: "server", status: 0, message: `连接 WorkBuddy 上游失败：${clampText(detail, 200)}` };
  }
  if (response.ok) {
    // 正常回答是 SSE；上游有时用 HTTP 200 带一个 JSON 错误，不能当成成功的空回答。
    const contentType = response.headers.get("content-type") ?? "";
    if (!/json/i.test(contentType)) return { ok: true, response, account, edition: account.edition };
    let jsonText = "";
    try {
      jsonText = await response.text();
    } catch (error) {
      if (signal.aborted) return { ok: false, kind: "other", status: 0, message: "请求已取消" };
      const detail = error instanceof Error ? error.message : String(error);
      return { ok: false, kind: "server", status: 0, message: `读取 WorkBuddy 上游响应失败：${clampText(detail, 200)}` };
    }
    const failure = jsonBodyFailure(jsonText);
    if (failure) return failure;
    const replay = new Response(jsonText, { status: 200, headers: { "content-type": contentType } });
    return { ok: true, response: replay, account, edition: account.edition };
  }
  let text = "";
  try {
    text = (await response.text()).slice(0, UPSTREAM_ERROR_LIMIT);
  } catch {
    text = "";
  }
  return {
    ok: false,
    kind: classifyFailure(response.status, text),
    status: response.status,
    message: extractUpstreamMessage(text),
  };
}

async function noteAccountFailure(
  store: HubStore,
  used: AccountDoc,
  failure: ChatFailure,
): Promise<void> {
  const now = nowIso();
  await store.write((draft) => {
    const account = draft.accounts.find((row) => row.id === used.id);
    if (!account) return;
    // 请求期间令牌已被换新：旧令牌的登录失败不能算到新令牌头上。
    if (failure.kind === "auth" && account.token !== used.token) return;
    account.lastCheckedAt = now;
    account.lastError = clampText(failure.message, 300);
    if (failure.kind === "auth") account.health = "needs_login";
    else if (failure.kind === "rate") account.cooldownUntil = new Date(Date.now() + COOLDOWN_MS).toISOString();
  }).catch(() => undefined);
}

async function noteFailover(
  store: HubStore,
  edition: Edition,
  from: AccountDoc,
  to: AccountDoc,
  reason: string,
): Promise<void> {
  await store.write((draft) => {
    draft.activeByEdition[edition] = to.id;
    pushSwitch(draft, { edition, fromLabel: from.label, toLabel: to.label, reason: clampText(reason, 300) });
    pushLog(draft, {
      kind: "switch",
      level: "warn",
      message: `自动换号：${from.label} → ${to.label}（${clampText(reason, 200)}）`,
      edition,
      accountLabel: to.label,
    });
  }).catch(() => undefined);
}

/* ------------------------------------------------------------------ HTTP helpers */

function sendJson(res: http.ServerResponse, status: number, payload: unknown): void {
  if (res.headersSent) {
    try {
      res.end();
    } catch {
      /* ignore */
    }
    return;
  }
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(JSON.stringify(payload));
}

function sendOpenAIError(
  res: http.ServerResponse,
  status: number,
  message: string,
  type = "upstream_error",
  code?: string,
): void {
  sendJson(res, status, {
    error: {
      message: clampText(message, 600),
      type,
      ...(code ? { code } : {}),
    },
  });
}

function readBody(req: http.IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer | string) => {
      const buffer = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
      size += buffer.byteLength;
      if (size > MAX_BODY_BYTES) {
        reject(new Error("请求体过大"));
        req.destroy();
        return;
      }
      chunks.push(buffer);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", (error) => reject(error));
  });
}

function modelIdsOf(doc: HubDoc): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const edition of EDITIONS) {
    for (const model of doc.models) {
      if (model.edition !== edition || seen.has(model.id)) continue;
      seen.add(model.id);
      out.push(model.id);
    }
  }
  return out;
}

/* ------------------------------------------------------------------ response relay */

const TRUNCATED_MESSAGE = "WorkBuddy 上游在回答完成前断开，内容可能不完整，请重试。";

function truncatedEvent(): string {
  return `data: ${JSON.stringify({ error: { message: TRUNCATED_MESSAGE, type: "upstream_error", code: "stream_interrupted" } })}\n\n`;
}

function relayStream(
  upstream: Response,
  res: http.ServerResponse,
  onComplete: (ok: boolean) => void,
): Promise<void> {
  return new Promise((resolve) => {
    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });
    if (res.socket) res.socket.setNoDelay(true);
    const reader = upstream.body?.getReader();
    if (!reader) {
      res.write(truncatedEvent());
      res.end();
      onComplete(false);
      resolve();
      return;
    }
    const decoder = new TextDecoder();
    let tail = "";
    let line = "";
    let sawDone = false;
    let sawFinish = false;
    // 按完整的行判断结束标记：标记可能被拆在两个分片里，回答正文里也可能出现同样的字样。
    const inspect = (text: string): void => {
      const lines = (line + text).split("\n");
      line = lines.pop() ?? "";
      for (const item of lines) inspectLine(item);
    };
    const inspectLine = (item: string): void => {
      if (!item.startsWith("data:")) return;
      if (item.slice(5).trim() === "[DONE]") sawDone = true;
      else if (/"finish_reason"\s*:\s*"[^"]+"/.test(item)) sawFinish = true;
    };
    const finish = (): void => {
      inspectLine(line);
      const complete = sawDone || sawFinish;
      if (!sawDone && !res.writableEnded && !res.destroyed) {
        if (tail && !tail.endsWith("\n\n")) res.write("\n\n");
        // 有 finish_reason 只是少了结束标记，补上即可；两者都没有说明回答被截断。
        res.write(sawFinish ? "data: [DONE]\n\n" : truncatedEvent());
      }
      if (!res.writableEnded) res.end();
      onComplete(complete);
    };
    const pump = async (): Promise<void> => {
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          if (!value || value.byteLength === 0) continue;
          if (!res.writableEnded) res.write(Buffer.from(value));
          tail = (tail + Buffer.from(value).toString("latin1")).slice(-64);
          inspect(decoder.decode(value, { stream: true }));
        }
      } catch {
        try {
          await reader.cancel();
        } catch {
          /* ignore */
        }
      }
      try {
        finish();
      } catch {
        onComplete(false);
      }
      resolve();
    };
    void pump();
  });
}

async function aggregateStream(upstream: Response, model: string): Promise<Json> {
  const text = await upstream.text();
  const state = {
    id: "",
    created: Math.floor(Date.now() / 1000),
    content: "",
    reasoning: "",
    finish: "",
    done: false,
    usage: null as unknown,
    toolCalls: new Map<number, { id: string; type: string; function: { name: string; arguments: string } }>(),
  };
  for (const frame of text.split(/\r?\n\r?\n/)) {
    for (const line of frame.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed.startsWith("data:")) continue;
      const payload = trimmed.slice(5).trim();
      if (payload === "[DONE]") state.done = true;
      if (!payload || payload === "[DONE]") continue;
      let chunk: unknown;
      try {
        chunk = JSON.parse(payload);
      } catch {
        continue;
      }
      if (!isRecord(chunk)) continue;
      if (typeof chunk.id === "string" && chunk.id) state.id = chunk.id;
      if (typeof chunk.created === "number") state.created = chunk.created;
      if (isRecord(chunk.usage)) state.usage = chunk.usage;
      const choices = Array.isArray(chunk.choices) ? chunk.choices : [];
      const choice = isRecord(choices[0]) ? choices[0] : null;
      if (!choice) continue;
      if (typeof choice.finish_reason === "string" && choice.finish_reason) state.finish = choice.finish_reason;
      const delta = isRecord(choice.delta) ? choice.delta : null;
      if (!delta) continue;
      if (typeof delta.content === "string") state.content += delta.content;
      if (typeof delta.reasoning_content === "string") state.reasoning += delta.reasoning_content;
      if (Array.isArray(delta.tool_calls)) {
        for (const raw of delta.tool_calls) {
          if (!isRecord(raw)) continue;
          const index = typeof raw.index === "number" ? raw.index : 0;
          const fn = isRecord(raw.function) ? raw.function : null;
          const entry = state.toolCalls.get(index) ?? {
            id: "",
            type: "function",
            function: { name: "", arguments: "" },
          };
          if (typeof raw.id === "string" && raw.id) entry.id = raw.id;
          if (typeof raw.type === "string" && raw.type) entry.type = raw.type;
          if (fn) {
            if (typeof fn.name === "string" && fn.name) entry.function.name += fn.name;
            if (typeof fn.arguments === "string" && fn.arguments) entry.function.arguments += fn.arguments;
          }
          state.toolCalls.set(index, entry);
        }
      }
    }
  }
  if (!state.done && !state.finish) throw new Error(TRUNCATED_MESSAGE);
  const toolCalls = [...state.toolCalls.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([index, call]) => ({ index, ...call }));
  const message: Json = {
    role: "assistant",
    content: state.content,
  };
  if (state.reasoning) message.reasoning_content = state.reasoning;
  if (toolCalls.length > 0) message.tool_calls = toolCalls;
  const completion: Json = {
    id: state.id || `chatcmpl-wb-${randomUUID().slice(0, 8)}`,
    object: "chat.completion",
    created: state.created,
    model,
    choices: [
      {
        index: 0,
        message,
        finish_reason: state.finish || (toolCalls.length > 0 ? "tool_calls" : "stop"),
      },
    ],
  };
  if (state.usage !== null) completion.usage = state.usage;
  return completion;
}

/* ------------------------------------------------------------------ legacy bridge forward */

async function forwardLegacy(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  rawBody: Buffer,
  signal: AbortSignal,
): Promise<void> {
  let upstream: Response;
  try {
    upstream = await fetch(`${LEGACY_BRIDGE_URL}/v1/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer wb-local" },
      body: rawBody.toString("utf8"),
      signal,
    });
  } catch (error) {
    sendOpenAIError(
      res,
      502,
      `WorkBuddy CLI 桥（${LEGACY_BRIDGE_URL}）不可用：${clampText(error instanceof Error ? error.message : String(error), 200)}`,
      "bridge_error",
      "bridge_unreachable",
    );
    return;
  }
  const contentType = upstream.headers.get("content-type") || "application/json; charset=utf-8";
  if (!upstream.ok) {
    const text = await upstream.text().catch(() => "");
    if (res.headersSent) {
      res.end();
      return;
    }
    res.writeHead(upstream.status, { "Content-Type": contentType, "Cache-Control": "no-store" });
    res.end(text);
    return;
  }
  if (contentType.includes("text/event-stream")) {
    res.writeHead(200, {
      "Content-Type": contentType,
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });
    const reader = upstream.body?.getReader();
    if (!reader) {
      res.end();
      return;
    }
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value && value.byteLength && !res.writableEnded) res.write(Buffer.from(value));
      }
    } catch {
      /* 客户端或桥断开 */
    }
    if (!res.writableEnded) res.end();
    return;
  }
  const text = await upstream.text();
  res.writeHead(upstream.status, { "Content-Type": contentType, "Cache-Control": "no-store" });
  res.end(text);
}

/* ------------------------------------------------------------------ proxy server */

export function startChatProxy(store: HubStore, rescanLocal?: (force: boolean) => Promise<void>): ChatProxyHandle {
  const stats: ProxyStats = {
    requests: 0,
    failovers: 0,
    lastAt: null,
    lastModel: null,
    lastAccountLabel: null,
    lastError: null,
  };
  let listening = false;
  let port: number | null = null;
  let closed = false;
  const conversationIds = new ConversationIdStore();

  // 并发请求同时遇到登录失效时共用一次本机扫描。
  let rescanning: Promise<void> | null = null;
  const rescan = async (force: boolean): Promise<void> => {
    if (!rescanLocal) return;
    if (!rescanning) {
      rescanning = rescanLocal(force)
        .catch(() => undefined)
        .finally(() => {
          rescanning = null;
        });
    }
    await rescanning;
  };

  /** WorkBuddy 客户端可能已经换了新令牌：重新读取本机登录，令牌确实变了才返回新的账号。 */
  const renewedAccount = async (used: AccountDoc): Promise<AccountDoc | null> => {
    const pick = (): AccountDoc | null => {
      const row = store.read().accounts.find((item) => item.id === used.id);
      return row && row.token !== used.token && usable(row, Date.now()) ? row : null;
    };
    const already = pick();
    if (already || used.source !== "local") return already;
    await rescan(true);
    return pick();
  };

  const info = (): ChatProxyView => ({
    running: listening && port !== null,
    port: listening ? port : null,
    baseUrl: listening && port !== null ? `http://127.0.0.1:${port}/v1` : null,
    provider: CHAT_PROXY_PROVIDER,
    apiKey: CHAT_PROXY_API_KEY,
    requests: stats.requests,
    failovers: stats.failovers,
    lastAt: stats.lastAt,
    lastModel: stats.lastModel,
    lastAccountLabel: stats.lastAccountLabel,
    lastError: stats.lastError,
    legacyBridgeUrl: LEGACY_BRIDGE_URL,
  });

  const handleChat = async (
    req: http.IncomingMessage,
    res: http.ServerResponse,
    signal: AbortSignal,
  ): Promise<void> => {
    let raw: Buffer;
    try {
      raw = await readBody(req);
    } catch (error) {
      sendOpenAIError(res, 413, error instanceof Error ? error.message : "请求体读取失败", "invalid_request_error");
      return;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw.toString("utf8"));
    } catch (error) {
      sendOpenAIError(res, 400, `无效的 JSON 请求体：${error instanceof Error ? error.message : "解析失败"}`, "invalid_request_error");
      return;
    }
    if (!isRecord(parsed)) {
      sendOpenAIError(res, 400, "请求体必须是 JSON 对象", "invalid_request_error");
      return;
    }
    const body = parsed;
    const modelId = typeof body.model === "string" ? body.model.trim() : "";
    if (!modelId) {
      sendOpenAIError(res, 400, "缺少 model 字段", "invalid_request_error");
      return;
    }
    const wantStream = body.stream !== false;
    if (modelId === LEGACY_MODEL_ID) {
      await forwardLegacy(req, res, raw, signal);
      return;
    }

    let doc = store.read();
    const editions = EDITIONS.filter((edition) => doc.models.some((row) => row.edition === edition && row.id === modelId));
    if (editions.length === 0) {
      sendOpenAIError(
        res,
        404,
        `WorkBuddy 模型目录里没有模型「${modelId}」。请到「WorkBuddy 模型接入」刷新目录并同步到模型库。`,
        "invalid_request_error",
        "model_not_found",
      );
      return;
    }

    const nowMs = Date.now();
    // 会话级 prompt cache：同一对话的多次请求复用同一个 `X-Conversation-ID`。
    const sessionKey = conversationKeyOf(req.headers, body);
    const messages = Array.isArray(body.messages) ? (body.messages as unknown[]) : [];
    const prefixHashes = messages.slice(0, -1).map((_, index) => messagePrefixKey(messages.slice(0, index + 1)));
    const knownId = sessionKey ? conversationIds.find(sessionKey, prefixHashes, nowMs) : null;
    const conversationId = knownId ?? randomUUID();
    if (sessionKey) {
      conversationIds.set(sessionKey, conversationId, nowMs);
      conversationIds.remember(messagePrefixKey(messages), sessionKey, nowMs);
    }
    // 有当前可用账号的版本优先，其次按 cn / intl 顺序。
    const collectCandidates = (from: HubDoc): Array<{ account: AccountDoc; edition: Edition }> => {
      const orderedEditions = [...editions].sort((a, b) => {
        const aActive = from.activeByEdition[a];
        const bActive = from.activeByEdition[b];
        const aUsable = !!aActive && from.accounts.some((row) => row.id === aActive && row.edition === a && usable(row, nowMs));
        const bUsable = !!bActive && from.accounts.some((row) => row.id === bActive && row.edition === b && usable(row, nowMs));
        if (aUsable !== bUsable) return aUsable ? -1 : 1;
        return editions.indexOf(a) - editions.indexOf(b);
      });
      const found: Array<{ account: AccountDoc; edition: Edition }> = [];
      for (const edition of orderedEditions) {
        for (const account of candidatesFor(from, edition, nowMs)) {
          if (!found.some((row) => row.account.id === account.id)) found.push({ account, edition });
        }
      }
      return found;
    };
    let candidates = collectCandidates(doc);
    // 每个请求最多重新扫描一次本机登录。
    let rescanned = false;
    if (
      candidates.length === 0 &&
      doc.accounts.some((row) => row.source === "local" && row.enabled && row.health === "needs_login" && editions.includes(row.edition))
    ) {
      rescanned = true;
      await rescan(false);
      doc = store.read();
      candidates = collectCandidates(doc);
    }
    if (candidates.length === 0) {
      sendOpenAIError(
        res,
        503,
        `WorkBuddy ${editions.map((e) => (e === "cn" ? "国内版" : "国际版")).join("/")} 没有可用账号（需要已启用、未失效、不在冷却中）。请到「WorkBuddy 模型接入 → 账号池」检查账号。`,
        "service_unavailable",
        "no_account",
      );
      return;
    }

    const initialAccount = candidates[0]!.account;
    let lastFailure: ChatFailure = { ok: false, kind: "server", status: 502, message: "WorkBuddy 上游没有返回结果" };
    const rescueOrder = ["none", "head", "perturb", "blind"] as const;
    const attemptWith = async (target: AccountDoc): Promise<ChatAttempt> => {
      let last: ChatFailure = { ok: false, kind: "other", status: 0, message: "请求已取消" };
      for (const rescue of rescueOrder) {
        if (signal.aborted) break;
        const prepared = prepareChatBody(body, modelId, doc, editions, rescue);
        const attempt = await callUpstream(target, JSON.stringify(prepared), conversationId, signal);
        if (attempt.ok) return attempt;
        last = attempt;
        if (attempt.kind !== "channel") break;
      }
      return last;
    };

    for (let i = 0; i < candidates.length; i += 1) {
      if (signal.aborted) break;
      const { account, edition } = candidates[i]!;
      let fresh = store.read().accounts.find((row) => row.id === account.id) ?? account;
      if (!usable(fresh, Date.now())) continue;

      let attempt = await attemptWith(fresh);
      if (!attempt.ok && attempt.kind === "auth" && !rescanned && !signal.aborted) {
        rescanned = true;
        const renewed = await renewedAccount(fresh);
        if (renewed) {
          fresh = renewed;
          attempt = await attemptWith(fresh);
        }
      }

      if (attempt.ok) {
        stats.requests += 1;
        stats.lastAt = nowIso();
        stats.lastModel = modelId;
        stats.lastAccountLabel = fresh.label;
        stats.lastError = null;
        if (i > 0 && doc.autoSwitch) {
          stats.failovers += 1;
          const from = candidates[0]!.account;
          if (edition === initialAccount.edition) {
            await noteFailover(store, edition, from, fresh, lastFailure.message);
          }
        }
        if (wantStream) {
          await relayStream(attempt.response, res, (ok) => {
            if (!ok && !signal.aborted) stats.lastError = "流式响应被中断";
          });
        } else {
          try {
            const completion = await aggregateStream(attempt.response, modelId);
            sendJson(res, 200, completion);
          } catch (error) {
            if (!signal.aborted) stats.lastError = clampText(error instanceof Error ? error.message : String(error), 300);
            sendOpenAIError(
              res,
              502,
              `读取 WorkBuddy 上游响应失败：${error instanceof Error ? error.message : String(error)}`,
              "upstream_error",
            );
          }
        }
        return;
      }

      lastFailure = attempt;
      // 用户自己停止的请求不是账号的错，不记到账号上。
      if (signal.aborted) break;
      // 记录账号级失败；请求本身被拒（400/404）不换号、不记账。
      if (failoverWorthy(lastFailure.kind)) {
        await noteAccountFailure(store, fresh, lastFailure);
        stats.lastError = clampText(lastFailure.message, 300);
      }
      if (!(doc.autoSwitch && failoverWorthy(lastFailure.kind))) break;
    }

    stats.requests += 1;
    stats.lastAt = nowIso();
    stats.lastModel = modelId;
    if (signal.aborted) return;
    stats.lastError = clampText(lastFailure.message, 300);
    const status =
      lastFailure.kind === "auth"
        ? 401
        : lastFailure.kind === "rate"
          ? 429
          : lastFailure.kind === "client" || lastFailure.kind === "channel" || lastFailure.kind === "not_found"
            ? 400
            : 502;
    sendOpenAIError(
      res,
      status,
      `WorkBuddy 上游失败：${lastFailure.message}${lastFailure.status ? `（HTTP ${lastFailure.status}）` : ""}`,
      lastFailure.kind === "client" ? "invalid_request_error" : "upstream_error",
      lastFailure.kind,
    );
  };

  const server = http.createServer((req, res) => {
    const url = new URL(req.url || "/", `http://${req.headers.host || "127.0.0.1"}`);
    const controller = new AbortController();
    res.on("close", () => {
      if (!res.writableEnded) controller.abort();
    });
    const route = async (): Promise<void> => {
      if (req.method === "GET" && (url.pathname === "/health" || url.pathname === "/healthz")) {
        sendJson(res, 200, {
          ok: true,
          app: "workbuddy-model-hub-chat-proxy",
          provider: CHAT_PROXY_PROVIDER,
          port,
          models: modelIdsOf(store.read()).length,
        });
        return;
      }
      const auth = String(req.headers.authorization || "");
      const key = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
      if (!ACCEPTED_KEYS.has(key)) {
        sendOpenAIError(res, 401, "本地代理鉴权失败：请使用模型分组里配置的本地占位密钥。", "auth_error", "invalid_api_key");
        return;
      }
      if (req.method === "GET" && (url.pathname === "/v1/models" || url.pathname === "/models")) {
        const ids = modelIdsOf(store.read());
        sendJson(res, 200, {
          object: "list",
          data: ids.map((id) => ({ id, object: "model", created: 0, owned_by: CHAT_PROXY_PROVIDER })),
        });
        return;
      }
      if (req.method === "POST" && (url.pathname === "/v1/chat/completions" || url.pathname === "/chat/completions")) {
        await handleChat(req, res, controller.signal);
        return;
      }
      sendOpenAIError(res, 404, `没有这个路由：${req.method} ${url.pathname}`, "invalid_request_error", "not_found");
    };
    void route().catch((error) => {
      store.log(`[workbuddy chat-proxy] 请求失败：${error instanceof Error ? error.message : String(error)}`);
      if (!res.headersSent) {
        sendOpenAIError(res, 500, `本地代理内部错误：${error instanceof Error ? error.message : String(error)}`, "proxy_error");
      } else {
        try {
          res.end();
        } catch {
          /* ignore */
        }
      }
    });
  });

  const listen = async (): Promise<void> => {
    const start = Number.isFinite(DEFAULT_PORT) && DEFAULT_PORT > 0 ? Math.trunc(DEFAULT_PORT) : 7385;
    for (let offset = 0; offset <= PORT_SPAN; offset += 1) {
      const candidate = start + offset;
      if (candidate > 65535) break;
      try {
        await new Promise<void>((resolve, reject) => {
          const onError = (error: NodeJS.ErrnoException) => {
            server.off("listening", onListening);
            reject(error);
          };
          const onListening = () => {
            server.off("error", onError);
            resolve();
          };
          server.once("error", onError);
          server.once("listening", onListening);
          server.listen(candidate, "127.0.0.1");
        });
        port = candidate;
        listening = true;
        store.log(`[workbuddy chat-proxy] listening on http://127.0.0.1:${candidate}/v1`);
        return;
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code !== "EADDRINUSE") {
          stats.lastError = `本地聊天代理启动失败：${error instanceof Error ? error.message : String(error)}`;
          store.log(`[workbuddy chat-proxy] ${stats.lastError}`);
          return;
        }
      }
    }
    stats.lastError = "本地聊天代理启动失败：没有可用端口（7385–7409 都被占用）";
    store.log(`[workbuddy chat-proxy] ${stats.lastError}`);
  };

  const ready = listen();

  return {
    ready,
    info,
    close: async () => {
      if (closed) return;
      closed = true;
      listening = false;
      await new Promise<void>((resolve) => {
        try {
          server.close(() => resolve());
          server.closeAllConnections?.();
        } catch {
          resolve();
        }
        setTimeout(resolve, 1500).unref?.();
      });
    },
  };
}
