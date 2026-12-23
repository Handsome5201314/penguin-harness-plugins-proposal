/**
 * The management MCP surface (`POST /mcp`, Streamable HTTP, JSON-RPC 2.0).
 *
 * This is the company's front door for an entry runtime: an **ingress token** (issued in the
 * console, `read` or `write` scope) speaks here to read the company's records — executors,
 * tickets, assignments, activity, billing, audit — and, with `write`, to act on assignments
 * (create / accept / rework / cancel / launch / approve / recover / review / wake the CEO).
 *
 * It is deliberately NOT the executor protocol (`/v1/*`): an ingress token never sees a task
 * queue and an executor token is never accepted here. Every write goes through the store's own
 * methods, so the same lock, audit and validation rules apply as the console's buttons.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { GatewayError, nowIso } from "./store.js";
import type { GatewayStore } from "./store.js";
import { APP_VERSION } from "./types.js";
import type { IngressToken, NativeTicket } from "./types.js";

export interface McpHttpOptions {
  store: GatewayStore;
  method: string;
  ip: string;
  bearer: string | null;
  readBody: (req: IncomingMessage) => Promise<Buffer>;
}

const SUPPORTED_PROTOCOL_VERSIONS = ["2024-11-05", "2025-03-26", "2025-06-18"];
const DEFAULT_PROTOCOL_VERSION = "2025-03-26";
const SERVER_NAME = "agent-gateway-ingress";
const SERVER_VERSION = APP_VERSION;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function sendJson(
  res: ServerResponse,
  status: number,
  body: unknown,
  extra?: Record<string, string>,
): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    ...(extra ?? {}),
  });
  res.end(payload);
}

function rpcResult(id: unknown, result: unknown): { jsonrpc: "2.0"; id: unknown; result: unknown } {
  return { jsonrpc: "2.0", id: id ?? null, result };
}

function rpcError(
  id: unknown,
  code: number,
  message: string,
): { jsonrpc: "2.0"; id: unknown; error: { code: number; message: string } } {
  return { jsonrpc: "2.0", id: id ?? null, error: { code, message } };
}

/** A tool-level failure with a stable code; becomes `isError: true`, not a JSON-RPC error. */
class ToolError extends Error {
  constructor(
    readonly code: string,
    readonly messageZh: string,
  ) {
    super(code);
  }
}

/** Parameter reading: a missing required string is a tool error, never a crash. */
function requireStr(args: Record<string, unknown>, key: string): string {
  const value = args[key];
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new ToolError("invalid_arguments", `缺少必填参数：${key}`);
  }
  return value.trim();
}

function optionalStr(args: Record<string, unknown>, key: string): string {
  const value = args[key];
  return typeof value === "string" ? value.trim() : "";
}

function stringList(value: unknown, max = 20): string[] {
  if (Array.isArray(value)) {
    return value
      .filter((item): item is string => typeof item === "string" && item.trim().length > 0)
      .map((item) => item.trim())
      .slice(0, max);
  }
  if (typeof value === "string") {
    return value.split(/[,，\n]/).map((item) => item.trim()).filter(Boolean).slice(0, max);
  }
  return [];
}

function numberArg(args: Record<string, unknown>, key: string, fallback = 0): number {
  const value = typeof args[key] === "number" ? args[key] : Number(args[key]);
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function intArg(
  args: Record<string, unknown>,
  key: string,
  fallback: number,
  min: number,
  max: number,
): number {
  const raw = args[key];
  const n = typeof raw === "number" ? raw : typeof raw === "string" ? Number(raw) : Number.NaN;
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(n)));
}

type ToolScope = "read" | "write";

type ToolContext = {
  store: GatewayStore;
  ingress: IngressToken;
  ip: string;
  /** The audit actor for this call: `ingress:<token name>`. */
  actor: string;
};

interface ToolDefinition {
  name: string;
  description: string;
  scope: ToolScope;
  inputSchema: Record<string, unknown>;
  run(ctx: ToolContext, args: Record<string, unknown>): Promise<unknown>;
}

function assignmentSummary(store: GatewayStore, item: {
  id: string;
  ticketId: string;
  title: string;
  executorId: string;
  status: string;
  attempt: number;
  version: number;
  updatedAt: string;
  submittedAt: string | null;
  result: { summary: string } | null;
}): Record<string, unknown> {
  return {
    id: item.id,
    ticketId: item.ticketId,
    title: item.title,
    executorId: item.executorId,
    executorName: store.findExecutor(item.executorId)?.name ?? "(已删除)",
    status: item.status,
    attempt: item.attempt,
    version: item.version,
    updatedAt: item.updatedAt,
    submittedAt: item.submittedAt,
    summary: item.result ? item.result.summary.slice(0, 500) : null,
  };
}

function ticketBrief(ticket: NativeTicket): Record<string, unknown> {
  return {
    ticketId: ticket.ticketId,
    title: ticket.title,
    status: ticket.status,
    owner: ticket.owner,
    priority: ticket.priority,
    due: ticket.due,
    blocked: ticket.blocked,
    parent: ticket.parent,
    updatedAt: ticket.updatedAt,
    file: ticket.file,
  };
}

const TOOLS: ToolDefinition[] = [
  // ------------------------------------------------------------------ read
  {
    name: "company_overview",
    description:
      "公司概览：执行器总数/在线数、外部任务按状态计数、工单总数与按状态计数、今日用量、是否紧急停用、当前入口令牌身份。无需参数。",
    scope: "read",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    async run({ store, ingress }) {
      const tickets = await store.tickets();
      const ticketsByStatus: Record<string, number> = {};
      for (const ticket of tickets.tickets) {
        ticketsByStatus[ticket.status] = (ticketsByStatus[ticket.status] ?? 0) + 1;
      }
      const assignmentsByStatus: Record<string, number> = {};
      for (const item of store.doc.assignments) {
        assignmentsByStatus[item.status] = (assignmentsByStatus[item.status] ?? 0) + 1;
      }
      const executors = store.doc.executors;
      return {
        executors: {
          total: executors.length,
          active: executors.filter((item) => item.status === "active").length,
          online: executors.filter((item) => store.isOnline(item)).length,
        },
        assignments: { total: store.doc.assignments.length, byStatus: assignmentsByStatus },
        tickets: { total: tickets.tickets.length, byStatus: ticketsByStatus, error: tickets.error ?? null },
        todayUsage: store.todayUsage(),
        emergencyStop: store.doc.settings.emergencyStop,
        ingress: { name: ingress.name, scope: ingress.scope },
        serverTime: nowIso(),
      };
    },
  },
  {
    name: "list_tickets",
    description:
      "列出公司原生工单（只读）。可按 status 精确筛选、按 keyword 对标题/编号做不区分大小写的包含筛选；limit 默认 50（1..200）。返回总数与本页工单摘要（含最新关联任务）。",
    scope: "read",
    inputSchema: {
      type: "object",
      properties: {
        status: { type: "string", description: "工单状态（精确匹配，如 in_progress / done）" },
        keyword: { type: "string", description: "按标题或 ticketId 做包含筛选" },
        limit: { type: "number", description: "返回条数上限，默认 50，最大 200" },
      },
    },
    async run({ store }, args) {
      const status = optionalStr(args, "status");
      const keyword = optionalStr(args, "keyword").toLowerCase();
      const limit = intArg(args, "limit", 50, 1, 200);
      const read = await store.tickets();
      const latestByTicket = new Map<string, (typeof store.doc.assignments)[number]>();
      for (const item of store.doc.assignments) {
        const current = latestByTicket.get(item.ticketId);
        if (!current || item.updatedAt > current.updatedAt) latestByTicket.set(item.ticketId, item);
      }
      let rows = read.tickets;
      if (status) rows = rows.filter((ticket) => ticket.status === status);
      if (keyword) {
        rows = rows.filter((ticket) =>
          `${ticket.title} ${ticket.ticketId}`.toLowerCase().includes(keyword),
        );
      }
      return {
        total: rows.length,
        error: read.error ?? null,
        tickets: rows.slice(0, limit).map((ticket) => {
          const current = latestByTicket.get(ticket.ticketId);
          return {
            ...ticketBrief(ticket),
            assignment: current
              ? { id: current.id, executorId: current.executorId, status: current.status }
              : null,
          };
        }),
      };
    },
  },
  {
    name: "get_ticket",
    description:
      "读取单张原生工单的完整内容（目标、验收标准、进展、成果）以及该工单的全部关联任务摘要。",
    scope: "read",
    inputSchema: {
      type: "object",
      properties: { ticketId: { type: "string", description: "原生工单编号 ticket_id" } },
      required: ["ticketId"],
    },
    async run({ store }, args) {
      const ticketId = requireStr(args, "ticketId");
      const ticket = await store.ticket(ticketId);
      if (!ticket) throw new ToolError("ticket_not_found", `原生工单不存在：${ticketId}`);
      const assignments = store.doc.assignments
        .filter((item) => item.ticketId === ticketId)
        .slice()
        .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1))
        .map((item) => assignmentSummary(store, item));
      return { ticket, assignments };
    },
  },
  {
    name: "list_executors",
    description:
      "列出外部执行器：id、名称、类型、设备、能力、状态、是否在线、令牌提示、最近心跳、运行模式与表现统计。",
    scope: "read",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    async run({ store }) {
      return {
        executors: store.doc.executors.map((executor) => ({
          id: executor.id,
          name: executor.name,
          kind: executor.kind,
          device: executor.device,
          capabilities: executor.capabilities,
          status: executor.status,
          online: store.isOnline(executor),
          tokenHint: executor.tokenHint,
          lastHeartbeatAt: executor.lastHeartbeatAt,
          lastState: executor.lastState,
          runtime: executor.runtime,
          policy: executor.policy,
          policyState: {
            spentTodayUsd: store.spentTodayForExecutor(executor.id),
            concurrencyLimit: store.executorConcurrencyLimit(executor),
          },
          dirs: executor.scopes.dirs,
          stats: store.executorStats(executor.id),
        })),
      };
    },
  },
  {
    name: "list_assignments",
    description:
      "列出外部任务（按更新时间的倒序）。可按 status 与 executorId 筛选；limit 默认 50（1..200）。",
    scope: "read",
    inputSchema: {
      type: "object",
      properties: {
        status: { type: "string", description: "任务状态（如 pending / in_progress / submitted / accepted / rework）" },
        executorId: { type: "string", description: "只列某个执行器的任务" },
        limit: { type: "number", description: "返回条数上限，默认 50，最大 200" },
      },
    },
    async run({ store }, args) {
      const status = optionalStr(args, "status");
      const executorId = optionalStr(args, "executorId");
      const limit = intArg(args, "limit", 50, 1, 200);
      const rows = store.doc.assignments
        .filter((item) => (status ? item.status === status : true))
        .filter((item) => (executorId ? item.executorId === executorId : true))
        .slice()
        .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1))
        .slice(0, limit);
      return { total: rows.length, assignments: rows.map((item) => assignmentSummary(store, item)) };
    },
  },
  {
    name: "get_assignment",
    description:
      "读取单个外部任务的完整记录（成果、进展、返工意见、审批、启动请求、账单核对）及关联工单摘要。",
    scope: "read",
    inputSchema: {
      type: "object",
      properties: { assignmentId: { type: "string", description: "外部任务 id（asg_...）" } },
      required: ["assignmentId"],
    },
    async run({ store }, args) {
      const assignmentId = requireStr(args, "assignmentId");
      const assignment = store.doc.assignments.find((item) => item.id === assignmentId);
      if (!assignment) throw new ToolError("assignment_not_found", `没有这个任务：${assignmentId}`);
      const ticket = await store.ticket(assignment.ticketId);
      return {
        assignment,
        executorName: store.findExecutor(assignment.executorId)?.name ?? "(已删除)",
        ticket: ticket
          ? {
              ticketId: ticket.ticketId,
              title: ticket.title,
              status: ticket.status,
              goal: ticket.goal,
              acceptance: ticket.acceptance,
              file: ticket.file,
            }
          : null,
      };
    },
  },
  {
    name: "list_activity",
    description:
      "列出执行器上报的运行动态（对话轮次：模型、工具调用、tokens、结果、摘要）。limit 默认 20（1..200），可按 executorId 筛选。",
    scope: "read",
    inputSchema: {
      type: "object",
      properties: {
        limit: { type: "number", description: "返回条数上限，默认 20，最大 200" },
        executorId: { type: "string", description: "只列某个执行器的动态" },
      },
    },
    async run({ store }, args) {
      const limit = intArg(args, "limit", 20, 1, 200);
      const executorId = optionalStr(args, "executorId") || null;
      const rows = store.activity(executorId, limit).map((item) => ({
        ...item,
        executorName: store.findExecutor(item.executorId)?.name ?? "(已删除)",
      }));
      return { total: rows.length, activity: rows };
    },
  },
  {
    name: "get_billing",
    description:
      "读取某个月的外部用量账单（按执行器分组：分钟 / 成本 / tokens，未报用量行单独计数）。month 形如 2026-12，缺省为当月。",
    scope: "read",
    inputSchema: {
      type: "object",
      properties: {
        month: { type: "string", description: "YYYY-MM，缺省当月" },
        executorId: { type: "string", description: "只看某个执行器" },
      },
    },
    async run({ store }, args) {
      const month = optionalStr(args, "month");
      const executorId = optionalStr(args, "executorId") || null;
      return store.billing(month, executorId);
    },
  },
  {
    name: "list_audit",
    description: "读取网关审计记录（最近的在前）。limit 默认 30（1..200），可按 kind 筛选（auth / executor / assignment / api ...）。",
    scope: "read",
    inputSchema: {
      type: "object",
      properties: {
        limit: { type: "number", description: "返回条数上限，默认 30，最大 200" },
        kind: { type: "string", description: "审计类别筛选（精确匹配）" },
      },
    },
    async run({ store }, args) {
      const limit = intArg(args, "limit", 30, 1, 200);
      const kind = optionalStr(args, "kind");
      const entries = store.doc.audit
        .filter((item) => (kind ? item.kind === kind : true))
        .slice(-limit)
        .reverse();
      return { entries, total: store.doc.audit.length };
    },
  },
  {
    name: "preview_routing",
    description:
      "按任务类型试算执行器排序。capabilities 必填，可传数组或逗号分隔文本；只返回授权、在线、预算、并发和熔断判断，不创建任务。",
    scope: "read",
    inputSchema: {
      type: "object",
      properties: {
        capabilities: { type: "array", items: { type: "string" } },
      },
      required: ["capabilities"],
    },
    async run({ store }, args) {
      return store.routingPreview(stringList(args.capabilities, 16));
    },
  },
  {
    name: "get_acceptance_report",
    description:
      "核对网关任务与原生工单的验收状态。返回待回写、成果不一致、可同步网关验收和已闭环记录；不修改任何数据。",
    scope: "read",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    async run({ store }) {
      return store.acceptanceReport();
    },
  },
  {
    name: "get_business_overview",
    description:
      "读取经营目标闭环：项目中心项目/里程碑/依赖（只读）、原生工单完成度、网关自报成本和项目实际成本、已登记收入/节省与复盘。",
    scope: "read",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    async run({ store }) {
      return store.businessOverview();
    },
  },
  // ----------------------------------------------------------------- write
  {
    name: "update_executor_policy",
    description:
      "设置公司给执行器的调度策略：taskTypes、budgetUsdPerDay、maxConcurrent、estimatedCostUsd、failureThreshold、cooldownMinutes。执行器自报能力不会自动获得授权。",
    scope: "write",
    inputSchema: {
      type: "object",
      properties: {
        executorId: { type: "string" },
        policy: { type: "object" },
      },
      required: ["executorId", "policy"],
    },
    async run({ store, actor, ip }, args) {
      if (!isRecord(args.policy)) throw new ToolError("invalid_arguments", "policy 必须是对象");
      const executor = await store.updateExecutor(
        requireStr(args, "executorId"),
        { policy: args.policy },
        actor,
        ip,
      );
      return { executor: { id: executor.id, name: executor.name, policy: executor.policy } };
    },
  },
  {
    name: "route_assignment",
    description:
      "按任务能力要求选择当前最合适的已授权在线执行器并创建外部任务。ticketId 与 requiredCapabilities 必填；不调用模型，不修改原生工单。",
    scope: "write",
    inputSchema: {
      type: "object",
      properties: {
        ticketId: { type: "string" },
        requiredCapabilities: { type: "array", items: { type: "string" } },
        note: { type: "string" },
      },
      required: ["ticketId", "requiredCapabilities"],
    },
    async run({ store, actor, ip }, args) {
      return store.routeAssignment(
        {
          ticketId: requireStr(args, "ticketId"),
          requiredCapabilities: stringList(args.requiredCapabilities, 16),
          note: optionalStr(args, "note"),
          actor,
        },
        ip,
      );
    },
  },
  {
    name: "reconcile_acceptance",
    description:
      "在原生工单已经完成且成果与提交摘要一致时，补做网关侧验收；原生未写回或摘要不同会拒绝。不会反向修改原生工单。",
    scope: "write",
    inputSchema: {
      type: "object",
      properties: { assignmentId: { type: "string" }, note: { type: "string" } },
      required: ["assignmentId"],
    },
    async run({ store, actor, ip }, args) {
      return store.reconcileAcceptance(
        requireStr(args, "assignmentId"),
        { note: optionalStr(args, "note"), actor },
        ip,
      );
    },
  },
  {
    name: "create_business_goal",
    description:
      "登记一个经营目标，可关联项目中心已有 projectId。此工具只登记目标，不会自动唤醒 CEO 或创建工单。",
    scope: "write",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string" },
        objective: { type: "string" },
        successMeasure: { type: "string" },
        budgetLimit: { type: "number" },
        currency: { type: "string" },
        projectId: { type: "string" },
      },
      required: ["title", "objective", "successMeasure"],
    },
    async run({ store, actor, ip }, args) {
      const goal = await store.createBusinessGoal(
        {
          title: requireStr(args, "title"),
          objective: requireStr(args, "objective"),
          successMeasure: requireStr(args, "successMeasure"),
          budgetLimit: numberArg(args, "budgetLimit", 0),
          currency: optionalStr(args, "currency") || "CNY",
          projectId: optionalStr(args, "projectId") || null,
          actor,
        },
        ip,
      );
      return { goal };
    },
  },
  {
    name: "request_goal_planning",
    description:
      "把已登记的经营目标明确交给原生 CEO 拆解。会创建并运行 CEO 会话，可能调用付费模型；仅由获授权的公司入口主动调用。",
    scope: "write",
    inputSchema: {
      type: "object",
      properties: { goalId: { type: "string" } },
      required: ["goalId"],
    },
    async run({ store, actor, ip }, args) {
      return store.requestGoalPlanning(requireStr(args, "goalId"), actor, ip);
    },
  },
  {
    name: "record_business_outcome",
    description:
      "为目标登记可核验的收入或节省。金额必须大于 0，evidence 写明合同、回款、账单或测算依据；estimated 与 confirmed 分开显示。",
    scope: "write",
    inputSchema: {
      type: "object",
      properties: {
        goalId: { type: "string" },
        kind: { type: "string", enum: ["revenue", "saving"] },
        amount: { type: "number" },
        currency: { type: "string" },
        evidence: { type: "string" },
        status: { type: "string", enum: ["estimated", "confirmed"] },
        occurredAt: { type: "string" },
      },
      required: ["goalId", "kind", "amount", "evidence"],
    },
    async run({ store, actor, ip }, args) {
      const outcome = await store.recordBusinessOutcome(
        {
          goalId: requireStr(args, "goalId"),
          kind: optionalStr(args, "kind"),
          amount: numberArg(args, "amount", 0),
          currency: optionalStr(args, "currency") || "CNY",
          evidence: requireStr(args, "evidence"),
          status: optionalStr(args, "status") || "estimated",
          occurredAt: optionalStr(args, "occurredAt"),
          actor,
        },
        ip,
      );
      return { outcome };
    },
  },
  {
    name: "record_retrospective",
    description: "为目标登记复盘：summary 必填，可附 successes、problems、nextActions 字符串数组。",
    scope: "write",
    inputSchema: {
      type: "object",
      properties: {
        goalId: { type: "string" },
        summary: { type: "string" },
        successes: { type: "array", items: { type: "string" } },
        problems: { type: "array", items: { type: "string" } },
        nextActions: { type: "array", items: { type: "string" } },
      },
      required: ["goalId", "summary"],
    },
    async run({ store, actor, ip }, args) {
      const retrospective = await store.recordRetrospective(
        {
          goalId: requireStr(args, "goalId"),
          summary: requireStr(args, "summary"),
          successes: stringList(args.successes),
          problems: stringList(args.problems),
          nextActions: stringList(args.nextActions),
          actor,
        },
        ip,
      );
      return { retrospective };
    },
  },
  {
    name: "create_assignment",
    description:
      "把一张真实存在的原生工单指派给某个已激活的执行器（新建外部任务）。ticketId 与 executorId 必填，note 可选。",
    scope: "write",
    inputSchema: {
      type: "object",
      properties: {
        ticketId: { type: "string", description: "原生工单编号 ticket_id（必须真实存在）" },
        executorId: { type: "string", description: "执行器 id（exe_...，必须已激活）" },
        note: { type: "string", description: "给执行器的备注（可选）" },
      },
      required: ["ticketId", "executorId"],
    },
    async run({ store, actor, ip }, args) {
      const assignment = await store.createAssignment(
        {
          ticketId: requireStr(args, "ticketId"),
          executorId: requireStr(args, "executorId"),
          note: optionalStr(args, "note"),
          actor,
        },
        ip,
      );
      return { assignment };
    },
  },
  {
    name: "accept_assignment",
    description: "验收「待验收」的外部任务（app 级验收记录）。assignmentId 必填，note 可选。",
    scope: "write",
    inputSchema: {
      type: "object",
      properties: {
        assignmentId: { type: "string", description: "外部任务 id" },
        note: { type: "string", description: "验收备注（可选）" },
      },
      required: ["assignmentId"],
    },
    async run({ store, actor, ip }, args) {
      const assignment = await store.acceptAssignment(
        requireStr(args, "assignmentId"),
        { note: optionalStr(args, "note"), actor },
        ip,
      );
      return { assignment };
    },
  },
  {
    name: "rework_assignment",
    description: "把已提交或已验收的任务退回返工。assignmentId 与 note 必填（note 写清要改什么）。",
    scope: "write",
    inputSchema: {
      type: "object",
      properties: {
        assignmentId: { type: "string", description: "外部任务 id" },
        note: { type: "string", description: "返工要求（必填）" },
      },
      required: ["assignmentId", "note"],
    },
    async run({ store, actor, ip }, args) {
      const assignment = await store.reworkAssignment(
        requireStr(args, "assignmentId"),
        { note: requireStr(args, "note"), actor },
        ip,
      );
      return { assignment };
    },
  },
  {
    name: "cancel_assignment",
    description: "取消尚未结束的外部任务。assignmentId 必填，reason 可选。",
    scope: "write",
    inputSchema: {
      type: "object",
      properties: {
        assignmentId: { type: "string", description: "外部任务 id" },
        reason: { type: "string", description: "取消原因（可选）" },
      },
      required: ["assignmentId"],
    },
    async run({ store, actor, ip }, args) {
      const assignment = await store.cancelAssignment(
        requireStr(args, "assignmentId"),
        { reason: optionalStr(args, "reason"), actor },
        ip,
      );
      return { assignment };
    },
  },
  {
    name: "launch_assignment",
    description: "人工按需启动一个可领取的任务（推一次启动事件让执行器起新会话）。assignmentId 必填，note 可选。",
    scope: "write",
    inputSchema: {
      type: "object",
      properties: {
        assignmentId: { type: "string", description: "外部任务 id" },
        note: { type: "string", description: "启动备注（可选）" },
      },
      required: ["assignmentId"],
    },
    async run({ store, actor, ip }, args) {
      const assignment = await store.requestLaunch(
        requireStr(args, "assignmentId"),
        { trigger: "manual", by: actor, note: optionalStr(args, "note") },
        ip,
      );
      return { assignment, launch: assignment.launch };
    },
  },
  {
    name: "approve_assignment",
    description:
      "批准「待人工审批」的任务，返回一次性审批凭证（approvalToken，会自动交给执行器取回）。assignmentId 必填，note 可选。",
    scope: "write",
    inputSchema: {
      type: "object",
      properties: {
        assignmentId: { type: "string", description: "外部任务 id" },
        note: { type: "string", description: "审批备注（可选）" },
      },
      required: ["assignmentId"],
    },
    async run({ store, actor, ip }, args) {
      const granted = await store.grantApproval(
        requireStr(args, "assignmentId"),
        { note: optionalStr(args, "note"), actor },
        ip,
      );
      return granted;
    },
  },
  {
    name: "recover_assignment",
    description: "人工回收一个卡住的进行中任务（回到待领取，可重新开始）。assignmentId 必填，reason 可选。",
    scope: "write",
    inputSchema: {
      type: "object",
      properties: {
        assignmentId: { type: "string", description: "外部任务 id" },
        reason: { type: "string", description: "回收原因（可选）" },
      },
      required: ["assignmentId"],
    },
    async run({ store, actor, ip }, args) {
      const assignment = await store.recoverAssignment(
        requireStr(args, "assignmentId"),
        { reason: optionalStr(args, "reason"), actor },
        ip,
      );
      return { assignment };
    },
  },
  {
    name: "review_assignment",
    description: "对账单上一行做核对结论：checked（已核）/ disputed（有异议）/ open（撤回结论）。assignmentId 与 status 必填。",
    scope: "write",
    inputSchema: {
      type: "object",
      properties: {
        assignmentId: { type: "string", description: "外部任务 id" },
        status: { type: "string", enum: ["checked", "disputed", "open"], description: "核对结论" },
        note: { type: "string", description: "核对备注（可选）" },
      },
      required: ["assignmentId", "status"],
    },
    async run({ store, actor, ip }, args) {
      const status = requireStr(args, "status");
      if (!["checked", "disputed", "open"].includes(status)) {
        throw new ToolError("invalid_arguments", "status 只能是 checked / disputed / open。");
      }
      const assignment = await store.reviewAssignment(
        requireStr(args, "assignmentId"),
        { status: status as "checked" | "disputed" | "open", note: optionalStr(args, "note"), actor },
        ip,
      );
      return { assignment, review: assignment.review };
    },
  },
  {
    name: "wake_ceo",
    description: "就某个任务唤醒 CEO（受节流限制）。assignmentId 必填，reason 可选。",
    scope: "write",
    inputSchema: {
      type: "object",
      properties: {
        assignmentId: { type: "string", description: "外部任务 id" },
        reason: { type: "string", description: "唤醒原因（可选，默认 manual）" },
      },
      required: ["assignmentId"],
    },
    async run({ store, actor, ip }, args) {
      const result = await store.wakeCeo(
        {
          assignmentId: requireStr(args, "assignmentId"),
          reason: optionalStr(args, "reason") || "manual",
          actor,
        },
        ip,
      );
      return { wake: result };
    },
  },
];

const TOOL_BY_NAME = new Map(TOOLS.map((tool) => [tool.name, tool]));

function toolCatalog(): Array<{ name: string; description: string; inputSchema: Record<string, unknown> }> {
  return TOOLS.map((tool) => ({
    name: tool.name,
    description: tool.description,
    inputSchema: tool.inputSchema,
  }));
}

function targetOf(args: Record<string, unknown>): string {
  for (const key of ["assignmentId", "ticketId", "executorId"]) {
    const value = args[key];
    if (typeof value === "string" && value.length > 0) return value.slice(0, 120);
  }
  return "mcp";
}

type ToolResult = { content: Array<{ type: "text"; text: string }>; isError: boolean };

function toolError(code: string, message: string): ToolResult {
  return {
    content: [{ type: "text", text: JSON.stringify({ ok: false, error: { code, message } }, null, 2) }],
    isError: true,
  };
}

async function callTool(
  ctx: { store: GatewayStore; ingress: IngressToken; ip: string },
  tool: ToolDefinition,
  args: Record<string, unknown>,
): Promise<ToolResult> {
  const actor = `ingress:${ctx.ingress.name}`;
  const target = targetOf(args);

  if (tool.scope === "write" && ctx.ingress.scope !== "write") {
    ctx.store.audit({
      kind: "api",
      actor,
      action: `mcp.${tool.name}.denied`,
      target,
      detail: "需要 write 档入口令牌",
      ip: ctx.ip,
    });
    await ctx.store.commit().catch(() => undefined);
    return toolError("forbidden", "权限不足：该工具需要 write 档入口令牌。");
  }

  try {
    const result = await tool.run({ store: ctx.store, ingress: ctx.ingress, ip: ctx.ip, actor }, args);
    ctx.store.audit({
      kind: "api",
      actor,
      action: `mcp.${tool.name}`,
      target,
      detail: `ok · ${actor}`,
      ip: ctx.ip,
    });
    await ctx.store.commit().catch(() => undefined);
    return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }], isError: false };
  } catch (err) {
    if (err instanceof ToolError) {
      ctx.store.audit({
        kind: "api",
        actor,
        action: `mcp.${tool.name}`,
        target,
        detail: `error: ${err.code}`,
        ip: ctx.ip,
      });
      await ctx.store.commit().catch(() => undefined);
      return toolError(err.code, err.messageZh);
    }
    if (err instanceof GatewayError) {
      ctx.store.audit({
        kind: "api",
        actor,
        action: `mcp.${tool.name}`,
        target,
        detail: `error: ${err.code}`,
        ip: ctx.ip,
      });
      await ctx.store.commit().catch(() => undefined);
      return toolError(err.code, err.messageZh);
    }
    ctx.store.log(`[agent-gateway] mcp tool ${tool.name} failed: ${String(err)}`);
    return toolError("internal_error", "工具执行失败，请查看网关服务日志。");
  }
}

/**
 * Serves one HTTP request on `/mcp`. Streamable HTTP: `POST` carries a single JSON-RPC
 * message; notifications get `202 Accepted` and no body; requests get `200` with a JSON-RPC
 * response (errors are JSON-RPC errors inside the body, as the transport expects).
 */
export async function serveMcp(
  req: IncomingMessage,
  res: ServerResponse,
  opts: McpHttpOptions,
): Promise<void> {
  const { store, method, ip } = opts;

  if (method !== "POST") {
    sendJson(
      res,
      405,
      rpcError(null, -32600, "Method Not Allowed：仅支持 POST JSON-RPC（Streamable HTTP）。"),
      { allow: "POST" },
    );
    return;
  }

  if (!opts.bearer) {
    store.audit({ kind: "auth", actor: "anonymous", action: "auth.missing", target: "/mcp", ip });
    sendJson(res, 401, rpcError(null, -32001, "缺少 Authorization: Bearer 入口令牌。"), {
      "www-authenticate": 'Bearer realm="agent-gateway-mcp"',
    });
    return;
  }

  let ingress: IngressToken;
  try {
    ingress = store.authenticateIngressToken(opts.bearer);
  } catch (err) {
    const code = err instanceof GatewayError ? err.code : "invalid_token";
    store.audit({ kind: "auth", actor: "unknown", action: "auth.rejected", target: "/mcp", detail: code, ip });
    sendJson(res, 401, rpcError(null, -32001, "入口令牌无效或已吊销。"), {
      "www-authenticate": 'Bearer realm="agent-gateway-mcp", error="invalid_token"',
    });
    return;
  }

  let bytes: Buffer;
  try {
    bytes = await opts.readBody(req);
  } catch (err) {
    const status = err instanceof GatewayError ? err.status : 400;
    sendJson(res, status, rpcError(null, -32700, "读取请求体失败。"));
    return;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(bytes.toString("utf8") || "null");
  } catch {
    sendJson(res, 400, rpcError(null, -32700, "请求体不是合法 JSON。"));
    return;
  }
  if (Array.isArray(parsed)) {
    sendJson(res, 400, rpcError(null, -32600, "不支持批量请求（batch）；请一次发一条。"));
    return;
  }
  if (!isRecord(parsed)) {
    sendJson(res, 400, rpcError(null, -32600, "JSON-RPC 请求必须是对象。"));
    return;
  }

  const rpcMethod = typeof parsed.method === "string" ? parsed.method : "";
  const hasId = Object.prototype.hasOwnProperty.call(parsed, "id");
  const id: unknown = hasId ? parsed.id : null;
  if (rpcMethod.length === 0) {
    sendJson(res, 400, rpcError(id, -32600, "缺少 method。"));
    return;
  }
  const paramsRaw = parsed.params;
  const params: Record<string, unknown> = isRecord(paramsRaw) ? paramsRaw : {};

  // Notifications carry no id and expect no response body.
  if (!hasId) {
    res.writeHead(202, { "cache-control": "no-store" });
    res.end();
    return;
  }

  if (rpcMethod === "initialize") {
    const requested = typeof params.protocolVersion === "string" ? params.protocolVersion : "";
    const protocolVersion = SUPPORTED_PROTOCOL_VERSIONS.includes(requested)
      ? requested
      : DEFAULT_PROTOCOL_VERSION;
    sendJson(
      res,
      200,
      rpcResult(id, {
        protocolVersion,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: SERVER_NAME, version: SERVER_VERSION },
        instructions:
          "AI 新青年 OPC 的入口 MCP（Agent Gateway）。读工具需要 read 档入口令牌，写工具需要 write 档入口令牌；所有写操作与公司总控台控制台等价并留审计。",
      }),
    );
    return;
  }
  if (rpcMethod === "ping") {
    sendJson(res, 200, rpcResult(id, {}));
    return;
  }
  if (rpcMethod === "tools/list") {
    sendJson(res, 200, rpcResult(id, { tools: toolCatalog() }));
    return;
  }
  if (rpcMethod === "resources/list") {
    sendJson(res, 200, rpcResult(id, { resources: [] }));
    return;
  }
  if (rpcMethod === "prompts/list") {
    sendJson(res, 200, rpcResult(id, { prompts: [] }));
    return;
  }
  if (rpcMethod === "tools/call") {
    const name = typeof params.name === "string" ? params.name.trim() : "";
    const tool = TOOL_BY_NAME.get(name);
    if (!tool) {
      sendJson(res, 200, rpcError(id, -32602, `未知工具：${name || "(空)"}`));
      return;
    }
    const args = isRecord(params.arguments) ? params.arguments : {};
    const result = await callTool({ store, ingress, ip }, tool, args);
    sendJson(res, 200, rpcResult(id, result));
    return;
  }

  sendJson(res, 200, rpcError(id, -32601, `未知方法：${rpcMethod}`));
}
