/**
 * The console API: what the console page (and the CEO, with a Project token) calls.
 *
 * Everything here is reachable only by a Project member — the platform guards
 * `/api/projects/:p/agents/:a/workbenches/:id/api/*`. It is the management surface: executors,
 * assignments, acceptance, onboarding copy, settings, audit, backup.
 */
import { GatewayError } from "./store.js";
import type { GatewayStore } from "./store.js";
import type { GatewayServer } from "./server.js";
import { asNumber, asString, asStringArray, nowIso, sha256 } from "./store.js";
import { buildOnboarding } from "./onboarding.js";
import { runSelfTest } from "./selftest.js";
import { EXTERNAL_RUNTIMES } from "./runtimes.js";
import type { ExecutorKind, IngressToken, IngressTokenView } from "./types.js";
import { APP_VERSION, EXECUTOR_KINDS } from "./types.js";
import type { LocalDaemons } from "./local-daemons.js";

import { showcase } from "./showcase.js";
export interface ConsoleRequest {
  method: string;
  path: string;
  query: Record<string, string>;
  headers: Record<string, string>;
  body: unknown;
  /** Signed in as administrator; set by the host module, never taken from the request. */
  admin?: boolean;
}

export interface ConsoleResponse {
  status?: number;
  headers?: Record<string, string>;
  body?: unknown;
}

type Json = Record<string, unknown>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function actorOf(body: unknown): string {
  const record = isRecord(body) ? body : {};
  const actor = asString(record.actor, 80).trim();
  return actor.length > 0 ? actor : "console";
}

function ok(body: Json): ConsoleResponse {
  return { status: 200, body: { ok: true, ...body } };
}

function errorResponse(err: unknown): ConsoleResponse {
  if (err instanceof GatewayError) {
    return {
      status: err.status,
      body: {
        ok: false,
        error: { code: err.code, message: err.messageZh, hint: err.hint ?? null },
      },
    };
  }
  return {
    status: 500,
    body: { ok: false, error: { code: "internal_error", message: "控制台接口出错，请查看服务日志。", hint: null } },
  };
}

function executorView(store: GatewayStore, executorId: string): Json {
  const executor = store.findExecutor(executorId);
  if (!executor) return { id: executorId, name: "(已删除)" };
  const stats = store.executorStats(executor.id);
  const current =
    store.doc.assignments.find(
      (item) =>
        item.executorId === executor.id &&
        (item.status === "claimed" || item.status === "in_progress"),
    ) ?? null;
  return {
    id: executor.id,
    name: executor.name,
    kind: executor.kind,
    device: executor.device,
    capabilities: executor.capabilities,
    scopes: executor.scopes,
    runtime: executor.runtime,
    policy: executor.policy,
    capacity: {
      inFlight: stats.inFlight,
      limit: store.executorConcurrencyLimit(executor),
      spentTodayUsd: store.spentTodayForExecutor(executor.id),
    },
    status: executor.status,
    online: store.isOnline(executor),
    tokenHint: executor.tokenHint,
    tokenIssuedAt: executor.tokenIssuedAt,
    createdAt: executor.createdAt,
    createdBy: executor.createdBy,
    lastHeartbeatAt: executor.lastHeartbeatAt,
    lastState: executor.lastState,
    lastVersion: executor.lastVersion,
    lastAddress: executor.lastAddress,
    beats: executor.beats,
    note: executor.note,
    stats,
    current: current
      ? { assignmentId: current.id, ticketId: current.ticketId, title: current.title, status: current.status }
      : null,
  };
}

function ingressTokenView(token: IngressToken): IngressTokenView {
  return {
    id: token.id,
    name: token.name,
    scope: token.scope,
    tokenHint: token.tokenHint,
    createdAt: token.createdAt,
    createdBy: token.createdBy,
    lastUsedAt: token.lastUsedAt,
    revokedAt: token.revokedAt,
  };
}

/** The front page: what waits for the owner and what is moving. Progress steps stay on the detail page. */
async function homeView(store: GatewayStore, admin: boolean): Promise<Json> {
  let inbox: unknown[] = [], inboxError: string | null = null;
  try {
    inbox = (await store.inbox?.list(false, admin)) ?? [];
  } catch (err) {
    inboxError = err instanceof GatewayError ? err.messageZh : "待办读取失败。";
  }
  const dayAgo = Date.now() - 86_400_000;
  const works = ((await store.work?.views()) ?? [])
    .filter((r) => r.shown === "waiting" || (Date.parse(r.updatedAt) > dayAgo && !r.takenBy))
    .slice(0, 60)
    .map(({ steps: _steps, artifacts: _artifacts, answer: _answer, ...r }) => r);
  return { at: nowIso(), inbox, inboxError, works, site: store.site?.view() ?? null };
}

/** Downloads are sent as they are; everything else is JSON. */
export function consoleResponse(result: ConsoleResponse): Response {
  const text = typeof result.body === "string";
  return new Response(text ? (result.body as string) : JSON.stringify(result.body), {
    status: result.status ?? 200,
    headers: { "content-type": text ? "text/plain; charset=utf-8" : "application/json", ...result.headers, "cache-control": "no-store" },
  });
}

export async function handleConsole(
  store: GatewayStore,
  server: GatewayServer,
  req: ConsoleRequest,
  daemons?: LocalDaemons,
  personal?: import("./personal.js").Personal,
): Promise<ConsoleResponse> {
  const method = (req.method || "GET").toUpperCase();
  const path = req.path || "/";
  const body = req.body;
  const ip = req.headers["x-forwarded-for"] ?? "";

  try {
    if (path === "/home" && method === "GET") return ok(await homeView(store, req.admin === true));
    if (path === "/office" && method === "GET" && store.office) return ok({ ...(await store.office.view(req.admin === true)) });
    if (path === "/showcase" && method === "GET" && store.office)
      return ok({ ...showcase(await store.office.view(req.admin === true), (await store.tickets()).tickets) });
    const workMatch = /^\/work\/(wk_[a-f0-9]{12})$/.exec(path);
    if (workMatch && method === "GET") {
      const record = (await store.work?.views())?.find((r) => r.id === workMatch[1]);
      if (!record) throw new GatewayError(404, "work_not_found", "没有这项工作。");
      const ticket = record.ticketId ? await store.ticket(record.ticketId) : null;
      return ok({ work: record, ticket: ticket ? { ticketId: ticket.ticketId, title: ticket.title, status: ticket.status, owner: ticket.owner, goal: ticket.goal, acceptance: ticket.acceptance, blocked: ticket.blocked } : null });
    }
    const inboxMatch = /^\/inbox\/(answer|accept|rework|dismiss)$/.exec(path);
    if (inboxMatch && method === "POST" && store.inbox) return ok(await store.inbox.act(inboxMatch[1]!, isRecord(body) ? body : {}));
    if (store.collab && path === "/collab" && method === "GET") return ok(await store.collab.view());
    if (store.collab && path === "/collab/options" && method === "GET") return ok(await store.collab.options(String(req.query?.project ?? "")));
    if (store.collab && path === "/collab/files" && method === "GET") return ok(store.collab.files(String(req.query?.dir ?? "")));
    const collabMatch = /^\/collab\/(share|link|take|back)$/.exec(path);
    if (store.collab && collabMatch && method === "POST") return ok(await store.collab.act(collabMatch[1]!, isRecord(body) ? body : {}));
    if(store.company && method==="GET" && path==="/company")return ok(store.company.admin("list",{}));
    if(store.company && method==="POST" && path==="/company/publish")return ok(await store.company.publish(isRecord(body)?body:{}));
    if(store.company && method==="POST" && /^\/company\/(grant|revoke|issue|disable|withdraw|skills)$/.test(path))
      return ok(store.company.admin(path.slice(9),isRecord(body)?body:{}));
    if(personal && path==="/connections" && method==="GET")return ok(await personal.liveConnections());
    if(personal && path==="/personal" && method==="GET")return ok(await personal.admin("list",{}));
    if(personal && method==="POST" && /^\/personal\/(add|invite|revoke|reserve|reject|link|goal|return|dispatch)$/.test(path))
      return {...ok(await personal.admin(path.slice(10),isRecord(body)?body:{})),headers:{"cache-control":"no-store"}};
    if (path === "/status" && method === "GET") {
      const tickets = await store.tickets();
      const byStatus: Record<string, number> = {};
      for (const ticket of tickets.tickets) {
        byStatus[ticket.status] = (byStatus[ticket.status] ?? 0) + 1;
      }
      const counts = {
        executors: store.doc.executors.length,
        active: store.doc.executors.filter((item) => item.status === "active").length,
        online: store.doc.executors.filter((item) => store.isOnline(item)).length,
        pendingTasks: store.doc.assignments.filter(
          (item) => item.status === "pending" || item.status === "rework",
        ).length,
        blockedTasks: store.doc.assignments.filter((item) => item.status === "blocked").length,
        starting: store.doc.assignments.filter((item) => item.status === "starting").length,
        running: store.doc.assignments.filter(
          (item) => item.status === "claimed" || item.status === "in_progress",
        ).length,
        awaitingApproval: store.doc.assignments.filter(
          (item) => item.status === "awaiting_approval",
        ).length,
        submitted: store.doc.assignments.filter((item) => item.status === "submitted").length,
        expired: store.doc.assignments.filter((item) => item.status === "expired").length,
        accepted: store.doc.assignments.filter((item) => item.status === "accepted").length,
        failed: store.doc.assignments.filter((item) => item.status === "failed").length,
      };
      const today = store.todayUsage();
      return ok({
        app: { name: "Agent Gateway", nameZh: "公司总控台", version: APP_VERSION, protocol: server.protocol },
        gateway: server.info,
        settings: store.doc.settings,
        orgDir: store.orgDir(),
        ticketsError: tickets.error,
        counts,
        today,
        tickets: { total: tickets.tickets.length, byStatus },
        events: { cursor: store.eventCursor(), recent: store.eventsSince(Math.max(0, store.eventCursor() - 20), null).reverse() },
        runtimes: Object.values(EXTERNAL_RUNTIMES).map((runtime) => ({
          kind: runtime.kind,
          label: runtime.label,
          modes: runtime.modes,
          resume: runtime.resume,
          verification: runtime.launch?.verified ?? "unverified",
        })),
        audit: store.doc.audit.slice(-8).reverse(),
        ceoWakes: store.doc.ceoWakes.slice(-3).reverse(),
        dataDir: store.dataDir,
        tunnels: store.tunnels?.list() ?? [],
      });
    }

    if (path === "/ingress-tokens" && method === "GET") {
      return ok({ tokens: store.listIngressTokens() });
    }

    if (path === "/ingress-tokens" && method === "POST") {
      const record = isRecord(body) ? body : {};
      const created = await store.createIngressToken(
        {
          name: asString(record.name, 60),
          scope: asString(record.scope, 20) || "read",
          actor: actorOf(body),
        },
        ip,
      );
      return ok({ token: created.token, ingressToken: ingressTokenView(created.ingressToken) });
    }

    const ingressTokenMatch = /^\/ingress-tokens\/([A-Za-z0-9_-]{2,40})\/revoke$/.exec(path);
    if (ingressTokenMatch && method === "POST") {
      const revoked = await store.revokeIngressToken(ingressTokenMatch[1] as string, actorOf(body), ip);
      return ok({ ingressToken: ingressTokenView(revoked) });
    }

    if (path === "/runtimes" && method === "GET") {
      return ok({ runtimes: Object.values(EXTERNAL_RUNTIMES) });
    }

    if (path === "/events" && method === "GET") {
      const since = Math.max(0, Math.floor(asNumber(Number(req.query.since ?? "0"), 0)));
      const executorId = (req.query.executorId ?? "").trim() || null;
      return ok({
        cursor: store.eventCursor(),
        events: store.eventsSince(since, executorId),
      });
    }

    if (path === "/executors" && method === "GET") {
      return ok({ executors: store.doc.executors.map((item) => executorView(store, item.id)) });
    }

    if (path === "/executors" && method === "POST") {
      const record = isRecord(body) ? body : {};
      const created = await store.createExecutor(
        {
          name: asString(record.name, 60),
          kind: asString(record.kind, 20),
          device: asString(record.device, 80),
          capabilities: asStringArray(record.capabilities, 16, 40),
          dirs: asStringArray(record.dirs, 8, 400),
          note: asString(record.note, 500),
          mode: asString(record.mode, 20),
          runtime: isRecord(record.runtime) ? record.runtime : {},
          policy: isRecord(record.policy) ? record.policy : {},
          actor: actorOf(body),
        },
        ip,
      );
      return ok({
        executor: executorView(store, created.executor.id),
        enrollmentCode: created.enrollmentCode,
        expiresAt: created.expiresAt,
      });
    }

    const executorMatch = /^\/executors\/([A-Za-z0-9_-]{2,40})(?:\/(enroll|remove))?$/.exec(path);
    if (executorMatch) {
      const executorId = executorMatch[1] as string;
      const action = executorMatch[2] ?? null;
      if (action === "enroll" && method === "POST") {
        const issued = await store.reissueEnrollment(executorId, actorOf(body), ip);
        return ok({ enrollmentCode: issued.enrollmentCode, expiresAt: issued.expiresAt });
      }
      if (action === "remove" && method === "POST") {
        await store.removeExecutor(executorId, actorOf(body), ip);
        return ok({ removed: executorId });
      }
      if (action === null && method === "GET") {
        const executor = store.findExecutor(executorId);
        if (!executor) throw new GatewayError(404, "executor_not_found", "没有这个执行器。");
        const assignments = store.doc.assignments
          .filter((item) => item.executorId === executorId)
          .slice()
          .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1));
        return ok({
          executor: executorView(store, executorId),
          assignments,
          runs: store.doc.runs
            .filter((item) => item.executorId === executorId)
            .slice(-30)
            .reverse(),
        });
      }
      if (action === null && method === "PATCH") {
        const record = isRecord(body) ? body : {};
        const updated = await store.updateExecutor(
          executorId,
          {
            ...(typeof record.status === "string" ? { status: record.status } : {}),
            ...(typeof record.name === "string" ? { name: record.name } : {}),
            ...(typeof record.device === "string" ? { device: record.device } : {}),
            ...(Array.isArray(record.capabilities)
              ? { capabilities: asStringArray(record.capabilities, 16, 40) }
              : {}),
            ...(Array.isArray(record.dirs) ? { dirs: asStringArray(record.dirs, 8, 400) } : {}),
            ...(typeof record.note === "string" ? { note: record.note } : {}),
            ...(isRecord(record.runtime) ? { runtime: record.runtime } : {}),
            ...(isRecord(record.policy) ? { policy: record.policy } : {}),
          },
          actorOf(body),
          ip,
        );
        return ok({ executor: executorView(store, updated.id) });
      }
    }

    if (path === "/assignments" && method === "GET") {
      const tickets = await store.tickets();
      const assignments = store.doc.assignments
        .slice()
        .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1))
        .map((item) => {
          const executor = store.findExecutor(item.executorId);
          const ticket = tickets.tickets.find((t) => t.ticketId === item.ticketId) ?? null;
          const run = store.doc.runs.find((r) => r.id === item.currentRunId);
          return {
            ...item,
            executorName: executor?.name ?? "(已删除)",
            executorOnline: executor ? store.isOnline(executor) : false,
            runtimeMode: executor?.runtime.mode ?? null,
            externalSessionId: run?.externalSessionId ?? item.lastExternalSessionId,
            ticketStatus: ticket?.status ?? null,
            ticketTitle: ticket?.title ?? null,
            ticketFile: ticket?.file ?? null,
            acceptance: ticket?.acceptance ?? "",
            goal: ticket?.goal ?? "",
          };
        });
      return ok({ assignments });
    }

    if (path === "/routing/preview" && method === "GET") {
      const required = (req.query.capabilities ?? "")
        .split(",")
        .map((item) => item.trim())
        .filter(Boolean);
      return ok(store.routingPreview(required));
    }

    if (path === "/routing/assign" && method === "POST") {
      const record = isRecord(body) ? body : {};
      const result = await store.routeAssignment(
        {
          ticketId: asString(record.ticketId, 120),
          requiredCapabilities: asStringArray(
            record.requiredCapabilities ?? record.capabilities,
            16,
            40,
          ),
          note: asString(record.note, 1000),
          actor: actorOf(body),
        },
        ip,
      );
      return ok(result);
    }

    if (path === "/acceptance/report" && method === "GET") {
      return ok(await store.acceptanceReport());
    }

    if (path === "/business/overview" && method === "GET") {
      return ok(await store.businessOverview());
    }

    if (path === "/business/goals" && method === "POST") {
      const record = isRecord(body) ? body : {};
      const goal = await store.createBusinessGoal(
        {
          title: asString(record.title, 160),
          objective: asString(record.objective, 4000),
          successMeasure: asString(record.successMeasure, 2000),
          budgetLimit: asNumber(record.budgetLimit, 0),
          currency: asString(record.currency, 10),
          projectId: asString(record.projectId, 40) || null,
          actor: actorOf(body),
        },
        ip,
      );
      return ok({ goal });
    }

    const businessGoalMatch =
      /^\/business\/goals\/([A-Za-z0-9_-]{2,40})(?:\/(plan|outcomes|retrospectives))?$/.exec(path);
    if (businessGoalMatch) {
      const goalId = businessGoalMatch[1] as string;
      const action = businessGoalMatch[2] ?? null;
      const record = isRecord(body) ? body : {};
      if (action === null && method === "PATCH") {
        const goal = await store.updateBusinessGoal(
          goalId,
          {
            ...(typeof record.status === "string" ? { status: record.status } : {}),
            ...(record.projectId !== undefined
              ? { projectId: asString(record.projectId, 40) || null }
              : {}),
          },
          actorOf(body),
          ip,
        );
        return ok({ goal });
      }
      if (action === "plan" && method === "POST") {
        return ok(
          await store.requestGoalPlanning(goalId, actorOf(body), ip),
        );
      }
      if (action === "outcomes" && method === "POST") {
        const outcome = await store.recordBusinessOutcome(
          {
            goalId,
            kind: asString(record.kind, 20),
            amount: asNumber(record.amount, 0),
            currency: asString(record.currency, 10),
            evidence: asString(record.evidence, 1000),
            status: asString(record.status, 20),
            occurredAt: asString(record.occurredAt, 40),
            actor: actorOf(body),
          },
          ip,
        );
        return ok({ outcome });
      }
      if (action === "retrospectives" && method === "POST") {
        const retrospective = await store.recordRetrospective(
          {
            goalId,
            summary: asString(record.summary, 4000),
            successes: asStringArray(record.successes, 20, 1000),
            problems: asStringArray(record.problems, 20, 1000),
            nextActions: asStringArray(record.nextActions, 20, 1000),
            actor: actorOf(body),
          },
          ip,
        );
        return ok({ retrospective });
      }
    }

    if (path === "/assignments" && method === "POST") {
      const record = isRecord(body) ? body : {};
      const created = await store.createAssignment(
        {
          helperId: asString(record.helperId,40) || undefined,
          link: isRecord(record.link) ? { id: asString(record.link.id,40), key: asString(record.link.key,64) } : undefined,
          ticketId: asString(record.ticketId, 120),
          executorId: asString(record.executorId, 40),
          note: asString(record.note, 1000),
          actor: actorOf(body),
        },
        ip,
      );
      return ok({ assignment: created });
    }

    const assignmentMatch =
      /^\/assignments\/([A-Za-z0-9_-]{2,40})\/(accept|rework|cancel|wake|launch|approve|recover|review|prepare-help|decline-help|reconcile-acceptance)$/.exec(path);
    if (assignmentMatch && method === "POST") {
      const assignmentId = assignmentMatch[1] as string;
      const action = assignmentMatch[2] as string;
      const record = isRecord(body) ? body : {};
      if (action === "prepare-help") {
        return ok({plan:await store.prepareHelp(assignmentId,record,actorOf(body),ip)});
      }
      if (action === "decline-help") {
        await store.declineHelp(assignmentId,record.expectedVersion,actorOf(body),ip);
        return ok({});
      }
      if (action === "reconcile-acceptance") {
        return ok(
          await store.reconcileAcceptance(
            assignmentId,
            { note: asString(record.note, 4000), actor: actorOf(body) },
            ip,
          ),
        );
      }
      if (action === "accept") {
        const updated = await store.acceptAssignment(
          assignmentId,
          { note: asString(record.note, 4000), actor: actorOf(body), version:typeof record.expectedVersion==="number" ? record.expectedVersion : undefined },
          ip,
        );
        return ok({ assignment: updated });
      }
      if (action === "rework") {
        const updated = await store.reworkAssignment(
          assignmentId,
          { note: asString(record.note, 4000), actor: actorOf(body) },
          ip,
        );
        return ok({ assignment: updated });
      }
      if (action === "cancel") {
        const updated = await store.cancelAssignment(
          assignmentId,
          { reason: asString(record.reason, 2000), actor: actorOf(body) },
          ip,
        );
        return ok({ assignment: updated });
      }
      if (action === "wake") {
        const result = await store.wakeCeo(
          { assignmentId, reason: asString(record.reason, 120) || "manual", actor: actorOf(body) },
          ip,
        );
        return ok({ wake: result });
      }
      if (action === "launch") {
        const updated = await store.requestLaunch(
          assignmentId,
          {
            trigger: "manual",
            by: actorOf(body),
            note: asString(record.note, 300),
          },
          ip,
        );
        return ok({
          assignment: updated,
          launch: updated.launch,
          next: "执行器会在事件流里收到 task.launch，领取后开始新会话。",
        });
      }
      if (action === "approve") {
        const granted = await store.grantApproval(
          assignmentId,
          { note: asString(record.note, 4000), actor: actorOf(body) },
          ip,
        );
        return ok({
          assignment: granted.assignment,
          approvalToken: granted.approvalToken,
          expiresAt: granted.expiresAt,
          next: "执行器会自动取回这个一次性凭证并提交成果。",
        });
      }
      if (action === "recover") {
        const updated = await store.recoverAssignment(
          assignmentId,
          { reason: asString(record.reason, 2000), actor: actorOf(body) },
          ip,
        );
        return ok({ assignment: updated });
      }
      if (action === "review") {
        // A person's bill verdict on one submitted line: 已核 / 有异议 / 撤回（open）.
        const status = asString(record.status, 20).trim();
        const wanted = status === "checked" || status === "disputed" ? status : "open";
        const updated = await store.reviewAssignment(
          assignmentId,
          { status: wanted, note: asString(record.note, 2000), actor: actorOf(body) },
          ip,
        );
        return ok({ assignment: updated, review: updated.review });
      }
    }

    if (path === "/billing" && method === "GET") {
      // The month's statement, from what executors reported. `month` is `YYYY-MM`; absent or
      // malformed, the current one.
      const report = store.billing(req.query.month ?? "", (req.query.executorId ?? "").trim() || null);
      return ok({ ...report });
    }

    if (path === "/activity" && method === "GET") {
      // Chat runs reported by executors: what the company can see between tickets. Newest first;
      // the executor filter is the one the console offers on the page.
      const limit = Math.min(500, Math.max(1, asNumber(Number(req.query.limit ?? "100"), 100)));
      const executorId = (req.query.executorId ?? "").trim() || null;
      const rows = store.activity(executorId, limit).map((item) => ({
        ...item,
        executorName: store.findExecutor(item.executorId)?.name ?? "(已删除)",
      }));
      const today = new Date().toISOString().slice(0, 10);
      const summary = {
        runs: rows.length,
        today: rows.filter((item) => item.endedAt.slice(0, 10) === today).length,
        tokens: rows.reduce((sum, item) => sum + item.usage.tokens, 0),
        tools: rows.reduce((sum, item) => sum + item.toolCallCount, 0),
        failed: rows.filter((item) => item.status !== "succeeded").length,
      };
      return ok({ activity: rows, summary });
    }

    if (path === "/tickets" && method === "GET") {
      const tickets = await store.tickets(true);
      const assigned = new Map(
        store.doc.assignments
          .filter((item) =>
            ["waiting","blocked","starting","awaiting_approval","pending", "claimed", "in_progress", "submitted", "rework"].includes(item.status),
          )
          .map((item) => [item.ticketId, { assignmentId: item.id, executorId: item.executorId, status: item.status }]),
      );
      return ok({
        orgDir: tickets.orgDir,
        error: tickets.error,
        tickets: tickets.tickets.map((ticket) => ({
          ...ticket,
          assignment: assigned.get(ticket.ticketId) ?? null,
        })),
      });
    }

    if (path === "/audit" && method === "GET") {
      const limit = Math.min(500, Math.max(1, asNumber(Number(req.query.limit ?? "120"), 120)));
      const kind = (req.query.kind ?? "").trim();
      const entries = store.doc.audit
        .filter((item) => (kind ? item.kind === kind : true))
        .slice(-limit)
        .reverse();
      return ok({ entries, total: store.doc.audit.length });
    }

    if (path === "/onboarding" && method === "GET") {
      const executorId = (req.query.executorId ?? "").trim();
      const code = (req.query.code ?? "").trim();
      const kindParam = (req.query.kind ?? "").trim();
      const executor = executorId ? store.findExecutor(executorId) : undefined;
      const kind: ExecutorKind = executor
        ? executor.kind
        : (EXECUTOR_KINDS as readonly string[]).includes(kindParam)
          ? (kindParam as ExecutorKind)
          : "custom";
      const onboarding = buildOnboarding({
        baseUrl: server.info.baseUrl ?? `http://127.0.0.1:${store.doc.settings.port}`,
        orgId: store.doc.settings.orgId,
        projectId: store.doc.settings.projectId,
        executorId: executor?.id ?? "(未创建)",
        executorName: executor?.name ?? "新执行器",
        kind,
        dirs: executor?.scopes.dirs ?? store.doc.settings.workspaceRoots,
        enrollmentCode: code.length > 0 ? code : null,
        heartbeatSeconds: store.doc.settings.heartbeatSeconds,
        leaseMinutes: store.doc.settings.leaseMinutes,
      });
      return ok({ onboarding });
    }

    if (path === "/selftest" && method === "POST") {
      const result = await runSelfTest(store, server);
      return ok({ result });
    }

    if (path === "/settings" && (method === "PATCH" || method === "POST")) {
      const record = isRecord(body) ? body : {};
      const previousPort = store.doc.settings.port;
      const settings = await store.updateSettings(record, actorOf(body), ip);
      let restarted = false;
      if (settings.port !== previousPort) {
        await server.restart(settings.port);
        restarted = true;
      }
      return ok({ settings, gateway: server.info, restarted });
    }

    if (path === "/emergency" && method === "POST") {
      const record = isRecord(body) ? body : {};
      const stop = record.stop === true;
      const settings = await store.updateSettings(
        { emergencyStop: stop },
        actorOf(body),
        ip,
      );
      store.audit({
        kind: "settings",
        actor: actorOf(body),
        action: stop ? "emergency_stop.on" : "emergency_stop.off",
        target: "gateway",
        detail: stop ? "外部执行已全部停用" : "外部执行已恢复",
        ip,
      });
      await store.commit();
      return ok({ settings });
    }

    if (path === "/gateway/restart" && method === "POST") {
      await server.restart(store.doc.settings.port);
      return ok({ gateway: server.info });
    }

    if (path === "/backup" && method === "GET") {
      return {
        status: 200,
        body: {
          ok: true,
          exportedAt: nowIso(),
          checksum: sha256(JSON.stringify(store.doc)).slice(0, 12),
          doc: store.doc,
        },
      };
    }

    if (path === "/restore" && method === "POST") {
      const record = isRecord(body) ? body : {};
      const doc = record.doc ?? body;
      await store.restore(doc, actorOf(body), ip);
      return ok({ restored: true });
    }

    if (path === "/onboarding.md" && method === "GET") {
      const executorId = (req.query.executorId ?? "").trim();
      const code = (req.query.code ?? "").trim();
      const executor = executorId ? store.findExecutor(executorId) : undefined;
      const onboarding = buildOnboarding({
        baseUrl: server.info.baseUrl ?? `http://127.0.0.1:${store.doc.settings.port}`,
        orgId: store.doc.settings.orgId,
        projectId: store.doc.settings.projectId,
        executorId: executor?.id ?? "(未创建)",
        executorName: executor?.name ?? "新执行器",
        kind: executor?.kind ?? "custom",
        dirs: executor?.scopes.dirs ?? store.doc.settings.workspaceRoots,
        enrollmentCode: code.length > 0 ? code : null,
        heartbeatSeconds: store.doc.settings.heartbeatSeconds,
        leaseMinutes: store.doc.settings.leaseMinutes,
      });
      const markdown = [
        `# ${executor?.name ?? "外部执行器"} 接入提示词`,
        "",
        onboarding.prompt,
        "",
        "## 命令行示例",
        "",
        ...onboarding.examples.map((example) => `### ${example.label}\n\n\`\`\`${example.language}\n${example.code}\n\`\`\`\n`),
        "## 注意事项",
        "",
        ...onboarding.notes.map((note) => `- ${note}`),
        "",
      ].join("\n");
      return {
        status: 200,
        headers: {
          "content-type": "text/markdown; charset=utf-8",
          "content-disposition": 'attachment; filename="agent-gateway-onboarding.md"',
        },
        body: markdown,
      };
    }

    if (path === "/skill.md" && method === "GET") {
      const executorId = (req.query.executorId ?? "").trim();
      const executor = executorId ? store.findExecutor(executorId) : undefined;
      const onboarding = buildOnboarding({
        baseUrl: server.info.baseUrl ?? `http://127.0.0.1:${store.doc.settings.port}`,
        orgId: store.doc.settings.orgId,
        projectId: store.doc.settings.projectId,
        executorId: executor?.id ?? "(未创建)",
        executorName: executor?.name ?? "新执行器",
        kind: executor?.kind ?? "custom",
        dirs: executor?.scopes.dirs ?? store.doc.settings.workspaceRoots,
        enrollmentCode: null,
        heartbeatSeconds: store.doc.settings.heartbeatSeconds,
        leaseMinutes: store.doc.settings.leaseMinutes,
      });
      return {
        status: 200,
        headers: {
          "content-type": "text/markdown; charset=utf-8",
          "content-disposition": `attachment; filename="SKILL.md"`,
        },
        body: onboarding.skill,
      };
    }

    // ---------------------------------------------------------------- 本机执行器守护
    if (path === "/local-daemons" && method === "GET") {
      return ok({
        available: Boolean(daemons),
        root: daemons ? daemons.root : null,
        daemons: daemons ? daemons.list() : [],
      });
    }

    const daemonAction = /^\/local-daemons\/([a-z0-9_-]{1,40})\/(start|stop|restart)$/.exec(path);
    if (daemonAction && method === "POST") {
      if (!daemons) {
        return {
          status: 503,
          body: { ok: false, error: { code: "daemon_unavailable", message: "本机执行器守护未启用。", hint: null } },
        };
      }
      const [, daemonId, action] = daemonAction;
      let view;
      try {
        view =
          action === "start"
            ? await daemons.start(daemonId)
            : action === "stop"
              ? await daemons.stop(daemonId, { byUser: true })
              : await daemons.restart(daemonId);
      } catch (err) {
        if (err instanceof Error && err.message.startsWith("未知守护")) {
          return {
            status: 404,
            body: { ok: false, error: { code: "unknown_daemon", message: err.message, hint: null } },
          };
        }
        throw err;
      }
      store.audit({
        kind: "daemon",
        actor: actorOf(body),
        action: `daemon.${action}`,
        target: daemonId,
        detail: `${view.label} · ${view.state}${view.pid !== null ? ` · pid ${view.pid}` : ""}`,
        ip,
      });
      await store.commit();
      return ok({ daemon: view, daemons: daemons.list() });
    }

    if (path === "/health" && method === "GET") {
      return ok({ at: nowIso() });
    }

    return {
      status: 404,
      body: { ok: false, error: { code: "not_found", message: `没有这个接口：${method} ${path}` } },
    };
  } catch (err) {
    if (!(err instanceof GatewayError)) store.log(`[agent-gateway] console error: ${String(err)}`);
    return errorResponse(err);
  }
}
