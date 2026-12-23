import type { AssignmentRow, ExecutorView, NativeTicket, Settings } from "./types.js";
import type { StatusStyle } from "./format.js";

export interface Employee {
  agentId: string;
  name: string;
  title: string;
  reportsTo: string | null;
  state: string;
  invalid?: string;
  model?: { provider: string; modelId: string };
}

export function orgPath(settings: Settings): string {
  return "/org/" + encodeURIComponent(settings.projectId) + "/" + encodeURIComponent(settings.orgId);
}

// The native chart is the sole employee roster. Never synthesize employees from tools,
// a model provider, a desk's display name or an old ticket owner.
export async function readEmployees(settings: Settings, signal: AbortSignal): Promise<Employee[]> {
  const url = "/api/projects/" + encodeURIComponent(settings.projectId) +
    "/organizations/" + encodeURIComponent(settings.orgId) + "/chart";
  const response = await fetch(url, { signal, cache: "no-store", mode: "same-origin", redirect: "error" });
  if (!response.ok) throw new Error("读取组织图失败（HTTP " + response.status + "）");
  const chart = (await response.json()) as { employees?: Employee[] };
  if (!Array.isArray(chart.employees) || chart.employees.some(e => !e?.agentId || typeof e.name !== "string")) {
    throw new Error("组织图格式无法识别，请检查宿主版本。");
  }
  return chart.employees;
}

export function isDoubao(e: Pick<ExecutorView, "kind" | "name">): boolean {
  return e.kind === "doubao" || (e.kind === "custom" && /^(豆包|doubao)$/i.test(e.name.trim()));
}

export function reconcile(row: AssignmentRow, ticket?: NativeTicket): StatusStyle {
  const warn = (label: string): StatusStyle => ({ tone:"attention", label });
  const bad = (label: string): StatusStyle => ({ tone:"danger", label });
  if (!ticket || ticket.ticketId !== row.ticketId) return warn("工单待核对");
  if (row.ticketStatus !== ticket.status) return warn("工单状态待刷新");
  if (row.status === "accepted") {
    if (ticket.status !== "done") return bad("已验收，原单未完成");
    const summary = row.result?.summary.trim().replace(/\r\n/g,"\n");
    const written = ticket.result.trim().replace(/\r\n/g,"\n");
    if (!row.claimedAt || !row.submittedAt || !summary ||
      !(written === summary || written.startsWith(summary + "\n\n验收备注："))) return warn("交付与回写待核对");
    return { tone:"success", label:"已闭环" };
  }
  if (row.status === "cancelled") return {tone:"neutral",label:"已取消"};
  if (["done","rejected"].includes(ticket.status)) return bad("原单已结束，派单未收尾");
  if (row.status === "failed") return bad(row.failure?.reason.includes("超过最长执行时间") ? "执行超时" : "执行失败");
  if (row.status === "expired") return bad("核对租约或审批");
  if (row.status === "waiting") return warn(row.collaboration?.childId ? "等待子单验收" : "等待协作派单");
  if (row.status === "blocked") return warn("等待前置工单完成");
  if (row.status === "awaiting_approval") return warn("待人工批准");
  if (row.status === "submitted") return warn("待验收并回写");
  if (row.status === "rework") return warn("待返工");
  return {tone:"neutral", label:"尚未交付"};
}

export function organizationData(staff: Employee[] | null, tickets: NativeTicket[],
  executors: ExecutorView[], assignments: AssignmentRow[]) {
  const roles = new Map(staff?.map(p => ["agent:" + p.agentId,p]));
  const tools = new Map(executors.map(e => [e.id,e]));
  const index = new Map<string, NativeTicket | undefined>();
  for (const ticket of tickets) index.set(ticket.ticketId, index.has(ticket.ticketId) ? undefined : ticket);
  const rows = assignments.map(job => {
    const ticket = index.get(job.ticketId);
    return {job,ticket,executor:tools.get(job.executorId),owner:roles.get(ticket?.owner ?? ""),
      verdict:reconcile(job,ticket)};
  });
  const missing = staff ? tickets.filter(t => t.owner.startsWith("agent:") &&
    !roles.has(t.owner) && !["done","rejected"].includes(t.status)) : [];
  return {rows,missing};
}
