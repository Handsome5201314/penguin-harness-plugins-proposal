/**
 * 本机 WorkBuddy 登录态读取（只读）。
 *
 * 扫描 WorkBuddy 桌面客户端留下的 `.info` 登录文件：
 *   - `~/.workbuddy/auth/*.info`
 *   - Windows：`%LOCALAPPDATA%/CodeBuddyExtension/Data/Public/auth/*.info` 与 `%APPDATA%/...`
 *   - macOS：`~/Library/Application Support/CodeBuddyExtension/Data/Public/auth/*.info`
 *   - Linux：XDG config / data 下的 `CodeBuddyExtension/Data/Public/auth/*.info`
 * 也支持 `WORKBUDDY_AUTH_FILE` 指定单个文件与 `WORKBUDDY_APP_EXECUTABLE` 指定客户端可执行文件。
 *
 * Windows 新版客户端把 accessToken / refreshToken / 账号字段存成
 * `{$wbEncrypted: 1, envelope: "<base64>"}`。这里不内置任何密钥，而是像客户端自己一样
 * 以 `ELECTRON_RUN_AS_NODE=1` 启动客户端可执行文件，通过它自己的存储绑定
 * `loggerGet()` 取得 `atRestSecretKey`，再按字段 AAD 做 AES-256-GCM 解密。
 *
 * 本模块只读：不会写回或修改 WorkBuddy 的登录文件，也不会把令牌写进日志或错误信息。
 * 返回给上层的只有账号识别信息与令牌本身（交给服务端账号池保存）。
 */
import { execFile } from "node:child_process";
import { createDecipheriv, createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import type { Edition } from "./types.js";

export interface LocalCredential {
  /** 稳定账号标识（sha256 前 24 位），同一账号重复扫描保持不变。 */
  sourceId: string;
  edition: Edition;
  accessToken: string;
  refreshToken: string;
  domain: string;
  uid: string;
  uin: string;
  enterpriseId: string;
  nickname: string;
  expiresAtMs: number;
  lastRefreshAtMs: number | null;
  live: boolean;
  filePath: string;
}

export interface LocalScanResult {
  supported: boolean;
  scannedAt: string;
  foundFiles: number;
  credentials: LocalCredential[];
  errors: string[];
}

interface AtRestKey {
  key: Buffer;
  keyId: string;
}

const LIVE_AUTH_FILENAMES = ["workbuddy-desktop.info", "workbuddy-desktop-ai.info"];
const VERSIONED_EXE_NAMES = ["WorkBuddyAI-app.exe", "WorkBuddy-app.exe", "WorkBuddy.exe", "WorkBuddyAI.exe"];
const EXE_FLAT_NAMES = ["WorkBuddy.exe", "WorkBuddyAI.exe"];
const KEY_BINDING_CODE =
  "try{process.stdout.write(process._linkedBinding('electron_browser_workbuddy_storage').loggerGet())}catch(e){process.exitCode=3;process.stderr.write(String(e&&e.message||e))}";
const KEY_TTL_MS = 5 * 60 * 1000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isEncryptedWrapper(value: unknown): value is Record<string, unknown> & { envelope: string } {
  return isRecord(value) && value.$wbEncrypted === 1 && typeof value.envelope === "string";
}

function hasEncryptedFields(text: string): boolean {
  try {
    const parsed: unknown = JSON.parse(text);
    if (!isRecord(parsed)) return false;
    const auth = isRecord(parsed.auth) ? parsed.auth : parsed;
    const identity = isRecord(parsed.account) ? parsed.account : parsed;
    return (
      isEncryptedWrapper(auth.accessToken) ||
      isEncryptedWrapper(auth.refreshToken) ||
      isEncryptedWrapper(auth.domain) ||
      isEncryptedWrapper(identity.nickname) ||
      isEncryptedWrapper(identity.displayName) ||
      isEncryptedWrapper(identity.enterpriseUserName) ||
      isEncryptedWrapper(identity.uin) ||
      isEncryptedWrapper(identity.uid) ||
      isEncryptedWrapper(identity.enterpriseId)
    );
  } catch {
    return false;
  }
}

/** 根据凭据里的 domain 判定国内版 / 国际版；无法识别时按原插件惯例归入国内版。 */
export function editionOfDomain(domain: string): Edition {
  const lowered = domain.trim().toLowerCase();
  if (lowered === "workbuddy.ai" || lowered.endsWith(".workbuddy.ai")) return "intl";
  if (lowered === "codebuddy.ai" || lowered.endsWith(".codebuddy.ai")) return "intl";
  return "cn";
}

/** 兼容秒与毫秒时间戳。 */
function expiryToMs(value: number): number {
  if (value <= 0) return 0;
  return value > 0xe8d4a51000 ? value : value * 1000;
}

function numericFieldMs(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? expiryToMs(value) : null;
}

function authDirs(): string[] {
  const home = homedir();
  const out: string[] = [];
  const add = (dir: string) => {
    if (dir && !out.includes(dir)) out.push(dir);
  };
  add(join(home, ".workbuddy", "auth"));
  if (process.platform === "win32") {
    const local = process.env.LOCALAPPDATA || join(home, "AppData", "Local");
    const roaming = process.env.APPDATA || join(home, "AppData", "Roaming");
    add(join(local, "CodeBuddyExtension", "Data", "Public", "auth"));
    add(join(roaming, "CodeBuddyExtension", "Data", "Public", "auth"));
  } else if (process.platform === "darwin") {
    add(join(home, "Library", "Application Support", "CodeBuddyExtension", "Data", "Public", "auth"));
  } else {
    const config = process.env.XDG_CONFIG_HOME || join(home, ".config");
    const data = process.env.XDG_DATA_HOME || join(home, ".local", "share");
    add(join(config, "CodeBuddyExtension", "Data", "Public", "auth"));
    add(join(data, "CodeBuddyExtension", "Data", "Public", "auth"));
  }
  return out;
}

function listAuthFiles(): string[] {
  const files: string[] = [];
  const add = (file: string) => {
    if (file && !files.includes(file)) files.push(file);
  };
  const explicit = (process.env.WORKBUDDY_AUTH_FILE ?? "").trim();
  if (explicit) add(explicit);
  for (const dir of authDirs()) {
    let names: string[] = [];
    try {
      if (!existsSync(dir)) continue;
      names = readdirSync(dir).filter((name) => name.toLowerCase().endsWith(".info")).sort();
    } catch {
      continue;
    }
    for (const name of names) add(join(dir, name));
  }
  return files;
}

function staticExecutableCandidates(): string[] {
  const out: string[] = [];
  const add = (p: string | undefined | null) => {
    if (p && p.trim() && !out.includes(p)) out.push(p);
  };
  const explicit = (process.env.WORKBUDDY_APP_EXECUTABLE ?? "").trim();
  if (explicit) add(explicit);
  const home = homedir();
  const local = process.env.LOCALAPPDATA || join(home, "AppData", "Local");
  const roots: string[] = [];
  for (const sub of [["Programs", "WorkBuddy"], ["WorkBuddy"], ["Programs", "WorkBuddyAI"], ["WorkBuddyAI"]]) {
    roots.push(join(local, ...sub));
  }
  for (const base of [process.env.ProgramFiles, process.env["ProgramFiles(x86)"], process.env.ProgramW6432]) {
    if (!base) continue;
    roots.push(join(base, "WorkBuddy"));
    roots.push(join(base, "WorkBuddyAI"));
  }
  for (const root of roots) {
    for (const name of EXE_FLAT_NAMES) add(join(root, name));
  }
  return out;
}

function execText(file: string, args: string[], timeout: number): Promise<string> {
  return new Promise((resolve) => {
    try {
      execFile(file, args, { timeout, windowsHide: true, maxBuffer: 1024 * 1024 }, (error, stdout) => {
        resolve(error ? "" : String(stdout));
      });
    } catch {
      resolve("");
    }
  });
}

/** 从 Windows 卸载注册表项里找 WorkBuddy 的安装位置（支持自定义盘符安装）。 */
async function registryExecutableCandidates(): Promise<string[]> {
  if (process.platform !== "win32") return [];
  const out: string[] = [];
  const add = (p: string) => {
    const cleaned = p.trim().replace(/^"|"$/g, "").replace(/,\d+$/, "").trim();
    if (cleaned && !out.includes(cleaned)) out.push(cleaned);
  };
  const roots = [
    "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall",
    "HKLM\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall",
    "HKLM\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall",
  ];
  for (const root of roots) {
    const text = await execText("reg.exe", ["query", root, "/s", "/f", "WorkBuddy"], 4000);
    for (const line of text.split(/\r?\n/)) {
      const match = /^\s*(DisplayIcon|InstallLocation|UninstallString)\s+REG_\w+\s+(.+)$/i.exec(line);
      if (!match) continue;
      const value = match[2].trim().replace(/^"|"$/g, "");
      if (match[1].toLowerCase() === "displayicon") {
        add(value);
      } else if (match[1].toLowerCase() === "installlocation") {
        for (const name of EXE_FLAT_NAMES) add(join(value, name));
      } else {
        const exeMatch = /^"?([^"]*?(?:WorkBuddyAI|WorkBuddy)[^"\\/]*\.exe)"?/i.exec(value);
        if (exeMatch) add(exeMatch[1]);
      }
    }
  }
  return out;
}

/** 把版本化安装布局里的启动器/根目录可执行文件解析成真正的 Electron 本体。 */
function resolveExecutablePath(exe: string): string | null {
  try {
    if (!existsSync(exe)) return null;
    const base = basename(exe);
    if (
      VERSIONED_EXE_NAMES.some((name) => name.toLowerCase() === base.toLowerCase()) &&
      existsSync(join(dirname(exe), ".versioned-layout-complete.json"))
    ) {
      return exe;
    }
    const install = dirname(exe);
    if (existsSync(join(install, "resources", "app.asar"))) return exe;
    const versionsDir = join(install, "versions");
    try {
      const record = readFileSync(join(install, "activation.record"), "utf8");
      const version = (record.split(/\r?\n/)[3] ?? "").trim();
      if (version && /^\d[\w.\-+]*$/.test(version)) {
        for (const name of VERSIONED_EXE_NAMES) {
          const candidate = join(versionsDir, version, name);
          if (existsSync(candidate)) return candidate;
        }
      }
    } catch {
      /* 没有 activation.record 时继续看版本目录 */
    }
    try {
      for (const entry of readdirSync(versionsDir)) {
        try {
          const layoutRaw = readFileSync(join(versionsDir, entry, ".versioned-layout-complete.json"), "utf8");
          const parsed: unknown = JSON.parse(layoutRaw);
          if (!isRecord(parsed)) continue;
          const exeName = typeof parsed.executable === "string" ? basename(parsed.executable) : "";
          if (!exeName || !VERSIONED_EXE_NAMES.some((name) => name.toLowerCase() === exeName.toLowerCase())) continue;
          const version = typeof parsed.version === "string" && parsed.version ? parsed.version : entry;
          const candidate = join(versionsDir, version, exeName);
          if (existsSync(candidate)) return candidate;
        } catch {
          /* 跳过读不懂的版本目录 */
        }
      }
    } catch {
      /* versions 目录不存在 */
    }
    return null;
  } catch {
    return null;
  }
}

async function discoverExecutable(): Promise<string | null> {
  const staticList = staticExecutableCandidates();
  for (const candidate of staticList) {
    const resolved = resolveExecutablePath(candidate);
    if (resolved) return resolved;
  }
  for (const candidate of await registryExecutableCandidates()) {
    const resolved = resolveExecutablePath(candidate);
    if (resolved) return resolved;
  }
  return null;
}

let cachedKey: { value: AtRestKey; at: number } | null = null;

function invalidateCachedKey(): void {
  cachedKey = null;
}

function fetchAtRestKeyPayload(exe: string): Promise<string> {
  return new Promise((resolve, reject) => {
    try {
      execFile(
        exe,
        ["-e", KEY_BINDING_CODE],
        {
          env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
          timeout: 15_000,
          windowsHide: true,
          maxBuffer: 1024 * 1024,
        },
        (error, stdout) => {
          if (error) {
            reject(new Error("启动本机 WorkBuddy 客户端读取存储密钥失败"));
            return;
          }
          const payload = String(stdout).trim();
          if (!payload) {
            reject(new Error("本机 WorkBuddy 客户端没有返回存储密钥"));
            return;
          }
          resolve(payload);
        },
      );
    } catch {
      reject(new Error("无法启动本机 WorkBuddy 客户端读取存储密钥"));
    }
  });
}

async function getAtRestKey(force = false): Promise<AtRestKey> {
  if (!force && cachedKey && Date.now() - cachedKey.at < KEY_TTL_MS) return cachedKey.value;
  const exe = await discoverExecutable();
  if (!exe) throw new Error("没有找到本机 WorkBuddy 客户端可执行文件，无法解密登录文件");
  const payload = await fetchAtRestKeyPayload(exe);
  let parsed: unknown;
  try {
    parsed = JSON.parse(payload);
  } catch {
    throw new Error("本机 WorkBuddy 返回的存储密钥格式无法识别");
  }
  const secret = isRecord(parsed) && typeof parsed.atRestSecretKey === "string" ? parsed.atRestSecretKey : "";
  if (!secret) throw new Error("本机 WorkBuddy 返回的存储密钥为空");
  const key = createHash("sha256").update(secret, "utf8").digest();
  const keyId = createHash("sha256").update(key).digest("hex").slice(0, 16);
  const value: AtRestKey = { key, keyId };
  cachedKey = { value, at: Date.now() };
  return value;
}

function fieldAad(keyId: string, suite: number): Buffer {
  const u32 = (value: number): Buffer => {
    const buf = Buffer.allocUnsafe(4);
    buf.writeUInt32BE(value);
    return buf;
  };
  const lp = (value: string): Buffer => {
    const buf = Buffer.from(value, "utf8");
    return Buffer.concat([u32(buf.length), buf]);
  };
  return Buffer.concat([
    Buffer.from("WB-AAD\0", "ascii"),
    Buffer.from([1]),
    lp("WBEV1"),
    lp("sym-v1"),
    u32(suite),
    lp(keyId),
    Buffer.from([2]),
    Buffer.from([0]),
    Buffer.from([0]),
  ]);
}

function openEncryptedField(wrapper: Record<string, unknown> & { envelope: string }, atRest: AtRestKey): string {
  let envelope: unknown;
  try {
    envelope = JSON.parse(Buffer.from(wrapper.envelope, "base64").toString("utf8"));
  } catch {
    throw new Error("encrypted_field_invalid");
  }
  if (!isRecord(envelope) || typeof envelope.keyId !== "string" || typeof envelope.suite !== "number") {
    throw new Error("encrypted_field_invalid");
  }
  if (envelope.keyId !== atRest.keyId) throw new Error("key_mismatch");
  if (
    typeof envelope.nonce !== "string" ||
    typeof envelope.authTag !== "string" ||
    typeof envelope.ciphertext !== "string" ||
    !Number.isInteger(envelope.suite) ||
    envelope.suite < 0
  ) {
    throw new Error("encrypted_field_invalid");
  }
  const decipher = createDecipheriv("aes-256-gcm", atRest.key, Buffer.from(envelope.nonce, "base64"), { authTagLength: 16 });
  decipher.setAAD(fieldAad(envelope.keyId, envelope.suite));
  decipher.setAuthTag(Buffer.from(envelope.authTag, "base64"));
  return Buffer.concat([decipher.update(Buffer.from(envelope.ciphertext, "base64")), decipher.final()]).toString("utf8");
}

class KeyNeededError extends Error {}

function fieldText(value: unknown, key: AtRestKey | null, required: boolean): string | undefined {
  if (typeof value === "string") return value;
  if (isEncryptedWrapper(value)) {
    if (!key) throw new KeyNeededError("key needed");
    return openEncryptedField(value, key);
  }
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (required) return undefined;
  return undefined;
}

function optionalFieldText(value: unknown, key: AtRestKey | null): string | undefined {
  try {
    const out = fieldText(value, key, false);
    return out === undefined || out === "" ? undefined : out;
  } catch {
    return undefined;
  }
}

type ParseOutcome =
  | { ok: true; credential: LocalCredential }
  | { ok: false; kind: "skip" | "needs_key" | "key_error" | "invalid"; reason: string };

function parseAuthText(text: string, filePath: string, key: AtRestKey | null): ParseOutcome {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, kind: "invalid", reason: "不是合法的 JSON" };
  }
  if (!isRecord(parsed)) return { ok: false, kind: "invalid", reason: "登录文件不是对象" };
  const auth = isRecord(parsed.auth) ? parsed.auth : parsed;
  const identity = isRecord(parsed.account) ? parsed.account : parsed;
  let accessToken: string | undefined;
  let refreshToken: string | undefined;
  try {
    accessToken = fieldText(auth.accessToken, key, true);
    refreshToken = fieldText(auth.refreshToken, key, false);
  } catch (error) {
    if (error instanceof KeyNeededError) return { ok: false, kind: "needs_key", reason: "需要本机 WorkBuddy 存储密钥" };
    return { ok: false, kind: "key_error", reason: "加密字段解密失败" };
  }
  if (!accessToken) return { ok: false, kind: "skip", reason: "没有可用的 accessToken" };

  const domain = optionalFieldText(auth.domain, key) ?? "";
  const uid = optionalFieldText(identity.uid, key) ?? "";
  const uin = optionalFieldText(identity.uin, key) ?? "";
  const enterpriseId = optionalFieldText(identity.enterpriseId, key) ?? "";
  const nickname =
    optionalFieldText(identity.nickname, key) ??
    optionalFieldText(identity.displayName, key) ??
    optionalFieldText(identity.enterpriseUserName, key) ??
    "";
  const edition = editionOfDomain(domain);
  const stable = uin || uid || nickname || domain || basename(filePath);
  const sourceId = createHash("sha256").update(`workbuddy\0${edition}\0${stable}`).digest("hex").slice(0, 24);
  const expiresAtMs = numericFieldMs(auth.expiresAt) ?? 0;
  const lastRefreshAtMs = numericFieldMs(auth.lastRefreshTime);
  const live = LIVE_AUTH_FILENAMES.includes(basename(filePath));

  return {
    ok: true,
    credential: {
      sourceId,
      edition,
      accessToken,
      refreshToken: refreshToken ?? "",
      domain,
      uid,
      uin,
      enterpriseId,
      nickname,
      expiresAtMs,
      lastRefreshAtMs,
      live,
      filePath,
    },
  };
}

function isFresher(candidate: LocalCredential, incumbent: LocalCredential): boolean {
  if (candidate.live !== incumbent.live) return candidate.live;
  if (candidate.lastRefreshAtMs !== null && incumbent.lastRefreshAtMs !== null) {
    if (candidate.lastRefreshAtMs !== incumbent.lastRefreshAtMs) return candidate.lastRefreshAtMs > incumbent.lastRefreshAtMs;
  } else if (candidate.lastRefreshAtMs !== null) {
    return true;
  } else if (incumbent.lastRefreshAtMs !== null) {
    return false;
  }
  return candidate.expiresAtMs > incumbent.expiresAtMs;
}

interface FileEntry {
  filePath: string;
  name: string;
  text: string;
  needsKey: boolean;
}

function readAuthFiles(): { entries: FileEntry[]; errors: string[]; foundFiles: number } {
  const entries: FileEntry[] = [];
  const errors: string[] = [];
  const files = listAuthFiles();
  const seenPaths = new Set<string>();
  for (const filePath of files) {
    const normalized = filePath.toLowerCase();
    if (seenPaths.has(normalized)) continue;
    seenPaths.add(normalized);
    const name = basename(filePath);
    try {
      if (!existsSync(filePath)) continue;
      const text = readFileSync(filePath, "utf8");
      entries.push({ filePath, name, text, needsKey: hasEncryptedFields(text) });
    } catch {
      errors.push(`${name}：无法读取`);
    }
  }
  return { entries, errors, foundFiles: entries.length + errors.length };
}

function collectOutcomes(
  entries: FileEntry[],
  key: AtRestKey | null,
): { credentials: LocalCredential[]; errors: string[]; keyErrors: number; needsKey: number } {
  const byId = new Map<string, LocalCredential>();
  const errors: string[] = [];
  let keyErrors = 0;
  let needsKey = 0;
  for (const entry of entries) {
    const outcome = parseAuthText(entry.text, entry.filePath, key);
    if (outcome.ok) {
      const existing = byId.get(outcome.credential.sourceId);
      if (!existing || isFresher(outcome.credential, existing)) {
        byId.set(outcome.credential.sourceId, outcome.credential);
      }
      continue;
    }
    if (outcome.kind === "needs_key") {
      needsKey += 1;
      errors.push(`${entry.name}：登录文件已加密，需要本机 WorkBuddy 客户端密钥`);
    } else if (outcome.kind === "key_error") {
      keyErrors += 1;
      errors.push(`${entry.name}：登录文件加密字段解密失败（可能需要重新登录 WorkBuddy）`);
    } else if (outcome.kind === "invalid") {
      errors.push(`${entry.name}：${outcome.reason}`);
    }
    // kind "skip"（例如没有 accessToken 的旧文件）不当作错误
  }
  const credentials = [...byId.values()].sort((a, b) => {
    if (a.edition !== b.edition) return a.edition === "cn" ? -1 : 1;
    return a.sourceId.localeCompare(b.sourceId);
  });
  return { credentials, errors, keyErrors, needsKey };
}

export async function scanLocalWorkBuddyCredentials(): Promise<LocalScanResult> {
  const scannedAt = new Date().toISOString();
  const supported = ["win32", "darwin", "linux"].includes(process.platform);
  const { entries, errors, foundFiles } = readAuthFiles();
  if (entries.length === 0) {
    return { supported, scannedAt, foundFiles, credentials: [], errors };
  }

  let key: AtRestKey | null = null;
  let keyError: string | null = null;
  if (entries.some((entry) => entry.needsKey)) {
    try {
      key = await getAtRestKey();
    } catch (error) {
      keyError = error instanceof Error ? error.message : "无法取得本机 WorkBuddy 存储密钥";
    }
  }

  let result = collectOutcomes(entries, key);

  // 缓存密钥可能过期（客户端重启后密钥会变）：遇到解密失败时强制重取一次再试。
  if (result.keyErrors > 0) {
    invalidateCachedKey();
    try {
      const freshKey = await getAtRestKey(true);
      key = freshKey;
      keyError = null;
      result = collectOutcomes(entries, freshKey);
    } catch (error) {
      keyError = error instanceof Error ? error.message : "无法取得本机 WorkBuddy 存储密钥";
    }
  }

  const allErrors = [...errors, ...result.errors];
  if (keyError && result.needsKey > 0) {
    allErrors.unshift(keyError);
  }
  const uniqueErrors = [...new Set(allErrors)].slice(0, 8);
  return {
    supported,
    scannedAt,
    foundFiles,
    credentials: result.credentials,
    errors: uniqueErrors,
  };
}
