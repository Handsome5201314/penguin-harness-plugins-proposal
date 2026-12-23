/**
 * 工作台与页面之间的契约。
 *
 * 这里出现的每个数值都来自服务端真实观察：账号池里保存的账号、最近一次拉取到的
 * 上游目录、真实发起的签到结果。没有示例模型、没有编造的积分余额，也没有假在线状态。
 * `ui/types.ts` 是这份文件的精简副本（页面只从 `ui/` 里导入）。
 */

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

export const LIMITATIONS: readonly Limitation[] = [
  {
    id: "dsh-runtime",
    title: "不并入 DeepSeek Harness 运行时",
    detail:
      "原插件以 DeepSeek Harness 运行时为目标（dsh.bundle / main / bin）。本机没有 DSH 隔离执行器，所以这个原生版本不会把模型注入 DSH 的模型目录，也不能替 DSH 向 WorkBuddy 发起模型请求；它是公司插件库里的原生服务端模块与工作台。",
  },
  {
    id: "chat-proxy",
    title: "本地聊天代理仅限本机回环，且是简化版",
    detail:
      "服务端在 127.0.0.1 回环地址上起一个 OpenAI Chat Completions 兼容代理（端口从 7385 起，可用 wb-hub-local 占位密钥调用），把目录里的 WorkBuddy 模型转发到 WorkBuddy 上游，并把旧模型 workbuddy-cli 转交给本机 WorkBuddy Bridge（默认 127.0.0.1:7370）。它只在运行本服务的这台机器上可用，不对外暴露；对工具 schema、图片输入、渠道风控只做了保守规范化，不注入 DeepSeek Harness 运行时，也不刷新登录令牌。",
  },
  {
    id: "host-input-capsule",
    title: "聊天输入框与 DSH 卡片里的积分胶囊无法注入",
    detail:
      "普通工作台插件没有向宿主聊天输入框或聊天卡片注入组件的扩展点。本应用在模型卡片与「输入框只读胶囊预览」中显示同样的只读积分读数；它是只读展示，不会改变宿主输入框的行为。",
  },
  {
    id: "chat-account-routing",
    title: "自动换号作用于本应用的目录、签到与本地聊天代理",
    detail:
      "刷新目录、手动签到和本地聊天代理遇到登录失效、限流或上游错误时，会按优先级自动换到同版本的下一个可用账号并记录日志；关闭自动换号后只使用当前账号。宿主通过其它渠道发出的请求不受影响。",
  },
  {
    id: "local-login-readonly",
    title: "本机登录读取是只读快照，不代管登录刷新",
    detail:
      "服务端只读扫描本机 WorkBuddy 的 .info 登录文件（Windows 加密字段用客户端自带的存储绑定解密），不会写回或修改 WorkBuddy 登录态，也不会调用刷新令牌接口。本机 WorkBuddy 登录过期或切换账号时，在 WorkBuddy 客户端重新登录后到「账号池」重新扫描即可；访问令牌只写不读，接口不会把它返回给页面或写进日志。",
  },
  {
    id: "auto-checkin",
    title: "没有定时签到",
    detail:
      "原插件的每日签到也是手动操作。这里同样只提供按钮（单账号或当前账号自动换号），不会创建定时器或后台自动签到。",
  },
  {
    id: "other-features",
    title: "原插件其它高级能力未移植",
    detail:
      "积分余额与福利/补偿领取、活动签到以外的运营任务、生图/生视频/联网搜索、模型繁忙度与促销徽标、OAuth 登录与令牌自动刷新、诊断/导入导出等原插件功能未在本原生工作台中实现。",
  },
];

export const CAPABILITIES_BASE: readonly CapabilityView[] = [
  {
    id: "account-pool",
    label: "账号池（国内版 / 国际版）",
    state: "ready",
    detail:
      "账号保存在本机服务端状态；会自动读取本机 WorkBuddy 登录并导入，也支持手动添加。访问令牌只写不读。支持优先级、启用/停用、设为当前账号。",
  },
  {
    id: "local-login-import",
    label: "本机 WorkBuddy 登录自动导入",
    state: "ready",
    detail:
      "只读扫描 ~/.workbuddy/auth 与 CodeBuddyExtension/Data/Public/auth 下的 .info 登录文件（Windows 加密字段用本机 WorkBuddy 客户端存储绑定解密），按账号去重导入国内版/国际版；不修改 WorkBuddy 登录态。",
  },
  {
    id: "image-toggle",
    label: "逐模型图片输入开关",
    state: "ready",
    detail: "按「版本 + 模型」保存本地开关；上游声明不支持图片时仍可在本地关闭图片输入。",
  },
  {
    id: "auto-switch",
    label: "失败自动换号",
    state: "ready",
    detail: "刷新目录、签到与本地聊天代理遇到登录失效、限流或上游错误时，按优先级尝试同版本下一个可用账号。",
  },
  {
    id: "readonly-capsule",
    label: "只读积分胶囊读数",
    state: "ready",
    detail: "模型卡片与输入框预览胶囊只展示最近一次真实上游目录里的积分倍率；缺失时显示「—」。",
  },
  {
    id: "dsh-runtime",
    label: "DSH 运行时接入",
    state: "not_applicable",
    detail: "本机没有 DSH 隔离执行器；未尝试并入 DSH 模型目录。",
  },
  {
    id: "host-input-capsule",
    label: "宿主输入框 / 卡片注入",
    state: "not_applicable",
    detail: "宿主聊天输入框与卡片没有可注入扩展点；只在本工作台内展示只读胶囊。",
  },
];
