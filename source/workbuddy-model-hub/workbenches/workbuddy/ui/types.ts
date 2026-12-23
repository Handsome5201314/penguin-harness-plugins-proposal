/** 页面侧的类型副本（与服务端 `workbenches/workbuddy/types.ts` 保持一致的精简版）。 */

export type Edition = "cn" | "intl";
export const EDITIONS: readonly Edition[] = ["cn", "intl"];
export const EDITION_LABEL: Record<Edition, string> = { cn: "国内版", intl: "国际版" };

export type AccountStatus = "active" | "idle" | "cooldown" | "needs_login" | "disabled";
export type CheckInTodayState = "none" | "ok" | "failed";

export interface CheckInView {
  lastDate: string | null;
  lastAt: string | null;
  lastOk: boolean | null;
  lastMessage: string | null;
  lastReward: number | null;
  todayState: CheckInTodayState;
}

export interface AccountView {
  id: string;
  label: string;
  edition: Edition;
  priority: number;
  enabled: boolean;
  hasToken: boolean;
  status: AccountStatus;
  isActive: boolean;
  cooldownUntil: string | null;
  lastCheckedAt: string | null;
  lastError: string | null;
  addedAt: string;
  checkIn: CheckInView;
  source: "manual" | "local";
  sourceId: string | null;
  nickname: string | null;
  uin: string | null;
  uid: string | null;
  domain: string | null;
  tokenExpiresAt: string | null;
  lastRefreshAt: string | null;
}

export interface ModelView {
  key: string;
  edition: Edition;
  id: string;
  name: string;
  creditMultiplier: number | null;
  imageSupported: boolean | null;
  imageEnabled: boolean;
  imageOverride: boolean | null;
  accountId: string | null;
  accountLabel: string | null;
  updatedAt: string;
}

export interface EndpointView {
  catalogUrl: string;
  checkInUrl: string;
}

export interface CatalogView {
  state: "not_configured" | "never_fetched" | "ok" | "failed";
  lastFetchedAt: string | null;
  lastError: string | null;
  lastAccountId: string | null;
  lastAccountLabel: string | null;
  lastHttpStatus: number | null;
  modelCount: number;
}

export interface LogView {
  id: string;
  at: string;
  kind: "refresh" | "checkin" | "switch" | "account" | "settings" | "image";
  level: "info" | "success" | "warn" | "error";
  message: string;
  edition: Edition | null;
  accountLabel: string | null;
}

export interface SwitchView {
  id: string;
  at: string;
  edition: Edition;
  fromLabel: string | null;
  toLabel: string | null;
  reason: string;
}

export interface CapabilityView {
  id: string;
  label: string;
  state: "ready" | "not_configured" | "not_applicable";
  detail: string;
}

export interface Limitation {
  id: string;
  title: string;
  detail: string;
}

export interface ChatProxyView {
  running: boolean;
  port: number | null;
  baseUrl: string | null;
  provider: string;
  apiKey: string;
  requests: number;
  failovers: number;
  lastAt: string | null;
  lastModel: string | null;
  lastAccountLabel: string | null;
  lastError: string | null;
  legacyBridgeUrl: string;
}

export interface Snapshot {
  now: string;
  today: string;
  settings: {
    endpoints: Record<Edition, EndpointView>;
    timeoutMs: number;
    autoSwitch: boolean;
  };
  accounts: AccountView[];
  activeByEdition: Record<Edition, string | null>;
  models: ModelView[];
  catalog: Record<Edition, CatalogView>;
  logs: LogView[];
  switches: SwitchView[];
  chatProxy: ChatProxyView;
  capabilities: CapabilityView[];
  limitations: Limitation[];
  local: {
    scannedAt: string | null;
    detected: number;
    imported: number;
    errors: string[];
  };
  counts: {
    accounts: number;
    enabled: number;
    models: number;
    withMultiplier: number;
    checkedInToday: number;
  };
}
