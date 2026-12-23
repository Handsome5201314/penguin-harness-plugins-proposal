/** 合并后的唯一一套导航。WorkBuddy 的页面沿用旧键名，以前收藏的地址仍能打开。 */
import type { IconName } from "./components.js";

export type GroupKey = "home" | "codex" | "workbuddy";

export type TabKey =
  | "overview"
  | "codex-models"
  | "codex-quota"
  | "codex-limits"
  | "models"
  | "accounts"
  | "checkin"
  | "settings";

export interface TabDef {
  group: GroupKey;
  label: string;
  hint: string;
  icon: IconName;
}

export const TABS: Record<TabKey, TabDef> = {
  overview: { group: "home", label: "总览", hint: "登录、账号、转发和待办，一页看完", icon: "overview" },
  "codex-models": { group: "codex", label: "模型目录", hint: "订阅能用的模型与推理档位", icon: "models" },
  "codex-quota": { group: "codex", label: "配额读数", hint: "用了多少、什么时候重置（只读）", icon: "quota" },
  "codex-limits": { group: "codex", label: "连接与边界", hint: "连接状态、能做和不能做的事、操作记录", icon: "bolt" },
  models: { group: "workbuddy", label: "模型目录", hint: "积分倍率与图片输入开关", icon: "models" },
  accounts: { group: "workbuddy", label: "账号池", hint: "国内版 / 国际版账号与自动换号", icon: "accounts" },
  checkin: { group: "workbuddy", label: "每日签到", hint: "手动签到，不自动执行", icon: "checkin" },
  settings: { group: "workbuddy", label: "连接与限制", hint: "自动官方接口与适配边界", icon: "settings" },
};

export const GROUPS: Array<{ key: GroupKey; title: string | null; tabs: TabKey[] }> = [
  { key: "home", title: null, tabs: ["overview"] },
  { key: "codex", title: "Codex 订阅", tabs: ["codex-models", "codex-quota", "codex-limits"] },
  { key: "workbuddy", title: "WorkBuddy", tabs: ["models", "accounts", "checkin", "settings"] },
];

/** 从 `#/accounts`、`/accounts` 这样的地址里认出页面；认不出返回 null。 */
export function tabOf(address: string): TabKey | null {
  const raw = address.replace(/^#?\/?/, "").split("/")[0] ?? "";
  return Object.prototype.hasOwnProperty.call(TABS, raw) ? (raw as TabKey) : null;
}
