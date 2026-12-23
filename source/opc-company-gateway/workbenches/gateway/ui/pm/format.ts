/** Wording, numbers and dates — one place, so a project reads the same on every screen. */
import type { ApprovalStatus, BlockerStatus, Health, Priority, ProjectStatus } from "./types.js";

export const TONE = {
  neutral: "neutral",
  attention: "attention",
  success: "success",
  danger: "danger",
  done: "done",
} as const;
export type Tone = keyof typeof TONE;

export const PROJECT_TONE: Record<ProjectStatus, Tone> = {
  planning: "neutral",
  ready: "attention",
  active: "success",
  paused: "attention",
  done: "done",
  archived: "neutral",
};

export const HEALTH_TONE: Record<Health, Tone> = {
  on_track: "success",
  at_risk: "attention",
  off_track: "danger",
  unknown: "neutral",
};

export const HEALTH_LABEL: Record<Health, string> = {
  on_track: "正常",
  at_risk: "有风险",
  off_track: "严重偏离",
  unknown: "未评估",
};

export const APPROVAL_TONE: Record<ApprovalStatus, Tone> = {
  pending: "attention",
  approved: "done",
  rejected: "danger",
  withdrawn: "neutral",
};

export const COLUMN_LABEL: Record<string, string> = {
  backlog: "待规划",
  ready: "待执行",
  in_progress: "进行中",
  blocked: "阻塞",
  in_review: "待验收",
  done: "已完成",
  cancelled: "已取消",
};

export const COLUMN_HINT: Record<string, string> = {
  backlog: "还没排进计划，或前置任务没完成",
  ready: "可以开始，等待领取",
  in_progress: "正在做",
  blocked: "被卡住，需要人拍板",
  in_review: "等验收，验收后才是完成",
  done: "已验收",
  cancelled: "不再做",
};

export const TICKET_STATUS_LABEL: Record<string, string> = {
  proposed: "待规划",
  in_progress: "进行中",
  review: "待验收",
  done: "已完成",
  rejected: "已取消",
};

/** The native column a board drop writes back: the task state is the ticket's, not a copy. */
export const COLUMN_TO_TICKET: Record<string, string | null> = {
  backlog: "proposed",
  ready: "proposed",
  in_progress: "in_progress",
  blocked: null,
  in_review: "review",
  done: "done",
  cancelled: "rejected",
};

/**
 * 待规划 and 待执行 are one ticket status; which of the two a ticket shows in follows from its
 * predecessors, so a move to either lands where they say.
 */
export function columnAfterMove(column: string, unmet: number): string {
  if (COLUMN_TO_TICKET[column] !== "proposed") return column;
  return unmet > 0 ? "backlog" : "ready";
}

/** Why a move that would not change the ticket's own status is refused. */
export function sameStatusReason(blocked: string): string {
  return blocked
    ? "任务还在阻塞中，状态没有变化。先解除阻塞。"
    : "「待规划」和「待执行」由前置任务是否完成自动决定，不能手动切换。要改变它，请调整前置任务。";
}

export const PRIORITY_LABEL: Record<string, string> = { P0: "P0 紧急", P1: "P1", P2: "P2" };

export const PRIORITY_TONE: Record<string, Tone> = { P0: "danger", P1: "attention", P2: "neutral" };

export const ASSIGNMENT_LABEL: Record<string, string> = {
  pending: "待领取",
  starting: "启动中",
  claimed: "已领取",
  in_progress: "执行中",
  awaiting_approval: "待人工审批",
  submitted: "待验收",
  accepted: "已验收",
  rework: "待返工",
  failed: "已失败",
  cancelled: "已取消",
  expired: "已超时",
};

export const ASSIGNMENT_TONE: Record<string, Tone> = {
  pending: "neutral",
  starting: "attention",
  claimed: "success",
  in_progress: "success",
  awaiting_approval: "attention",
  submitted: "attention",
  accepted: "done",
  rework: "attention",
  failed: "danger",
  cancelled: "neutral",
  expired: "danger",
};

export function priorityOf(value: string): Priority {
  return value === "P0" || value === "P1" ? value : "P2";
}

export function money(amount: number, currency = "USD"): string {
  const symbol = currency === "USD" ? "$" : currency === "CNY" ? "¥" : "";
  const value = Math.abs(amount) >= 1000 ? amount.toLocaleString("en-US", { maximumFractionDigits: 0 }) : amount.toFixed(amount % 1 === 0 ? 0 : 2);
  return `${symbol}${value}`;
}

export function percent(value: number): string {
  return `${Math.round(value * 100)}%`;
}

/** Today on this machine's own calendar, not the UTC date. */
export function today(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

/** `HH:MM` in local time. */
export function clockTime(value: string): string {
  const at = new Date(value);
  if (Number.isNaN(at.getTime())) return value.slice(11, 16);
  return `${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`;
}

export function dayDiff(from: string, to: string): number {
  const a = Date.parse(`${from}T00:00:00Z`);
  const b = Date.parse(`${to}T00:00:00Z`);
  if (Number.isNaN(a) || Number.isNaN(b)) return 0;
  return Math.round((b - a) / 86_400_000);
}

export function shortDate(value: string): string {
  if (!value) return "—";
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
  return match ? `${match[2]}/${match[3]}` : value;
}

export function fullDate(value: string): string {
  if (!value) return "—";
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
  return match ? `${match[1]}-${match[2]}-${match[3]}` : value;
}

export function relative(value: string): string {
  if (!value) return "—";
  const then = Date.parse(value);
  if (Number.isNaN(then)) return value;
  const minutes = Math.round((Date.now() - then) / 60_000);
  if (minutes < 1) return "刚刚";
  if (minutes < 60) return `${minutes} 分钟前`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} 小时前`;
  const days = Math.round(hours / 24);
  if (days < 30) return `${days} 天前`;
  return fullDate(value.slice(0, 10));
}

export function duration(hours: number): string {
  if (!hours) return "—";
  if (hours < 24) return `${hours} 小时`;
  return `${Math.round((hours / 24) * 10) / 10} 天`;
}

export function dueLabel(date: string): { text: string; tone: Tone } {
  if (!date) return { text: "未设截止", tone: "neutral" };
  const diff = dayDiff(today(), date.slice(0, 10));
  if (diff < 0) return { text: `逾期 ${-diff} 天`, tone: "danger" };
  if (diff === 0) return { text: "今天到期", tone: "attention" };
  if (diff <= 3) return { text: `${diff} 天后到期`, tone: "attention" };
  return { text: `${shortDate(date)} 到期`, tone: "neutral" };
}

export function blockerHours(openedAt: string): number {
  const start = Date.parse(openedAt);
  if (Number.isNaN(start)) return 0;
  return Math.round((Date.now() - start) / 3_600_000);
}

export function principalLabel(principal: string, names: Map<string, string>): string {
  if (!principal) return "未指派";
  const known = names.get(principal);
  if (known) return known;
  if (principal.startsWith("agent:")) return principal.slice(6);
  if (principal.startsWith("user:")) return principal.slice(5);
  return principal;
}

export function initials(text: string): string {
  const trimmed = text.trim();
  if (!trimmed) return "?";
  if (/^[\x00-\x7F]+$/.test(trimmed)) {
    return trimmed
      .split(/\s+/)
      .slice(0, 2)
      .map((part) => part[0]?.toUpperCase() ?? "")
      .join("");
  }
  return trimmed.slice(0, 2);
}

/** The stacked micro-bar a project is drawn as: one segment per task state, in board order. */
export function railSegments(counts: { total: number; done: number; blocked: number; review: number; open: number }): Array<{ key: string; share: number }> {
  const total = counts.total || 1;
  const rest = Math.max(0, counts.open - counts.blocked - counts.review);
  return [
    { key: "done", share: counts.done / total },
    { key: "review", share: counts.review / total },
    { key: "blocked", share: counts.blocked / total },
    { key: "open", share: rest / total },
  ].filter((item) => item.share > 0);
}
