/** Codex 页面的数字格式，以及「现在到底连没连上」的判断。 */
import type { Tone } from "../components.js";
import type { LogView, Snapshot } from "./types.js";

export function fmtContext(value: number | null): string {
  if (!value || value <= 0) return "—";
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
  return `${Math.round(value / 1000)}K`;
}

export function fmtDuration(seconds: number | null | undefined): string {
  if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds < 0) return "—";
  const totalMinutes = Math.round(seconds / 60);
  const days = Math.floor(totalMinutes / 1440);
  const hours = Math.floor((totalMinutes % 1440) / 60);
  const minutes = totalMinutes % 60;
  if (days > 0) return `${days} 天 ${hours} 小时`;
  if (hours > 0) return `${hours} 小时 ${minutes} 分`;
  return `${minutes} 分钟`;
}

export function fmtWindow(windowSeconds: number | null): string {
  if (!windowSeconds || windowSeconds <= 0) return "窗口";
  if (windowSeconds >= 604800) return `${Math.round(windowSeconds / 86400)} 天窗口`;
  if (windowSeconds >= 3600) return `${Math.round(windowSeconds / 3600)} 小时窗口`;
  return `${Math.round(windowSeconds / 60)} 分钟窗口`;
}

export function fmtPlan(plan: string | null): string {
  if (!plan) return "未知套餐";
  const map: Record<string, string> = { plus: "ChatGPT Plus", pro: "ChatGPT Pro", team: "ChatGPT Team", enterprise: "ChatGPT Enterprise", free: "ChatGPT Free", edu: "ChatGPT Edu" };
  return map[plan.toLowerCase()] ?? `ChatGPT ${plan}`;
}

export function fmtKind(kind: LogView["kind"]): string {
  switch (kind) {
    case "auth": return "登录";
    case "catalog": return "目录";
    case "quota": return "用量";
    case "proxy": return "转发";
    default: return "记录";
  }
}

/** 连接状态：总览、侧栏和「连接与边界」页用同一个判断。 */
export function connectionState(snapshot: Snapshot): { tone: Tone; label: string; detail: string } {
  const { auth, bridge } = snapshot;
  if (!auth.connected) {
    return { tone: "danger", label: "未登录", detail: auth.error ?? "没有找到 Codex 登录，请先在公司电脑的 Codex 客户端登录 ChatGPT 账号。" };
  }
  if (auth.expired) {
    return { tone: "danger", label: "已过期", detail: auth.error ?? "Codex 登录已过期，请在 Codex 客户端重新登录，再点「重新读取登录」。" };
  }
  if (!bridge.running) {
    return { tone: "warn", label: "转发未运行", detail: bridge.lastError ?? "本机转发没有启动，请重启公司服务。" };
  }
  return { tone: "ok", label: "已连接", detail: `${fmtPlan(auth.plan)} 可以使用，请求经公司电脑本机转发。` };
}
