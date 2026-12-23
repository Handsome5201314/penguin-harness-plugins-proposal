/**
 * Everything the page talks to, and nothing it invents.
 *
 * Three neighbours, three doors, one rule each: this app's own handler for the plan, the
 * organization's API for a ticket's status/owner/blocks (a ticket is the task), the Agent
 * Gateway's API for executors and dispatch, the ops center's API for infrastructure it owns.
 * All of them are the signed-in user's own door: the same session the page was loaded with.
 */
import type { Settings } from "./types.js";

export class ApiError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly hint: string | null,
  ) {
    super(message);
  }
}

/** The frame's own mount, so a machine-prefixed server keeps working. */
export function basePrefix(): string {
  const path = window.location.pathname;
  const at = path.indexOf("/api/opc-gateway/");
  return at > 0 ? path.slice(0, at) : "";
}

/** Where the project plan's own service runs. The pages live in the company console; the data stays there. */
export function framePlacement(): { projectId: string; agentId: string } | null {
  return { projectId: "default_project", agentId: "default_agent" };
}

async function read(response: Response, fallback: string): Promise<unknown> {
  const text = await response.text();
  let body: unknown = null;
  try {
    body = text.length > 0 ? JSON.parse(text) : null;
  } catch {
    body = null;
  }
  if (!response.ok) {
    const record = (typeof body === "object" && body !== null ? body : {}) as Record<string, unknown>;
    const error = (typeof record.error === "object" && record.error !== null ? record.error : {}) as Record<string, unknown>;
    throw new ApiError(
      typeof error.message === "string" ? error.message : `${fallback}（HTTP ${response.status}）`,
      typeof error.code === "string" ? error.code : "error",
      typeof error.hint === "string" ? error.hint : null,
    );
  }
  return body;
}

/* --------------------------------------------------------------- this app */

const API = `${basePrefix()}/api/projects/default_project/agents/default_agent/workbenches/pmhub/api`;

export async function apiGet<T>(path: string): Promise<T> {
  const response = await fetch(`${API}${path}`, { headers: { accept: "application/json" } });
  return (await read(response, "读取失败")) as T;
}

export async function apiSend<T>(path: string, body: unknown, method: "POST" | "PATCH" | "PUT" | "DELETE" = "POST"): Promise<T> {
  const response = await fetch(`${API}${path}`, {
    method,
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify(body ?? {}),
  });
  return (await read(response, "操作失败")) as T;
}

/* --------------------------------------------------------------- who am I */

let cachedActor: string | null = null;

/** Throws when the user cannot be read, so the page can say so and offer a retry. */
export async function currentActor(): Promise<string> {
  if (cachedActor) return cachedActor;
  const response = await fetch(`${basePrefix()}/api/me`, { headers: { accept: "application/json" } });
  const body = (await read(response, "读取当前用户失败")) as { user?: { userId?: string } } | null;
  if (!body?.user?.userId) throw new ApiError("服务器没有返回当前用户。", "no_user", "请确认已经登录。");
  cachedActor = `user:${body.user.userId}`;
  return cachedActor;
}

/* --------------------------------------------------------------- native organization */

function orgBase(placement: { projectId: string; agentId: string }, settings: Settings): string {
  return `${basePrefix()}/api/projects/${encodeURIComponent(settings.projectId || placement.projectId)}/organizations/${encodeURIComponent(settings.orgId)}`;
}

export interface NativeTicketPayload {
  title?: string;
  goal?: string;
  acceptanceCriteria?: string;
  owner?: string;
  priority?: string;
  due?: string;
  parent?: string;
}

export async function createTicket(
  placement: { projectId: string; agentId: string },
  settings: Settings,
  payload: NativeTicketPayload,
): Promise<{ ticketId: string }> {
  const response = await fetch(`${orgBase(placement, settings)}/tickets`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
  const body = (await read(response, "新建工单失败")) as { ticketId?: string; ticket?: { ticketId?: string } };
  const ticketId = body.ticketId ?? body.ticket?.ticketId;
  if (!ticketId) throw new ApiError("组织没有返回新工单的编号。", "no_ticket_id", null);
  return { ticketId };
}

export async function moveTicket(
  placement: { projectId: string; agentId: string },
  settings: Settings,
  ticketId: string,
  status: string,
  reason: string,
): Promise<void> {
  const response = await fetch(`${orgBase(placement, settings)}/tickets/${encodeURIComponent(ticketId)}/move`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ status, reason }),
  });
  await read(response, "工单移动失败");
}

export async function blockTicket(
  placement: { projectId: string; agentId: string },
  settings: Settings,
  ticketId: string,
  reason: string,
  by: string,
): Promise<void> {
  const response = await fetch(`${orgBase(placement, settings)}/tickets/${encodeURIComponent(ticketId)}/block`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ reason, by }),
  });
  await read(response, "标记阻塞失败");
}

export async function unblockTicket(
  placement: { projectId: string; agentId: string },
  settings: Settings,
  ticketId: string,
): Promise<void> {
  const response = await fetch(`${orgBase(placement, settings)}/tickets/${encodeURIComponent(ticketId)}/unblock`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({}),
  });
  await read(response, "解除阻塞失败");
}

export async function updateTicket(
  placement: { projectId: string; agentId: string },
  settings: Settings,
  ticketId: string,
  payload: Record<string, unknown>,
): Promise<void> {
  const response = await fetch(`${orgBase(placement, settings)}/tickets/${encodeURIComponent(ticketId)}`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
  await read(response, "工单更新失败");
}

export async function progressTicket(
  placement: { projectId: string; agentId: string },
  settings: Settings,
  ticketId: string,
  text: string,
): Promise<void> {
  const response = await fetch(`${orgBase(placement, settings)}/tickets/${encodeURIComponent(ticketId)}/progress`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ text }),
  });
  await read(response, "写进展失败");
}

export interface FinanceResponse {
  period: string;
  currency: string;
  total: number;
  tickets: Array<{ ticketId: string; title: string; cost: number; rolledUp: number; status: string }>;
  employees: Array<{
    agentId: string;
    name: string;
    title: string;
    own: number;
    cumulative: number;
    budget?: number;
    ratio?: number;
  }>;
  daily: Array<{ date: string; cost: number }>;
  alerts: Array<{ agentId?: string; kind?: string; message?: string }>;
}

export async function readFinance(
  placement: { projectId: string; agentId: string },
  settings: Settings,
  period: string,
): Promise<FinanceResponse> {
  const url = `${orgBase(placement, settings)}/finance?period=${encodeURIComponent(period)}`;
  const response = await fetch(url, { headers: { accept: "application/json" } });
  return (await read(response, "读取财务数据失败")) as FinanceResponse;
}

/* --------------------------------------------------------------- Agent Gateway */

export interface GatewayExecutor {
  id: string;
  name: string;
  kind: string;
  device: string;
  capabilities: string[];
  status: string;
  online: boolean;
  lastHeartbeatAt: string | null;
  lastState: string | null;
  lastVersion: string | null;
  runtime: { mode: string; approvalRequired: boolean; pullSeconds: number; launchAckSeconds: number };
  current: { assignmentId: string; ticketId: string; title: string; status: string } | null;
  stats?: { total?: number; accepted?: number; submitted?: number; failed?: number };
}

export interface GatewayAssignment {
  id: string;
  ticketId: string;
  title: string;
  executorId: string;
  executorName: string;
  status: string;
  priority: string;
  attempt: number;
  createdAt: string;
  updatedAt: string;
  currentRunId: string | null;
  externalSessionId: string | null;
  approval: { requestedAt: string; reason: string; deadlineAt: string; grantedAt: string | null } | null;
  result: { summary: string; usage?: { minutes: number; costUsd: number; tokens: number }; usageReported: boolean; submittedAt: string } | null;
  progress: Array<{ at: string; text: string; percent?: number }>;
  failure: { at: string; reason: string } | null;
  note: string;
}

export interface GatewayStatus {
  ok: boolean;
  counts: Record<string, number>;
  today: { minutes: number; costUsd: number; tokens: number };
  settings: { approvalTimeoutMinutes: number; leaseMinutes: number; emergencyStop: boolean };
  app: { name: string; protocol: string; version: string };
  gateway?: { baseUrl?: string };
}

function gatewayBase(placement: { projectId: string; agentId: string }): string {
  if(placement.projectId!=="default_project")throw Error("本项目未接入公司网关");
  return `${basePrefix()}/api/opc-gateway/api`;
}

export function hasGateway(placement: { projectId: string; agentId: string } | null): placement is { projectId: string; agentId: string } {
  return placement !== null;
}

export async function gatewayStatus(placement: { projectId: string; agentId: string }): Promise<GatewayStatus> {
  const response = await fetch(`${gatewayBase(placement)}/status`, { headers: { accept: "application/json" } });
  return (await read(response, "读取公司总控台失败")) as GatewayStatus;
}

export async function gatewayExecutors(placement: { projectId: string; agentId: string }): Promise<GatewayExecutor[]> {
  const response = await fetch(`${gatewayBase(placement)}/executors`, { headers: { accept: "application/json" } });
  const body = (await read(response, "读取执行器失败")) as { executors?: GatewayExecutor[] };
  return body.executors ?? [];
}

export async function gatewayAssignments(placement: { projectId: string; agentId: string }): Promise<GatewayAssignment[]> {
  const response = await fetch(`${gatewayBase(placement)}/assignments`, { headers: { accept: "application/json" } });
  const body = (await read(response, "读取执行任务失败")) as { assignments?: GatewayAssignment[] };
  return body.assignments ?? [];
}

export async function gatewayDispatch(
  placement: { projectId: string; agentId: string },
  payload: { ticketId: string; executorId: string; note: string; actor: string },
): Promise<{ assignment: GatewayAssignment }> {
  const response = await fetch(`${gatewayBase(placement)}/assignments`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
  return (await read(response, "派发失败")) as { assignment: GatewayAssignment };
}

export async function gatewayAct(
  placement: { projectId: string; agentId: string },
  assignmentId: string,
  action: "accept" | "rework" | "cancel" | "approve" | "launch" | "recover",
  payload: Record<string, unknown>,
): Promise<unknown> {
  const response = await fetch(`${gatewayBase(placement)}/assignments/${encodeURIComponent(assignmentId)}/${action}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
  return read(response, "操作失败");
}

/* --------------------------------------------------------------- ops center */

export interface OpsServer {
  id: string;
  name: string;
  host: string;
  provider?: string;
  lastTest?: { at?: string; ok?: boolean };
}
export interface OpsProject {
  id: string;
  name: string;
  serverId?: string;
  repoUrl?: string;
  domains?: string[];
}
export interface OpsProxy {
  id: string;
  domain: string;
  serverId?: string;
  cert?: { expiresAt?: string };
}
export interface OpsMonitor {
  id: string;
  name: string;
  url?: string;
  serverId?: string;
  status?: string;
}

function opsBase(placement: { projectId: string; agentId: string }): string {
  return `${basePrefix()}/api/projects/${encodeURIComponent(placement.projectId)}/agents/${encodeURIComponent(placement.agentId)}/workbenches/ops/api`;
}

export interface OpsInventory {
  servers: OpsServer[];
  projects: OpsProject[];
  proxies: OpsProxy[];
  monitors: OpsMonitor[];
}

/** The ops center's own records, read for the association and linked back to it, never copied. */
export async function opsInventory(placement: { projectId: string; agentId: string }): Promise<OpsInventory> {
  const [servers, projects, proxies, monitors] = await Promise.all([
    fetch(`${opsBase(placement)}/servers`, { headers: { accept: "application/json" } }).then((r) => read(r, "读取服务器失败")),
    fetch(`${opsBase(placement)}/projects`, { headers: { accept: "application/json" } }).then((r) => read(r, "读取部署项目失败")),
    fetch(`${opsBase(placement)}/proxies`, { headers: { accept: "application/json" } }).then((r) => read(r, "读取域名失败")),
    fetch(`${opsBase(placement)}/monitors`, { headers: { accept: "application/json" } }).then((r) => read(r, "读取监控失败")),
  ]);
  const pick = <T>(body: unknown, key: string): T[] => {
    const record = (typeof body === "object" && body !== null ? body : {}) as Record<string, unknown>;
    return Array.isArray(record[key]) ? (record[key] as T[]) : [];
  };
  return {
    servers: pick<OpsServer>(servers, "servers"),
    projects: pick<OpsProject>(projects, "projects"),
    proxies: pick<OpsProxy>(proxies, "proxies"),
    monitors: pick<OpsMonitor>(monitors, "monitors"),
  };
}

/* --------------------------------------------------------------- Docker 运行态（只读跨应用读取） */

export interface DockerProjectOverview {
  readOnly: true;
  generatedAt: string;
  mode: string;
  companyProject: { id: string; name: string; code?: string | null; status?: string | null };
  linkedComposeProjects: {
    name: string;
    running: number;
    exited: number;
    other: number;
    images: string[];
    volumes: string[];
    networks: string[];
    confirmedBy: string | null;
    confirmedAt: string | null;
  }[];
  summary: {
    composeProjects: number;
    containers: number;
    running: number;
    exited: number;
    paused: number;
    unhealthy: number;
    restarting: number;
    restartsTotal: number;
  };
  containers: {
    id: string;
    name: string;
    image: string;
    state: string;
    status: string;
    health: string | null;
    healthy: string | null;
    restartCount: number;
    exitCode: number | null;
    composeProject: string | null;
    composeService: string | null;
    startedAt?: string | null;
    finishedAt?: string | null;
  }[];
  resources: {
    sampled: boolean;
    sampledAt: string | null;
    cpuPercentTotal: number | null;
    memUsageBytesTotal: number | null;
    netRxBytesTotal: number | null;
    netTxBytesTotal: number | null;
    containers: { id: string; name: string; ok: boolean; cpuPercent: number | null; memUsageBytes: number | null; memPercent: number | null; netRxBytes: number | null; netTxBytes: number | null }[];
    note: string;
  };
  risks: { id: string; rule: string; grade: "high" | "medium" | "low"; title: string; reason: string; containerName: string | null; suggestion: string }[];
  riskSummary: { total: number; high: number; medium: number; low: number };
  recentAnomalies: { id: string; kind: string; severity: "high" | "medium" | "low"; at: string | null; containerName: string | null; summary: string }[];
  note: string;
}

/** Docker 资产与协同中心的只读聚合接口：按已人工确认的 Compose 关联返回项目运行态。 */
export async function dockerProjectOverview(
  placement: { projectId: string; agentId: string },
  companyProjectId: string,
): Promise<DockerProjectOverview> {
  const url = `${basePrefix()}/api/projects/${encodeURIComponent(placement.projectId)}/agents/${encodeURIComponent(placement.agentId)}/workbenches/docker-ops-center/api/company-projects/${encodeURIComponent(companyProjectId)}/docker`;
  const response = await fetch(url, { headers: { accept: "application/json" } });
  const body = (await read(response, "读取 Docker 运行态失败")) as { ok?: boolean; error?: { message?: string; hint?: string | null } } & Partial<DockerProjectOverview>;
  if (body && body.ok === false) {
    throw new ApiError(body.error?.message ?? "读取 Docker 运行态失败", "docker_read_failed", body.error?.hint ?? null);
  }
  return body as DockerProjectOverview;
}

/* --------------------------------------------------------------- app shell */

/** Ask the host to open another app of this Agent (the ops center, the gateway console). */
export function openApp(agentId: string, workbenchId: string, at = ""): void {
  const to = `/apps?app=${agentId}/${workbenchId}${at ? `&at=${encodeURIComponent(at)}` : ""}`;
  window.parent.postMessage({ type: "penguin:navigate", to }, window.location.origin);
}
