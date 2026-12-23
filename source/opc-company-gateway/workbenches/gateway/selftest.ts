/**
 * The connection self-test: it does what a real executor does — trades an enrollment code for
 * a token, heartbeats, lists its tasks, gets refused without a token, cannot touch somebody
 * else's assignment, and stops working once revoked — and reports each step.
 *
 * Nothing here is simulated: every step is an HTTP call to the same loopback listener external
 * agents will use.
 */
import http from "node:http";
import type { GatewayStore } from "./store.js";
import type { GatewayServer } from "./server.js";

export interface SelfTestStep {
  step: string;
  ok: boolean;
  detail: string;
  ms: number;
  skipped?: boolean;
}

export interface SelfTestResult {
  ranAt: string;
  durationMs: number;
  ok: boolean;
  steps: SelfTestStep[];
}

interface HttpResult {
  status: number;
  json: Record<string, unknown> | null;
}

function call(
  port: number,
  method: string,
  path: string,
  token: string | null,
  body?: unknown,
): Promise<HttpResult> {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? null : Buffer.from(JSON.stringify(body), "utf8");
    const req = http.request(
      {
        host: "127.0.0.1",
        port,
        path,
        method,
        timeout: 5000,
        headers: {
          ...(payload ? { "content-type": "application/json", "content-length": String(payload.length) } : {}),
          ...(token ? { authorization: `Bearer ${token}` } : {}),
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          let json: Record<string, unknown> | null = null;
          try {
            const parsed: unknown = JSON.parse(text);
            json = typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>) : null;
          } catch {
            json = null;
          }
          resolve({ status: res.statusCode ?? 0, json });
        });
      },
    );
    req.on("timeout", () => {
      req.destroy(new Error("timeout"));
    });
    req.on("error", reject);
    if (payload) req.write(payload);
    req.end();
  });
}

function dataOf(json: Record<string, unknown> | null): Record<string, unknown> {
  const data = json?.data;
  return typeof data === "object" && data !== null ? (data as Record<string, unknown>) : {};
}

export async function runSelfTest(store: GatewayStore, server: GatewayServer): Promise<SelfTestResult> {
  const started = Date.now();
  const steps: SelfTestStep[] = [];
  const push = (step: string, ok: boolean, detail: string, ms: number, skipped = false): void => {
    steps.push({ step, ok, detail, ms, ...(skipped ? { skipped } : {}) });
  };

  const probe = await server.probe();
  push("网关监听可达", probe.reachable, probe.detail, Date.now() - started);
  const port = server.info.port;
  if (!probe.reachable || port === null) {
    return { ranAt: new Date().toISOString(), durationMs: Date.now() - started, ok: false, steps };
  }

  const name = `连接自检-${Date.now().toString(36)}`;
  let executorId: string | null = null;
  try {
    let mark = Date.now();
    const created = await store.createExecutor(
      {
        name,
        kind: "custom",
        device: "selftest",
        capabilities: ["selftest"],
        dirs: [...store.doc.settings.workspaceRoots],
        note: "由连接自检自动创建，结束后删除",
        actor: "selftest",
      },
      "127.0.0.1",
    );
    executorId = created.executor.id;
    push("创建临时执行器", true, `${created.executor.id} · ${name}`, Date.now() - mark);

    mark = Date.now();
    const registered = await call(port, "POST", "/v1/register", null, {
      enrollmentCode: created.enrollmentCode,
      device: "selftest",
      capabilities: ["selftest"],
      version: "selftest",
    });
    const token = typeof dataOf(registered.json).token === "string" ? (dataOf(registered.json).token as string) : "";
    push(
      "用一次性接入码换取令牌",
      registered.status === 200 && token.length > 0,
      `HTTP ${registered.status}${token ? " · 已签发" : ""}`,
      Date.now() - mark,
    );
    if (!token) throw new Error("register failed");

    mark = Date.now();
    const beat = await call(port, "POST", "/v1/heartbeat", token, { state: "idle", version: "selftest" });
    push("心跳", beat.status === 200, `HTTP ${beat.status}`, Date.now() - mark);

    mark = Date.now();
    const me = await call(port, "GET", "/v1/me", token);
    const runtime = dataOf(me.json).executor;
    const runtimeRecord =
      runtime !== null && typeof runtime === "object" ? (runtime as Record<string, unknown>).runtime : null;
    push(
      "运行模式与事件地址可读",
      me.status === 200 && typeof runtimeRecord === "object" && runtimeRecord !== null,
      `HTTP ${me.status} · 模式 ${String((runtimeRecord as Record<string, unknown> | null)?.mode ?? "?")}`,
      Date.now() - mark,
    );

    mark = Date.now();
    const events = await call(port, "GET", "/v1/events?wait=1", token);
    const eventList = dataOf(events.json).events;
    push(
      "事件流（长轮询）可用",
      events.status === 200 && Array.isArray(eventList),
      `HTTP ${events.status} · 光标 ${String(dataOf(events.json).cursor ?? "?")} · ${Array.isArray(eventList) ? `${eventList.length} 个事件` : "无 data.events"}`,
      Date.now() - mark,
    );

    mark = Date.now();
    const tasks = await call(port, "GET", "/v1/tasks", token);
    const list = dataOf(tasks.json).tasks;
    push(
      "读取自己的任务列表",
      tasks.status === 200 && Array.isArray(list),
      `HTTP ${tasks.status} · ${Array.isArray(list) ? `${list.length} 个` : "无 data.tasks"}`,
      Date.now() - mark,
    );

    mark = Date.now();
    const bill = await call(port, "GET", "/v1/billing", token);
    const billData = dataOf(bill.json);
    push(
      "账单（自报用量）可读",
      bill.status === 200 && typeof billData.month === "string" && Array.isArray(billData.lines),
      `HTTP ${bill.status} · 月份 ${String(billData.month ?? "?")} · ${Array.isArray(billData.lines) ? `${billData.lines.length} 行` : "无 data.lines"}`,
      Date.now() - mark,
    );

    mark = Date.now();
    // 运行动态：写一条自检记录，并用同一个 runId 重发一次，验证幂等（列表里会标「连接自检」）。
    const activityRunId = `selftest-${Date.now()}`;
    const activityBody = {
      runId: activityRunId,
      status: "succeeded",
      model: "selftest",
      usage: { minutes: 0, costUsd: 0, tokens: 0 },
      summary: "连接自检：运行动态上报可用",
    };
    const activity = await call(port, "POST", "/v1/activity", token, activityBody);
    const activityReplay = await call(port, "POST", "/v1/activity", token, activityBody);
    const recordOf = (json: Record<string, unknown> | null): Record<string, unknown> => {
      const record = dataOf(json).activity;
      return typeof record === "object" && record !== null ? (record as Record<string, unknown>) : {};
    };
    push(
      "运行动态可写（同 runId 不重复）",
      activity.status === 200 &&
        recordOf(activity.json).id === activityRunId &&
        recordOf(activityReplay.json).id === activityRunId,
      `HTTP ${activity.status}/${activityReplay.status} · runId ${String(recordOf(activity.json).id ?? "?")}`,
      Date.now() - mark,
    );

    mark = Date.now();
    const anonymous = await call(port, "GET", "/v1/tasks", null);
    push("无令牌请求被拒绝", anonymous.status === 401, `HTTP ${anonymous.status}`, Date.now() - mark);

    mark = Date.now();
    const forged = await call(port, "GET", "/v1/tasks", "agw_deadbeef");
    push("伪造令牌请求被拒绝", forged.status === 401, `HTTP ${forged.status}`, Date.now() - mark);

    const foreign = store.doc.assignments.find((item) => item.executorId !== created.executor.id);
    mark = Date.now();
    if (foreign) {
      const cross = await call(port, "GET", `/v1/tasks/${foreign.id}`, token);
      push(
        "越权访问他人任务被拒绝",
        cross.status === 404,
        `HTTP ${cross.status} · 目标任务属于 ${foreign.executorId}`,
        Date.now() - mark,
      );
      const crossClaim = await call(port, "POST", `/v1/tasks/${foreign.id}/claim`, token, {
        expectedVersion: foreign.version,
      });
      push(
        "越权领取他人任务被拒绝",
        crossClaim.status === 404,
        `HTTP ${crossClaim.status}`,
        Date.now() - mark,
      );
    } else {
      push("越权访问他人任务被拒绝", true, "当前没有其他执行器的任务，已跳过该用例", 0, true);
    }

    mark = Date.now();
    await store.updateExecutor(executorId, { status: "revoked" }, "selftest", "127.0.0.1");
    const afterRevoke = await call(port, "POST", "/v1/heartbeat", token, { state: "idle" });
    push("撤销后令牌立即失效", afterRevoke.status === 401, `HTTP ${afterRevoke.status}`, Date.now() - mark);
  } catch (err) {
    push("自检异常中止", false, err instanceof Error ? err.message : String(err), Date.now() - started);
  } finally {
    if (executorId) {
      await store
        .removeExecutor(executorId, "selftest", "127.0.0.1")
        .catch((err: unknown) => store.log(`[agent-gateway] selftest cleanup failed: ${String(err)}`));
    }
  }

  const ok = steps.every((item) => item.ok || item.skipped === true);
  return { ranAt: new Date().toISOString(), durationMs: Date.now() - started, ok, steps };
}
