/**
 * The executor protocol: a loopback-only listener that external agents (WorkBuddy, Codex,
 * Claude Code, …) speak to with their own bearer tokens.
 *
 * It is deliberately NOT the PenguinHarness HTTP API: an executor never holds a Project token.
 * The listener answers on 127.0.0.1 only, checks a per-executor credential for every call,
 * rate-limits per executor, and exposes nothing but that executor's own assigned work.
 */
import http from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { GatewayError,sha256 } from "./store.js";
import type { GatewayStore } from "./store.js";
import { asNumber, asString, asStringArray, nowIso } from "./store.js";
import type { ActivityStatus, Executor } from "./types.js";
import { ACTIVITY_STATUSES, RUN_MODES } from "./types.js";
import { serveMcp } from "./mcp.js";

export const PROTOCOL_VERSION = "1.4";

const MAX_BODY = 1_000_000;
const RATE_WINDOW_MS = 60_000;
const RATE_LIMIT = 240;

export interface GatewayServerInfo {
  running: boolean;
  port: number | null;
  baseUrl: string | null;
  error: string | null;
  startedAt: string | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function sendJson(res: ServerResponse, status: number, body: unknown, extra?: Record<string, string>): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    ...(extra ?? {}),
  });
  res.end(payload);
}

function ok(body: Record<string, unknown>): { status: number; body: unknown } {
  return {
    status: 200,
    body: { ok: true, data: body, meta: { serverTime: nowIso(), protocol: PROTOCOL_VERSION } },
  };
}

function fail(err: GatewayError): { status: number; body: unknown } {
  return {
    status: err.status,
    body: {
      ok: false,
      error: {
        code: err.code,
        message: err.messageZh,
        messageZh: err.messageZh,
        ...(err.hint ? { hint: err.hint } : {}),
      },
      meta: { serverTime: nowIso(), protocol: PROTOCOL_VERSION },
    },
  };
}

function readBody(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on("data", (chunk: Buffer) => {
      total += chunk.length;
      if (total > MAX_BODY) {
        reject(new GatewayError(413, "body_too_large", "请求体过大（上限 1MB）。"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

export class GatewayServer {
  info: GatewayServerInfo = { running: false, port: null, baseUrl: null, error: null, startedAt: null };
  private server: http.Server | null = null;
  private windows = new Map<string, number[]>();

  constructor(
    private readonly store: GatewayStore,
    private readonly dataDirLabel: () => string,
  ) {}

  get port(): number | null {
    return this.info.port;
  }

  async start(preferredPort: number): Promise<void> {
    if (this.server) return;
    let lastError: string | null = null;
    for (let attempt = 0; attempt < 12; attempt += 1) {
      const port = preferredPort + attempt;
      try {
        this.server = await this.listen(port);
        this.info = {
          running: true,
          port,
          baseUrl: `http://127.0.0.1:${port}`,
          error: port === preferredPort ? null : `端口 ${preferredPort} 被占用，已改用 ${port}`,
          startedAt: nowIso(),
        };
        return;
      } catch (err) {
        lastError = err instanceof Error ? err.message : String(err);
        this.info = {
          running: false,
          port: null,
          baseUrl: null,
          error: `监听 127.0.0.1:${port} 失败：${lastError}`,
          startedAt: null,
        };
      }
    }
    this.info = { running: false, port: null, baseUrl: null, error: lastError, startedAt: null };
  }

  private listen(port: number): Promise<http.Server> {
    return new Promise((resolve, reject) => {
      const server = http.createServer((req, res) => {
        void this.dispatch(req, res).catch((err: unknown) => {
          const wrapped =
            err instanceof GatewayError
              ? err
              : new GatewayError(500, "internal_error", "网关内部错误，请查看服务日志。");
          if (!(err instanceof GatewayError)) {
            this.store.log(`[agent-gateway] ${String(err)}`);
          }
          sendJson(res, wrapped.status, fail(wrapped).body);
        });
      });
      server.keepAliveTimeout = 15_000;
      server.on("error", (err: NodeJS.ErrnoException) => {
        server.close();
        reject(err);
      });
      server.listen(port, "127.0.0.1", () => resolve(server));
    });
  }

  async stop(): Promise<void> {
    const server = this.server;
    this.server = null;
    this.info = { running: false, port: null, baseUrl: null, error: null, startedAt: null };
    if (!server) return;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  /** Restarts on a new port when the console changes it. */
  async restart(port: number): Promise<void> {
    await this.stop();
    await this.start(port);
  }

  private clientIp(req: IncomingMessage): string {
    const address = req.socket.remoteAddress ?? "";
    return address.replace(/^::ffff:/, "");
  }

  private rateLimited(key: string): boolean {
    const now = Date.now();
    const window = (this.windows.get(key) ?? []).filter((at) => now - at < RATE_WINDOW_MS);
    if (window.length >= RATE_LIMIT) {
      this.windows.set(key, window);
      return true;
    }
    window.push(now);
    this.windows.set(key, window);
    if (this.windows.size > 500) {
      for (const [oldKey, stamps] of this.windows) {
        if (stamps.every((at) => now - at > RATE_WINDOW_MS)) this.windows.delete(oldKey);
      }
    }
    return false;
  }

  private bearer(req: IncomingMessage): string | null {
    const header = req.headers.authorization;
    if (typeof header !== "string") return null;
    const match = /^Bearer\s+(.+)$/i.exec(header.trim());
    return match ? (match[1] as string).trim() : null;
  }

  private async dispatch(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", `http://127.0.0.1:${this.info.port ?? 0}`);
    const pathName = url.pathname.replace(/\/+$/, "") || "/";
    const method = (req.method ?? "GET").toUpperCase();
    const ip = this.clientIp(req);

    if (method === "OPTIONS") {
      res.writeHead(204, {
        "access-control-allow-methods": "GET,POST,OPTIONS",
        "access-control-allow-headers": "authorization,content-type,idempotency-key",
      });
      res.end();
      return;
    }

    // Unauthenticated surfaces: a health probe and the protocol index.
    if (pathName === "/health" || pathName === "/v1/health") {
      sendJson(res, 200, {
        ok: true,
        data: {
          app: "agent-gateway",
          protocol: PROTOCOL_VERSION,
          status: this.store.doc.settings.emergencyStop ? "stopped" : "running",
          events: { longPoll: true, sse: true, cursor: this.store.eventCursor() },
          mcp: { endpoint: "/mcp", transport: "streamable-http" },
          runModes: RUN_MODES,
          serverTime: nowIso(),
        },
      });
      return;
    }
    if (pathName === "/" || pathName === "/v1") {
      sendJson(res, 200, {
        ok: true,
        data: {
          app: "agent-gateway",
          protocol: PROTOCOL_VERSION,
          auth: "Authorization: Bearer <executor token>; register with an enrollment code",
          mcp: "POST /mcp — JSON-RPC 2.0 (Streamable HTTP), Authorization: Bearer <ingress token>",
          runModes: RUN_MODES,
          events: {
            longPoll: "GET /v1/events?since=<cursor>&wait=<seconds>",
            sse: "GET /v1/events/stream?since=<cursor>",
          },
          endpoints: [
            "POST /v1/register",
            "POST /v1/heartbeat",
            "POST /v1/capabilities",
            "GET /v1/events",
            "GET /v1/events/stream",
            "GET /v1/tasks",
            "GET /v1/tasks/:id",
            "POST /v1/tasks/:id/claim",
            "POST /v1/tasks/:id/lease",
            "POST /v1/tasks/:id/collaborate",
            "POST /v1/tasks/:id/session",
            "POST /v1/tasks/:id/progress",
            "POST /v1/tasks/:id/approval",
            "GET /v1/tasks/:id/approval",
            "POST /v1/tasks/:id/result",
            "POST /v1/tasks/:id/failure",
            "GET /v1/tasks/:id/feedback",
            "POST /v1/usage",
            "POST /v1/activity",
            "GET /v1/work", "POST /v1/work",
            "GET /v1/billing",
            "GET /v1/me", "GET /v1/company/card", "POST /v1/company/requests",
            "POST /mcp (ingress token)",
          ],
        },
      });
      return;
    }

    // The management MCP surface is the company's front door, not an executor: an ingress token
    // (read/write scope) guards it, and it is not cut off by the executor emergency stop.
    if (pathName === "/mcp") {
      await serveMcp(req, res, {
        store: this.store,
        method,
        ip,
        bearer: this.bearer(req),
        readBody,
      });
      return;
    }

    if (this.store.doc.settings.emergencyStop) {
      sendJson(res, 503, fail(new GatewayError(503, "emergency_stop", "公司已紧急停用外部执行。")).body);
      return;
    }

    const token = this.bearer(req);
    const rateKey = token ? `t:${token.slice(0, 24)}` : `ip:${ip}`;
    if (this.rateLimited(rateKey)) {
      sendJson(
        res,
        429,
        fail(new GatewayError(429, "rate_limited", "请求过于频繁，请降低心跳/轮询频率。")).body,
        { "retry-after": "30" },
      );
      return;
    }

    const bytes = await readBody(req);
    let body: Record<string, unknown> = {};
    if (bytes.length > 0) {
      try {
        const parsed: unknown = JSON.parse(bytes.toString("utf8"));
        body = isRecord(parsed) ? parsed : {};
      } catch {
        sendJson(res, 400, fail(new GatewayError(400, "bad_json", "请求体不是合法 JSON。")).body);
        return;
      }
    }

    const idempotencyKeyHeader = req.headers["idempotency-key"];
    const idempotencyKey =
      typeof idempotencyKeyHeader === "string" && idempotencyKeyHeader.trim().length > 0
        ? `k:${idempotencyKeyHeader.trim()}`
        : typeof body.idempotencyKey === "string" && body.idempotencyKey.trim().length > 0
          ? `k:${body.idempotencyKey.trim()}`
          : null;

    // Registration is the one call authenticated by an enrollment code, not a token.
    if (pathName === "/v1/register" && method === "POST") {
      const result = await this.store.idempotent(idempotencyKey?"register:"+sha256(String(body.enrollmentCode))+":"+idempotencyKey:null, async () => {
        const registered = await this.store.register(
          {
            code: asString(body.enrollmentCode, 200),
            device: asString(body.device, 80),
            capabilities: asStringArray(body.capabilities, 16, 40),
            version: asString(body.version, 40),
          },
          ip,
        );
        return ok({ ...registered, protocol: PROTOCOL_VERSION });
      });
      sendJson(res, result.status, { ...(result.body as object), replayed: result.replayed });
      return;
    }

    if (!token) {
      this.store.audit({ kind: "auth", actor: "anonymous", action: "auth.missing", target: pathName, ip });
      sendJson(res, 401, fail(new GatewayError(401, "missing_token", "缺少 Authorization: Bearer 令牌。")).body);
      return;
    }

    const company=this.store.company;
    if(company && ((pathName==="/v1/company/card" && method==="GET")||(pathName==="/v1/company/requests" && method==="POST"))){
      try {
        const viewer=company.identity(token);
        const data=await company.handle(viewer,token,method==="POST"?body:undefined);
        sendJson(res,200,ok(data).body,{"cache-control":"no-store"});
      } catch(e){
        const err=e instanceof GatewayError?e:new GatewayError(503,"unavailable","公司卡暂不可用");
        sendJson(res,err.status,fail(err).body);
      }
      return;
    }
    let executor: Executor;
    try {
      executor = this.store.authenticateToken(token);
    } catch (err) {
      const wrapped = err instanceof GatewayError ? err : new GatewayError(401, "invalid_token", "令牌无效。");
      this.store.audit({ kind: "auth", actor: "unknown", action: "auth.rejected", target: pathName, detail: wrapped.code, ip });
      sendJson(res, wrapped.status, fail(wrapped).body);
      return;
    }

    // The event stream writes to the socket itself, so it never goes through the JSON envelope.
    if (pathName === "/v1/events/stream" && method === "GET") {
      await this.streamEvents(res, executor, url.searchParams);
      return;
    }

    const result = await this.store.idempotent(idempotencyKey && method!=="GET"?sha256(token)+":"+method+":"+pathName+":"+idempotencyKey:null, () =>
      this.route(method, pathName, body, executor, ip, url.searchParams),
    );
    sendJson(res, result.status, { ...(result.body as object), replayed: result.replayed });
  }

  /**
   * Server-sent events for the same feed the long-poll reads: `event: task.assigned` plus the
   * JSON record. A launcher that prefers a push loop can hold one connection; the long-poll
   * needs nothing but a timer. Both end with a cursor the client sends back as `?since=`.
   */
  private async streamEvents(
    res: ServerResponse,
    executor: Executor,
    query: URLSearchParams,
  ): Promise<void> {
    res.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-store",
      connection: "keep-alive",
      "x-accel-buffering": "no",
    });
    let closed = false;
    let since = Math.max(0, Math.floor(asNumber(Number(query.get("since") ?? "0"), 0)));
    const ping = setInterval(() => {
      if (!closed) res.write(`: ping ${nowIso()}\n\n`);
    }, 20_000);
    res.on("close", () => {
      closed = true;
      clearInterval(ping);
    });
    res.write(`: connected ${nowIso()} · cursor ${since}\n\n`);
    const deadline = Date.now() + 10 * 60_000;
    try {
      while (!closed && Date.now() < deadline) {
        if (this.store.doc.settings.emergencyStop || executor.status !== "active") break;
        const events = this.store.eventsSince(since, executor.id);
        if (events.length > 0) {
          for (const event of events) {
            since = event.seq;
            res.write(`id: ${event.seq}\nevent: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
          }
          continue;
        }
        await this.store.waitForEvents(since, executor.id, 15_000);
      }
    } finally {
      clearInterval(ping);
      if (!closed) res.end();
    }
  }

  private async route(
    method: string,
    pathName: string,
    body: Record<string, unknown>,
    executor: Executor,
    ip: string,
    query: URLSearchParams,
  ): Promise<{ status: number; body: unknown }> {
    try {
      if (pathName === "/v1/me" && method === "GET") {
        return ok({
          executor: {
            id: executor.id,
            name: executor.name,
            kind: executor.kind,
            device: executor.device,
            capabilities: executor.capabilities,
            scopes: executor.scopes,
            status: executor.status,
            runtime: executor.runtime,
          },
          limits: {
            heartbeatSeconds: this.store.doc.settings.heartbeatSeconds,
            leaseMinutes: this.store.doc.settings.leaseMinutes,
            maxConcurrent: this.store.executorConcurrencyLimit(executor),
            approvalTimeoutMinutes: this.store.doc.settings.approvalTimeoutMinutes,
          },
          events: {
            longPoll: "/v1/events",
            sse: "/v1/events/stream",
            cursor: this.store.eventCursor(),
            waitSeconds: executor.runtime.eventWaitSeconds,
          },
        });
      }

      if (pathName === "/v1/heartbeat" && method === "POST") {
        const beat = await this.store.heartbeat(executor, {
          state: asString(body.state, 40),
          version: asString(body.version, 40),
          ip,
        });
        return ok({
          ...beat,
          heartbeatSeconds: this.store.doc.settings.heartbeatSeconds,
          runtime: executor.runtime,
          serverTime: nowIso(),
        });
      }

      // The task feed: hold the connection until there is something for this executor, or the
      // wait runs out. This is what lets a daemon start a session the moment work is assigned.
      if (pathName === "/v1/events" && method === "GET") {
        await this.store.tick("gateway");
        const since = Math.max(0, Math.floor(asNumber(Number(query.get("since") ?? "0"), 0)));
        const requested = query.get("wait");
        const waitSeconds = Math.min(
          55,
          Math.max(
            0,
            requested === null
              ? executor.runtime.eventWaitSeconds
              : asNumber(Number(requested), executor.runtime.eventWaitSeconds),
          ),
        );
        const startedAt = Date.now();
        let events = this.store.eventsSince(since, executor.id);
        if (events.length === 0 && waitSeconds > 0) {
          events = await this.store.waitForEvents(since, executor.id, waitSeconds * 1000);
        }
        return ok({
          cursor: this.store.eventCursor(),
          since,
          waitedMs: Date.now() - startedAt,
          events,
          runtime: executor.runtime,
        });
      }

      if (pathName === "/v1/capabilities" && method === "POST") {
        const updated = await this.store.updateExecutor(
          executor.id,
          { capabilities: asStringArray(body.capabilities, 16, 40) },
          executor.id,
          ip,
        );
        return ok({ capabilities: updated.capabilities });
      }

      if (pathName === "/v1/tasks" && method === "GET") {
        const tickets = await this.store.tickets();
        const list = this.store.doc.assignments
          .filter((item) => item.executorId === executor.id)
          .filter((item) =>
            [
              "pending",
              "starting",
              "rework",
              "claimed",
              "in_progress",
              "awaiting_approval",
              "waiting",
              "blocked",
              "submitted",
            ].includes(item.status),
          )
          .map((item) => {
            const ticket = tickets.tickets.find((t) => t.ticketId === item.ticketId);
            return {
              assignmentId: item.id,
              ticketId: item.ticketId,
              title: item.title,
              status: item.status,
              version: item.version,
              priority: item.priority,
              externalRunId: item.currentRunId,
              attempt: item.attempt,
              due: ticket?.due ?? null,
              ticketStatus: ticket?.status ?? null,
              leaseUntil: item.leaseUntil,
              expiresAt: item.expiresAt,
              launch: item.launch
                ? { id: item.launch.id, at: item.launch.at, trigger: item.launch.trigger, ackBy: item.launch.ackBy }
                : null,
              approval: item.approval
                ? {
                    granted: Boolean(item.approval.grantedAt),
                    deadlineAt: item.approval.deadlineAt,
                    requestedAt: item.approval.requestedAt,
                  }
                : null,
              dependencies: item.dependencies ?? [],
              routing: item.routing ?? null,
              resumeSessionId: executor.runtime.resumeSession ? item.lastExternalSessionId : null,
            };
          });
        return ok({
          tasks: list,
          cursor: this.store.eventCursor(),
          runtime: executor.runtime,
        });
      }

      // The executor's own month: what it reported, line by line — the statement it is settled
      // against, so it can hand the company an invoice for exactly these rows.
      if (pathName === "/v1/billing" && method === "GET") {
        const report = this.store.billing(asString(query.get("month") ?? "", 7), executor.id);
        return ok({
          month: report.month,
          generatedAt: report.generatedAt,
          totals: report.totals,
          lines: report.groups.flatMap((group) => group.rows),
          note: "自报口径：数字由执行器在提交成果时随 usage 报来，公司按账单核对，不是平台的模型计费记录。",
        });
      }

      const taskMatch =
        /^\/v1\/tasks\/([A-Za-z0-9_-]{2,40})(?:\/(claim|lease|collaborate|session|progress|approval|result|failure|feedback|usage))?$/.exec(
          pathName,
        );
      if (taskMatch) {
        const assignmentId = taskMatch[1] as string;
        const action = taskMatch[2] ?? null;
        return await this.routeTask(method, assignmentId, action, body, executor, ip, query);
      }

      // A chat turn the executor answered outside the task flow. This is the company's window
      // into what a runtime did between tasks: tools used, tokens spent, how it ended. It is
      // idempotent on the runtime's own runId and never touches assignments or the bill.
      if (pathName === "/v1/activity" && method === "POST") {
        const runId = asString(body.runId, 64).trim();
        if (!runId) throw new GatewayError(400, "run_required", "缺少 runId。");
        const statusRaw = asString(body.status, 20);
        const status = (ACTIVITY_STATUSES as readonly string[]).includes(statusRaw)
          ? (statusRaw as ActivityStatus)
          : "succeeded";
        const usageRaw = isRecord(body.usage) ? body.usage : {};
        const usage = {
          minutes: Math.max(0, asNumber(usageRaw.minutes, 0)),
          costUsd: Math.max(0, asNumber(usageRaw.costUsd, 0)),
          tokens: Math.max(0, asNumber(usageRaw.tokens, 0)),
        };
        const toolCalls = Array.isArray(body.toolCalls)
          ? body.toolCalls
              .filter(isRecord)
              .map((call) => ({ name: asString(call.name, 80), detail: asString(call.detail, 200) }))
              .filter((call) => call.name.length > 0)
              .slice(0, 40)
          : [];
        const { record, created } = await this.store.recordActivity(executor, {
          id: runId,
          sessionKey: asString(body.sessionKey, 80),
          startedAt: asString(body.startedAt, 40),
          endedAt: asString(body.endedAt, 40),
          status,
          model: asString(body.model, 80),
          usage,
          toolCalls,
          toolCallCount: Math.max(toolCalls.length, Math.floor(asNumber(body.toolCallCount, toolCalls.length))),
          permissionDenials: Math.max(0, Math.floor(asNumber(body.permissionDenials, 0))),
          summary: asString(body.summary, 2000),
          error: asString(body.error, 2000) || null,
          ...(typeof body.meaningful === "boolean" ? { meaningful: body.meaningful } : {}),
        });
        // 「A＋过滤条件」: wake the CEO for a newly recorded run the executor marked meaningful
        // (real work or a substantive answer — never small talk). A replayed runId is not
        // `created`, so a retried report can never wake the CEO twice.
        if (created && record.meaningful === true && this.store.doc.settings.ceoNotifyEnabled) {
          void this.store
            .wakeCeoForActivity(record, executor.id, ip)
            .then((wake) => {
              if (!wake.woken && wake.skipped) {
                this.store.log(`[agent-gateway] activity ${record.id} did not wake CEO: ${wake.skipped}`);
              }
            })
            .catch((err: unknown) => this.store.log(`[agent-gateway] activity notify failed: ${String(err)}`));
        }
        return ok({ activity: record });
      }

      // What this entry is working on, shared with every other entry of the company.
      if (pathName === "/v1/work" && this.store.work) {
        if (method === "GET") return ok(await this.store.work.forEntry(executor, this.store.company?.isLead("expert:" + executor.id) ?? false));
        if (method === "POST") return ok(await this.store.work.report(executor, body));
      }

      if (pathName === "/v1/usage" && method === "POST") {
        const assignmentId = asString(body.assignmentId, 40);
        if (!assignmentId) throw new GatewayError(400, "assignment_required", "缺少 assignmentId。");
        const assignment = this.store.doc.assignments.find(
          (item) => item.id === assignmentId && item.executorId === executor.id,
        );
        if (!assignment) throw new GatewayError(404, "assignment_not_found", "没有这个任务，或它不属于你。");
        const minutes = Math.max(0, asNumber(body.minutes, 0));
        const costUsd = Math.max(0, asNumber(body.costUsd, 0));
        const tokens = Math.max(0, asNumber(body.tokens, 0));
        const usage = await this.store.withLock(async () => {
          const run = this.store.doc.runs.find((item) => item.id === assignment.lastRunId);
          if (!run) throw new GatewayError(409, "no_run", "该任务还没有执行记录。");
          run.usage = {
            minutes: run.usage.minutes + minutes,
            costUsd: Math.round((run.usage.costUsd + costUsd) * 10000) / 10000,
            tokens: run.usage.tokens + tokens,
          };
          run.lastSeenAt = nowIso();
          this.store.audit({
            kind: "assignment",
            actor: executor.id,
            action: "usage.reported",
            target: assignment.id,
            detail: `${minutes} 分钟 · $${costUsd} · ${tokens} tokens`,
            ip,
          });
          await this.store.commit();
          return run.usage;
        });
        return ok({ usage });
      }

      throw new GatewayError(404, "not_found", `没有这个接口：${method} ${pathName}`);
    } catch (err) {
      if (err instanceof GatewayError) return fail(err);
      this.store.log(`[agent-gateway] ${String(err)}`);
      return fail(new GatewayError(500, "internal_error", "网关内部错误，请查看服务日志。"));
    }
  }

  private async routeTask(
    method: string,
    assignmentId: string,
    action: string | null,
    body: Record<string, unknown>,
    executor: Executor,
    ip: string,
    query: URLSearchParams,
  ): Promise<{ status: number; body: unknown }> {
    const owned = this.store.doc.assignments.find(
      (item) => item.id === assignmentId && item.executorId === executor.id,
    );

    if (action === null && method === "GET") {
      if (!owned) throw new GatewayError(404, "assignment_not_found", "没有这个任务，或它不属于你。");
      const ticket = await this.store.ticket(owned.ticketId);
      const run = this.store.doc.runs.find((item) => item.id === owned.currentRunId) ?? null;
      return ok({
        assignment: owned,
        run: run
          ? {
              id: run.id,
              status: run.status,
              startedAt: run.startedAt,
              trigger: run.trigger,
              externalSessionId: run.externalSessionId,
              resumedFromSessionId: run.resumedFromSessionId,
            }
          : null,
        approval: this.store.approvalState(owned),
        ticket: ticket
          ? {
              ticketId: ticket.ticketId,
              title: ticket.title,
              status: ticket.status,
              priority: ticket.priority,
              due: ticket.due,
              goal: ticket.goal,
              acceptanceCriteria: ticket.acceptance,
              progress: ticket.progress,
            }
          : null,
      });
    }

    if (action === "claim" && method === "POST") {
      const expectedVersionRaw = body.expectedVersion;
      const expectedVersion =
        typeof expectedVersionRaw === "number" && Number.isFinite(expectedVersionRaw)
          ? Math.floor(expectedVersionRaw)
          : null;
      const claimed = await this.store.claim(executor, assignmentId, expectedVersion, ip, {
        externalSessionId: asString(body.externalSessionId, 200) || null,
        externalRunId: asString(body.externalRunId, 40) || null,
        trigger: asString(body.trigger, 20) || null,
      });
      const artifactDir = await this.store.ensureArtifactDir(executor.id, claimed.assignment.id);
      return ok({
        assignmentId: claimed.assignment.id,
        version: claimed.assignment.version,
        attempt: claimed.assignment.attempt,
        externalRunId: claimed.run.id,
        idempotentReplay: claimed.idempotent,
        externalSessionId: claimed.run.externalSessionId,
        resumeSessionId: executor.runtime.resumeSession
          ? claimed.assignment.lastExternalSessionId
          : null,
        ticket: {
          ticketId: claimed.ticket.ticketId,
          title: claimed.ticket.title,
          status: claimed.ticket.status,
          priority: claimed.ticket.priority,
          due: claimed.ticket.due,
          goal: claimed.ticket.goal,
          acceptanceCriteria: claimed.ticket.acceptance,
          progressFromCompany: claimed.ticket.progress,
        },
        feedback: claimed.assignment.feedback,
        canRequestHelp: executor.kind==="codex" && !claimed.assignment.parentAssignmentId && !claimed.assignment.collaboration,
        dependencies: claimed.assignment.dependencies ?? [],
        routing: claimed.assignment.routing ?? null,
        collaboration: claimed.assignment.collaboration?.outcome ? {
          checkpoint:claimed.assignment.collaboration.checkpoint, outcome:claimed.assignment.collaboration.outcome
        } : null,
        lease: {
          until: claimed.assignment.leaseUntil,
          minutes: this.store.doc.settings.leaseMinutes,
          renewBy: "POST /v1/tasks/:id/lease or /v1/heartbeat",
        },
        workspace: {
          artifactDir,
          readRoots: executor.scopes.dirs,
          rule: "只在本执行器授权目录内读写；交付物路径必须落在 artifactDir 或授权目录内。",
        },
        deadline: claimed.assignment.expiresAt,
        approvalRequired: executor.runtime.approvalRequired,
      });
    }

    if (!owned) throw new GatewayError(404, "assignment_not_found", "没有这个任务，或它不属于你。");

    if (action === "collaborate" && method === "POST") {
      return ok(await this.store.requestHelp(executor,assignmentId,body,ip));
    }

    if (action === "lease" && method === "POST") {
      const renewed = await this.store.renewLease(executor, assignmentId, ip);
      return ok({ ...renewed, minutes: this.store.doc.settings.leaseMinutes });
    }

    if (action === "session" && method === "POST") {
      const bound = await this.store.bindSession(
        executor,
        assignmentId,
        {
          externalSessionId: asString(body.externalSessionId, 200),
          note: asString(body.note, 300),
        },
        ip,
      );
      return ok({
        assignmentId: bound.assignment.id,
        externalRunId: bound.run.id,
        externalSessionId: bound.run.externalSessionId,
        resumedFromSessionId: bound.run.resumedFromSessionId,
        runStatus: bound.run.status,
      });
    }

    if (action === "approval" && method === "POST") {
      const updated = await this.store.requestApproval(
        executor,
        assignmentId,
        {
          expectedVersion: typeof body.expectedVersion==="number" ? body.expectedVersion : undefined,
          externalRunId: asString(body.externalRunId,40) || undefined, reason: asString(body.reason, 4000),
          summary: asString(body.summary, 4000),
        },
        ip,
      );
      return ok({
        assignmentId: updated.id,
        status: updated.status,
        version: updated.version,
        lease: null,
        approval: this.store.approvalState(updated),
        next: "等公司批准；用 GET /v1/tasks/:id/approval?wait=25 取结果与一次性 approvalToken。",
      });
    }

    if (action === "approval" && method === "GET") {
      const requested = query.get("wait");
      const waitSeconds = Math.min(55, Math.max(0, asNumber(Number(requested ?? "0"), 0)));
      if (waitSeconds > 0 && !this.store.approvalState(owned).granted) {
        // Poll for the human's answer without holding the caller's loop busy.
        const deadline = Date.now() + waitSeconds * 1000;
        while (Date.now() < deadline) {
          if (this.store.approvalState(owned).granted) break;
          if (owned.status !== "awaiting_approval" && owned.status !== "in_progress") break;
          await this.store.waitForEvents(this.store.eventCursor(), null, 1000);
        }
      }
      return ok({
        assignmentId: owned.id,
        ...this.store.approvalState(owned),
        submitWith: { expectedVersion: owned.version, approvalToken: "……" },
      });
    }

    if (action === "feedback" && method === "GET") {
      const ticket = await this.store.ticket(owned.ticketId);
      return ok({
        assignmentId: owned.id,
        status: owned.status,
        feedback: owned.feedback,
        result: owned.result,
        approval: this.store.approvalState(owned),
        ticketStatus: ticket?.status ?? null,
        ticketResult: ticket?.result ?? "",
      });
    }

    if (action === "progress" && method === "POST") {
      const updated = await this.store.reportProgress(
        executor,
        assignmentId,
        {
          text: asString(body.text, 4000),
          percent:
            typeof body.percent === "number" && Number.isFinite(body.percent)
              ? Math.min(100, Math.max(0, body.percent))
              : null,
        },
        ip,
      );
      return ok({ assignmentId: updated.id, status: updated.status, version: updated.version, leaseUntil: updated.leaseUntil });
    }

    if (action === "result" && method === "POST") {
      const usageRaw = isRecord(body.usage) ? body.usage : {};
      const artifacts = Array.isArray(body.artifacts)
        ? body.artifacts
            .filter(isRecord)
            .map((item) => ({ path: asString(item.path, 600), note: asString(item.note, 300) }))
            .filter((item) => item.path.length > 0)
        : [];
      const expectedVersionRaw = body.expectedVersion;
      const updated = await this.store.submitResult(
        executor,
        assignmentId,
        {
          summary: asString(body.summary, 20000),
          artifacts,
          links: asStringArray(body.links, 12, 600),
          usage: {
            minutes: Math.max(0, asNumber(usageRaw.minutes, 0)),
            costUsd: Math.max(0, asNumber(usageRaw.costUsd, 0)),
            tokens: Math.max(0, asNumber(usageRaw.tokens, 0)),
          },
          // Reported means "the executor said what this run used": either real numbers, or an
          // explicit `reported: true` for a session that genuinely ran on nothing. Omitted, the
          // line still lands but the bill marks it 未报用量.
          usageReported:
            usageRaw.reported === true ||
            Math.max(0, asNumber(usageRaw.minutes, 0)) > 0 ||
            Math.max(0, asNumber(usageRaw.costUsd, 0)) > 0 ||
            Math.max(0, asNumber(usageRaw.tokens, 0)) > 0,
          expectedVersion:
            typeof expectedVersionRaw === "number" && Number.isFinite(expectedVersionRaw)
              ? Math.floor(expectedVersionRaw)
              : null,
          approvalToken: asString(body.approvalToken, 200) || null,
        },
        ip,
      );
      if (this.store.doc.settings.ceoNotifyEnabled) {
        void this.store
          .wakeCeo({ assignmentId: updated.id, reason: "submitted", actor: executor.id }, ip)
          .catch((err: unknown) => this.store.log(`[agent-gateway] notify failed: ${String(err)}`));
      }
      return ok({
        assignmentId: updated.id,
        status: updated.status,
        version: updated.version,
        next: "等待公司验收；用 GET /v1/tasks/:id/feedback 取回验收或返工意见。",
      });
    }

    if (action === "failure" && method === "POST") {
      const updated = await this.store.reportFailure(
        executor,
        assignmentId,
        { expectedVersion: typeof body.expectedVersion==="number" ? body.expectedVersion : undefined,
          externalRunId: asString(body.externalRunId,40) || undefined, reason: asString(body.reason, 2000) },
        ip,
      );
      return ok({ assignmentId: updated.id, status: updated.status, version: updated.version });
    }

    throw new GatewayError(404, "not_found", `没有这个接口：${method} /v1/tasks/${assignmentId}/${action ?? ""}`);
  }

  /** The console's own health probe of the loopback listener. */
  async probe(): Promise<{ reachable: boolean; status: number | null; detail: string }> {
    if (!this.info.running || this.info.port === null) {
      return { reachable: false, status: null, detail: this.info.error ?? "监听未启动" };
    }
    return new Promise((resolve) => {
      const req = http.request(
        {
          host: "127.0.0.1",
          port: this.info.port,
          path: "/health",
          method: "GET",
          timeout: 3000,
        },
        (res) => {
          res.resume();
          resolve({
            reachable: res.statusCode === 200,
            status: res.statusCode ?? null,
            detail: `127.0.0.1:${this.info.port} · HTTP ${res.statusCode ?? "?"}`,
          });
        },
      );
      req.on("timeout", () => {
        req.destroy();
        resolve({ reachable: false, status: null, detail: "探测超时" });
      });
      req.on("error", (err: Error) => resolve({ reachable: false, status: null, detail: err.message }));
      req.end();
    });
  }

  get label(): string {
    return this.dataDirLabel();
  }

  get protocol(): string {
    return PROTOCOL_VERSION;
  }
}
