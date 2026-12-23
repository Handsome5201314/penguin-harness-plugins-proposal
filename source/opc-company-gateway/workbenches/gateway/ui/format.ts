/** Labels, tones and the small formats the console uses everywhere. */

export type Tone = "success" | "attention" | "danger" | "done" | "neutral" | "info";

export interface StatusStyle {
  label: string;
  tone: Tone;
}

export const ASSIGNMENT_STATUS: Record<string, StatusStyle> = {
  waiting: { label: "等待协作", tone: "attention" },
  blocked: { label: "等待前置", tone: "attention" },
  pending: { label: "待领取", tone: "attention" },
  starting: { label: "启动中", tone: "attention" },
  claimed: { label: "已领取", tone: "success" },
  in_progress: { label: "执行中", tone: "success" },
  awaiting_approval: { label: "待人工审批", tone: "attention" },
  submitted: { label: "待验收", tone: "attention" },
  accepted: { label: "已验收", tone: "done" },
  rework: { label: "待返工", tone: "danger" },
  failed: { label: "已失败", tone: "danger" },
  cancelled: { label: "已取消", tone: "neutral" },
  expired: { label: "已超时", tone: "danger" },
};

/** How an executor is asked to start a new session; mirrors `RUN_MODE_LABELS` on the node side. */
export const RUN_MODE_LABELS: Record<string, string> = {
  event: "事件触发",
  manual: "人工按需启动",
  "session-resume": "会话恢复",
  schedule: "定时拉取",
};

export const RUN_MODE_HINTS: Record<string, string> = {
  event: "有任务就推送事件，执行器立刻起会话；空闲时只有一条长轮询连接。",
  manual: "任务不会自动开始，由人在任务中心点「立即启动」后才推送一次启动事件。",
  "session-resume": "同事件触发，返工时让执行器续用上一次的外部会话。",
  schedule: "不推送事件，执行器按自己的间隔轮询。",
};

/** The lifecycle of one external run, as the executor's own session lives it. */
export const RUN_STATUS: Record<string, StatusStyle> = {
  starting: { label: "启动中", tone: "attention" },
  running: { label: "执行中", tone: "success" },
  awaiting_approval: { label: "待审批", tone: "attention" },
  completed: { label: "已完成", tone: "done" },
  failed: { label: "失败", tone: "danger" },
};

export const EXECUTOR_STATUS: Record<string, StatusStyle> = {
  pending: { label: "待接入", tone: "attention" },
  active: { label: "已授权", tone: "success" },
  disabled: { label: "已停用", tone: "neutral" },
  revoked: { label: "已撤销", tone: "danger" },
};

export const TICKET_STATUS: Record<string, StatusStyle> = {
  proposed: { label: "待办", tone: "attention" },
  in_progress: { label: "进行中", tone: "success" },
  review: { label: "待评审", tone: "attention" },
  done: { label: "已完成", tone: "done" },
  rejected: { label: "已否决", tone: "danger" },
};

export const KIND_LABELS: Record<string, string> = {
  workbuddy: "WorkBuddy",
  codex: "Codex",
  "claude-code": "Claude Code",
  "deepseek-harness": "DeepSeek Harness",
  hermes: "Hermes",
  custom: "其他本机程序",
};

export const AUDIT_KINDS: Record<string, string> = {
  auth: "身份",
  executor: "执行器",
  assignment: "任务",
  ticket: "工单",
  settings: "设置",
  ceo: "CEO",
  routing: "调度",
  business: "经营",
  daemon: "守护",
  api: "接口",
};

export function statusOf(map: Record<string, StatusStyle>, key: string): StatusStyle {
  return map[key] ?? { label: key, tone: "neutral" };
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export function relTime(iso: string | null): string {
  if (!iso) return "—";
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) return "—";
  const delta = Date.now() - at;
  if (delta < 0) return "刚刚";
  if (delta < MINUTE) return "刚刚";
  if (delta < HOUR) return `${Math.floor(delta / MINUTE)} 分钟前`;
  if (delta < DAY) return `${Math.floor(delta / HOUR)} 小时前`;
  if (delta < 30 * DAY) return `${Math.floor(delta / DAY)} 天前`;
  return new Date(at).toLocaleDateString("zh-CN");
}

export function clockOf(iso: string | null): string {
  if (!iso) return "—";
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) return "—";
  return new Date(at).toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function money(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return "$0";
  return `$${value.toFixed(value < 1 ? 4 : 2)}`;
}

export function minutesText(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return "—";
  if (value < 1) return "<1 分钟";
  if (value < 90) return `${Math.round(value)} 分钟`;
  return `${(value / 60).toFixed(1)} 小时`;
}

export function percentText(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return "—";
  return `${Math.round(value * 100)}%`;
}

export function shortId(id: string | null): string {
  if (!id) return "—";
  return id.length <= 14 ? id : `${id.slice(0, 6)}…${id.slice(-4)}`;
}

/** "3 个执行器在线，2 个任务等你验收" — the one line the console opens with. */
export function headline(counts: {
  online: number;
  executors: number;
  submitted: number;
  running: number;
  pendingTasks: number;
}): string {
  if (counts.executors === 0) return "还没有执行器接入。";
  const parts: string[] = [`${counts.online}/${counts.executors} 个执行器在线`];
  if (counts.submitted > 0) parts.push(`${counts.submitted} 个成果等你验收`);
  else if (counts.running > 0) parts.push(`${counts.running} 个任务正在执行`);
  else if (counts.pendingTasks > 0) parts.push(`${counts.pendingTasks} 个任务待领取`);
  else parts.push("暂时没有待办");
  return parts.join("，") + "。";
}
