import { useEffect, useState } from "react";
import { Badge, Button, Input } from "@prismshadow/penguin-ui";
import {
  CopyButton,
  CopyField,
  Dot,
  Empty,
  Failure,
  Field,
  Loading,
  Panel,
  StatusBadge,
} from "../components.js";
import { apiGet, apiSend } from "../api.js";
import { EXECUTOR_STATUS, KIND_LABELS, relTime, statusOf } from "../format.js";
import type { ExecutorView, IngressTokenView, Onboarding, SelfTestResult, StatusBody } from "../types.js";

type Tab = "http" | "cli" | "prompt" | "skill" | "test" | "creds" | "mcp";

const ENDPOINTS: Array<{ method: string; path: string; purpose: string; auth: string }> = [
  { method: "POST", path: "/v1/register", purpose: "用一次性接入码换取令牌（只做一次）", auth: "接入码" },
  { method: "POST", path: "/v1/heartbeat", purpose: "上报在线状态，续租并取回租约", auth: "令牌" },
  { method: "POST", path: "/v1/capabilities", purpose: "更新自己的能力声明", auth: "令牌" },
  { method: "GET", path: "/v1/me", purpose: "确认身份、授权范围与限额", auth: "令牌" },
  { method: "GET", path: "/v1/tasks", purpose: "查看已授权给自己的任务", auth: "令牌" },
  { method: "GET", path: "/v1/tasks/:id", purpose: "任务详情：工单目标、验收标准、反馈", auth: "令牌" },
  { method: "POST", path: "/v1/tasks/:id/claim", purpose: "原子领取任务（校验版本、并发与成本上限）", auth: "令牌" },
  { method: "POST", path: "/v1/tasks/:id/progress", purpose: "上报进度并续租", auth: "令牌" },
  { method: "POST", path: "/v1/tasks/:id/result", purpose: "提交成果与真实用量", auth: "令牌" },
  { method: "POST", path: "/v1/tasks/:id/failure", purpose: "上报失败与阻塞原因", auth: "令牌" },
  { method: "GET", path: "/v1/tasks/:id/feedback", purpose: "取回验收或返工意见", auth: "令牌" },
  { method: "POST", path: "/v1/usage", purpose: "补报实际耗时与成本", auth: "令牌" },
  { method: "GET", path: "/health", purpose: "健康检查（无鉴权）", auth: "无" },
];

const ERRORS: Array<[string, string]> = [
  ["401 invalid_token / missing_token", "令牌缺失或无效；重新签发接入码后再说。"],
  ["401 revoked / enrollment_expired", "授权被撤销或接入码过期；找公司管理员重新签发。"],
  ["403 disabled", "执行器被停用；管理员启用后才能继续。"],
  ["404 assignment_not_found", "任务不存在或不属于你——越权请求一律按不存在处理。"],
  ["409 version_conflict / not_claimable", "状态已变化；重新 GET /v1/tasks 再操作。"],
  ["409 concurrency_limit / cost_cap", "同时执行数或当日成本到达上限。"],
  ["429 rate_limited", "请求过于频繁，按 Retry-After 退避。"],
  ["503 emergency_stop", "公司紧急停用外部执行。"],
];

export function OnboardingView({onPersonal,
  status,
  executors,
  initialExecutorId,
  initialCode,
  onRefresh,
  notify,
}: {
  status: StatusBody;
  executors: ExecutorView[];
  initialExecutorId: string | null;
  onPersonal:()=>void;
  initialCode: string | null;
  onRefresh: () => Promise<void>;
  notify: (message: string, tone?: "ok" | "error") => void;
}) {
  const [tab, setTab] = useState<Tab>("http");
  const [executorId, setExecutorId] = useState<string>(initialExecutorId ?? executors[0]?.id ?? "");
  const [code, setCode] = useState(initialCode ?? "");
  const [onboarding, setOnboarding] = useState<Onboarding | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [test, setTest] = useState<SelfTestResult | null>(null);
  const [testing, setTesting] = useState(false);
  const [ingressTokens, setIngressTokens] = useState<IngressTokenView[]>([]);
  const [ingressName, setIngressName] = useState("");
  const [ingressScope, setIngressScope] = useState<"read" | "write">("read");
  const [issuing, setIssuing] = useState(false);
  const [issuedToken, setIssuedToken] = useState<{ name: string; scope: string; token: string } | null>(null);
  const base = status.gateway.baseUrl ?? `http://127.0.0.1:${status.settings.port}`;

  const loadIngressTokens = async (): Promise<void> => {
    try {
      const body = await apiGet<{ tokens: IngressTokenView[] }>("/ingress-tokens");
      setIngressTokens(body.tokens);
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), "error");
    }
  };

  useEffect(() => {
    void loadIngressTokens();
    // Loaded once when the view opens; refreshed after create / revoke.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (initialExecutorId) {
      setExecutorId(initialExecutorId);
      setTab("prompt");
    }
    if (initialCode) setCode(initialCode);
  }, [initialExecutorId, initialCode]);

  useEffect(() => {
    let live = true;
    setLoading(true);
    setError(null);
    const query = new URLSearchParams();
    if (executorId) query.set("executorId", executorId);
    if (code) query.set("code", code);
    apiGet<{ ok: true; onboarding: Onboarding }>(`/onboarding?${query.toString()}`)
      .then((body) => {
        if (live) setOnboarding(body.onboarding);
      })
      .catch((err: unknown) => {
        if (live) setError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => {
      live = false;
    };
  }, [executorId, code]);

  const runTest = async (): Promise<void> => {
    setTesting(true);
    try {
      const body = await apiSend<{ result: SelfTestResult }>("/selftest", { actor: "console" });
      setTest(body.result);
      notify(body.result.ok ? "连接自检全部通过。" : "连接自检有失败项，见下方明细。", body.result.ok ? "ok" : "error");
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), "error");
    } finally {
      setTesting(false);
    }
  };

  const reissue = async (id: string): Promise<void> => {
    try {
      const body = await apiSend<{ enrollmentCode: string }>(`/executors/${id}/enroll`, {
        actor: "user:console",
      });
      setCode(body.enrollmentCode);
      setExecutorId(id);
      setTab("prompt");
      await onRefresh();
      notify("新的接入码已生成，只显示一次。");
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), "error");
    }
  };

  const createIngressToken = async (): Promise<void> => {
    const name = ingressName.trim();
    if (name.length === 0) {
      notify("先给入口令牌起个名字。", "error");
      return;
    }
    setIssuing(true);
    try {
      const body = await apiSend<{ token: string; ingressToken: IngressTokenView }>("/ingress-tokens", {
        name,
        scope: ingressScope,
        actor: "user:console",
      });
      setIssuedToken({ name: body.ingressToken.name, scope: body.ingressToken.scope, token: body.token });
      setIngressName("");
      await loadIngressTokens();
      notify("入口令牌已创建，明文只显示这一次。");
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), "error");
    } finally {
      setIssuing(false);
    }
  };

  const revokeIngressToken = async (id: string, name: string): Promise<void> => {
    try {
      await apiSend(`/ingress-tokens/${id}/revoke`, { actor: "user:console" });
      await loadIngressTokens();
      notify(`入口令牌「${name}」已吊销。`);
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), "error");
    }
  };

  const downloadUrl = (kind: "onboarding" | "skill"): string => {
    const query = new URLSearchParams();
    if (executorId) query.set("executorId", executorId);
    if (code) query.set("code", code);
    return `../api/${kind}.md?${query.toString()}`;
  };

  return (
    <div className="agw-view">
      <header className="agw-view-head">
        <div>
          <h1 className="agw-view-title">接入指引</h1>
          <p className="agw-view-sub">
            本页生成本机执行器提示词。Grok bot 等浏览器助手请使用 <button type="button" onClick={onPersonal}>个人智能体公网配对 →</button>
          </p>
        </div>
        <div className={`agw-gateway-chip${status.gateway.running ? " is-live" : " is-down"}`}>
          <Dot tone={status.gateway.running ? "success" : "danger"} pulse={status.gateway.running} />
          <span className="agw-mono">{base}</span>
        </div>
      </header>

      <Panel title="执行器接入地址" description="只监听本机回环地址，不开放公网；管理接口仍走 PenguinHarness 的 Workbench API。">
        <div className="agw-endpoint">
          <CopyField label="HTTP 基址（外部执行器）" value={base} />
          <div className="agw-endpoint-side">
            <div className="agw-inline-status">
              <span className={`agw-badge-state ${status.gateway.running ? "is-ok" : "is-bad"}`}>
                {status.gateway.running ? "监听中" : "未监听"}
              </span>
              <span className="agw-muted">
                端口 {status.gateway.port ?? "—"} · 协议 v{status.app.protocol}
              </span>
              {status.settings.emergencyStop && <Badge tone="danger">紧急停用中</Badge>}
            </div>
            {status.gateway.error && <p className="agw-hint">{status.gateway.error}</p>}
            <div className="agw-inline-actions">
              <Button size="sm" variant="secondary" type="button" loading={testing} onClick={() => void runTest()}>
                运行连接自检
              </Button>
              <Button
                size="sm"
                variant="ghost"
                type="button"
                onClick={() => {
                  void apiSend("/gateway/restart", { actor: "user:console" }).then(() => {
                    notify("监听已重启。");
                    void onRefresh();
                  });
                }}
              >
                重启监听
              </Button>
            </div>
          </div>
        </div>
      </Panel>

      <div className="agw-subtabs" role="tablist" aria-label="接入方式">
        {(
          [
            ["http", "HTTP API"],
            ["cli", "CLI 与脚本"],
            ["prompt", "接入提示词"],
            ["skill", "Skill 安装"],
            ["test", "连接测试"],
            ["creds", "凭据管理"],
            ["mcp", "MCP"],
          ] as Array<[Tab, string]>
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={tab === key}
            className={`agw-subtab${tab === key ? " is-active" : ""}`}
            onClick={() => setTab(key)}
          >
            {label}
          </button>
        ))}
      </div>

      {tab === "http" && (
        <Panel title="接口清单" description="REST 优先；每个请求都按执行器身份鉴权。">
          <div className="agw-table-wrap">
            <table className="agw-table">
              <thead>
                <tr>
                  <th scope="col">方法</th>
                  <th scope="col">路径</th>
                  <th scope="col">作用</th>
                  <th scope="col">鉴权</th>
                </tr>
              </thead>
              <tbody>
                {ENDPOINTS.map((endpoint) => (
                  <tr key={`${endpoint.method}${endpoint.path}`}>
                    <td className="agw-mono">{endpoint.method}</td>
                    <td className="agw-mono">{endpoint.path}</td>
                    <td>{endpoint.purpose}</td>
                    <td className="agw-subtle">{endpoint.auth}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="agw-grid agw-grid-2">
            <div>
              <h3 className="agw-mini-title">鉴权</h3>
              <p className="agw-prose">
                每个执行器一枚独立令牌（<code className="agw-mono">Authorization: Bearer …</code>），只在兑换接入码时返回一次，
                服务端只存 SHA-256 哈希。令牌与 PenguinHarness 的项目令牌完全分离：执行器拿不到公司管理权限。
                撤销、停用、删除都会立刻让令牌失效。
              </p>
            </div>
            <div>
              <h3 className="agw-mini-title">错误码</h3>
              <ul className="agw-error-list">
                {ERRORS.map(([code, hint]) => (
                  <li key={code}>
                    <span className="agw-mono">{code}</span>
                    <span className="agw-muted"> — {hint}</span>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </Panel>
      )}

      {tab === "cli" && (
        <Panel
          title="命令行与脚本"
          description="把 AGENT_GATEWAY_TOKEN 放进环境变量，不要写进仓库。"
          action={
            <label className="agw-inline-field">
              <span>执行器</span>
              <select
                className="agw-inline-select"
                value={executorId}
                onChange={(event) => setExecutorId(event.target.value)}
              >
                <option value="">（未选择）</option>
                {executors.map((executor) => (
                  <option key={executor.id} value={executor.id}>
                    {executor.name}
                  </option>
                ))}
              </select>
            </label>
          }
        >
          {loading && <Loading label="生成示例" />}
          {error && <Failure message={error} />}
          {onboarding && (
            <div className="agw-stack">
              {onboarding.examples.map((example) => (
                <div className="agw-code-block" key={example.label}>
                  <div className="agw-code-head">
                    <span>{example.label}</span>
                    <CopyButton value={example.code} />
                  </div>
                  <pre className="agw-pre">{example.code}</pre>
                </div>
              ))}
            </div>
          )}
        </Panel>
      )}

      {tab === "prompt" && (
        <Panel
          title="接入提示词"
          description="把这段提示词交给外部智能体，它就能自己接入、领任务、回报成果。"
          action={
            <div className="agw-inline-actions">
              <label className="agw-inline-field">
                <span>执行器</span>
                <select
                  className="agw-inline-select"
                  value={executorId}
                  onChange={(event) => setExecutorId(event.target.value)}
                >
                  <option value="">（未选择）</option>
                  {executors.map((executor) => (
                    <option key={executor.id} value={executor.id}>
                      {executor.name}
                    </option>
                  ))}
                </select>
              </label>
              <a className="agw-link-button" href={downloadUrl("onboarding")} download="agent-gateway-接入提示词.md">
                下载 .md
              </a>
            </div>
          }
        >
          <div className="agw-form agw-form-inline">
            <Field
              label="一次性接入码（可选）"
              hint="刚创建或重新签发时填入，提示词里会带上它；过期后留空即可。"
            >
              <Input value={code} onChange={(event) => setCode(event.target.value)} placeholder="enr_…" />
            </Field>
          </div>
          {loading && <Loading label="生成提示词" />}
          {error && <Failure message={error} />}
          {onboarding && (
            <>
              <div className="agw-code-head">
                <span>
                  {onboarding.label} · {onboarding.skillName}
                </span>
                <CopyButton value={onboarding.prompt} label="复制提示词" />
              </div>
              <pre className="agw-pre agw-pre-tall">{onboarding.prompt}</pre>
            </>
          )}
        </Panel>
      )}

      {tab === "skill" && (
        <Panel
          title="Skill 安装"
          description="每个执行器的技能文件由同一份提示词生成，安装到它自己的技能目录。"
          action={
            <a className="agw-link-button" href={downloadUrl("skill")} download="SKILL.md">
              下载 SKILL.md
            </a>
          }
        >
          {loading && <Loading label="生成技能" />}
          {error && <Failure message={error} />}
          {onboarding && (
            <>
              <div className="agw-grid agw-grid-2">
                <div>
                  <h3 className="agw-mini-title">放在哪里</h3>
                  <ul className="agw-path-list">
                    <li>
                      <span className="agw-mono">C:\Users\&lt;你&gt;\.workbuddy\skills\{onboarding.skillName}\SKILL.md</span>
                    </li>
                    <li>
                      <span className="agw-mono">C:\Users\&lt;你&gt;\.codex\skills\{onboarding.skillName}\SKILL.md</span>
                    </li>
                    <li>
                      <span className="agw-mono">C:\Users\&lt;你&gt;\.claude\skills\{onboarding.skillName}\SKILL.md</span>
                    </li>
                  </ul>
                  <p className="agw-hint">目录不存在就新建；执行器下次启动会读到它。</p>
                </div>
                <div>
                  <h3 className="agw-mini-title">注意事项</h3>
                  <ul className="agw-error-list">
                    {onboarding.notes.map((note) => (
                      <li key={note}>
                        <span className="agw-muted">{note}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              </div>
              <div className="agw-code-head">
                <span>{onboarding.skillName}/SKILL.md</span>
                <CopyButton value={onboarding.skill} />
              </div>
              <pre className="agw-pre agw-pre-tall">{onboarding.skill}</pre>
            </>
          )}
        </Panel>
      )}

      {tab === "test" && (
        <Panel
          title="连接测试"
          description="真的走一遍：临时执行器注册、心跳、取任务、无令牌被拒、越权被拒、撤销失效。"
          action={
            <Button type="button" size="sm" loading={testing} onClick={() => void runTest()}>
              运行连接自检
            </Button>
          }
        >
          {!test ? (
            <Empty
              title="还没有运行过自检"
              description="自检会创建一个临时执行器并在结束后删除，不会碰到真实任务。"
            />
          ) : (
            <div className="agw-stack">
              <div className="agw-inline-status">
                {test.ok ? (
                  <Badge tone="success">全部通过</Badge>
                ) : (
                  <Badge tone="danger">存在失败项</Badge>
                )}
                <span className="agw-muted">
                  {relTime(test.ranAt)} · 用时 {test.durationMs} ms
                </span>
              </div>
              <ol className="agw-test-list">
                {test.steps.map((step, index) => (
                  <li key={index} className={step.skipped ? "is-skipped" : step.ok ? "is-ok" : "is-bad"}>
                    <span className="agw-test-mark">
                      {step.skipped ? "跳过" : step.ok ? "通过" : "失败"}
                    </span>
                    <span className="agw-test-step">{step.step}</span>
                    <span className="agw-test-detail agw-muted">{step.detail}</span>
                    <span className="agw-test-ms">{step.ms} ms</span>
                  </li>
                ))}
              </ol>
            </div>
          )}
        </Panel>
      )}

      {tab === "creds" && (
        <Panel title="接入凭据" description="令牌只在兑换时出现一次；这里能查到尾号与签发时间，可以重新签发。">
          {executors.length === 0 ? (
            <Empty title="还没有执行器" description="先在「执行器管理」里接入一个工具。" />
          ) : (
            <div className="agw-table-wrap">
              <table className="agw-table">
                <thead>
                  <tr>
                    <th scope="col">执行器</th>
                    <th scope="col">状态</th>
                    <th scope="col">令牌尾号</th>
                    <th scope="col">签发时间</th>
                    <th scope="col">最后心跳</th>
                    <th scope="col" />
                  </tr>
                </thead>
                <tbody>
                  {executors.map((executor) => (
                    <tr key={executor.id}>
                      <td>
                        <div>{executor.name}</div>
                        <div className="agw-subtle">{KIND_LABELS[executor.kind] ?? executor.kind}</div>
                      </td>
                      <td>
                        <StatusBadge {...statusOf(EXECUTOR_STATUS, executor.status)} />
                      </td>
                      <td className="agw-mono">{executor.tokenHint ?? "未签发"}</td>
                      <td className="agw-subtle">{executor.tokenIssuedAt ? relTime(executor.tokenIssuedAt) : "—"}</td>
                      <td className="agw-subtle">{relTime(executor.lastHeartbeatAt)}</td>
                      <td className="agw-row-actions">
                        <Button
                          size="xs"
                          variant="secondary"
                          type="button"
                          disabled={executor.status === "revoked"}
                          onClick={() => void reissue(executor.id)}
                        >
                          重新签发
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Panel>
      )}

      {tab === "mcp" && (
        <div className="agw-stack">
          <Panel
            title="入口 MCP（管理面）"
            description="WorkBuddy 作为公司入口，用入口令牌通过 MCP 读项目数据；与执行器令牌互不相通。"
          >
            <div className="agw-endpoint">
              <CopyField label="MCP 端点（Streamable HTTP，JSON-RPC 2.0）" value={`${base}/mcp`} />
              <div className="agw-endpoint-side">
                <p className="agw-hint">
                  请求头：
                  <span className="agw-mono">Authorization: Bearer &lt;入口令牌&gt;</span>
                  。read 档只能读（概览 / 工单 / 任务 / 动态 / 账单 / 审计）；write 档还可以新建任务、验收、返工、启动、批准、回收、核对、唤醒 CEO。所有调用留审计。
                </p>
              </div>
            </div>
          </Panel>

          <Panel title="创建入口令牌" description="明文只在创建时显示一次；其余时间只保留尾号。">
            <div className="agw-inline-actions">
              <Input
                value={ingressName}
                onChange={(event) => setIngressName(event.target.value)}
                placeholder="令牌名称，如 workbuddy-entry"
                maxLength={60}
              />
              <label className="agw-inline-field">
                <span>档位</span>
                <select
                  className="agw-inline-select"
                  value={ingressScope}
                  onChange={(event) => setIngressScope(event.target.value === "write" ? "write" : "read")}
                >
                  <option value="read">read · 只读</option>
                  <option value="write">write · 读写</option>
                </select>
              </label>
              <Button
                size="sm"
                variant="secondary"
                type="button"
                loading={issuing}
                onClick={() => void createIngressToken()}
              >
                创建入口令牌
              </Button>
            </div>
            {issuedToken && (
              <div className="agw-notice-box">
                <h3 className="agw-mini-title">
                  新入口令牌「{issuedToken.name}」（{issuedToken.scope}）— 只显示这一次
                </h3>
                <CopyField label="入口令牌" value={issuedToken.token} />
                <p className="agw-hint">
                  复制并保存到本机环境变量（如 AGENT_GATEWAY_INGRESS_TOKEN）；离开本页后不再显示。
                </p>
              </div>
            )}
          </Panel>

          <Panel title="入口令牌" description="可随时吊销；吊销后旧令牌立刻失效。">
            {ingressTokens.length === 0 ? (
              <Empty title="还没有入口令牌" description="创建一个 read 或 write 档入口令牌，在 MCP 配置里引用它。" />
            ) : (
              <div className="agw-table-wrap">
                <table className="agw-table">
                  <thead>
                    <tr>
                      <th scope="col">名称</th>
                      <th scope="col">档位</th>
                      <th scope="col">尾号</th>
                      <th scope="col">创建</th>
                      <th scope="col">最近使用</th>
                      <th scope="col">状态</th>
                      <th scope="col" />
                    </tr>
                  </thead>
                  <tbody>
                    {ingressTokens.map((token) => (
                      <tr key={token.id}>
                        <td>{token.name}</td>
                        <td>
                          <Badge tone={token.scope === "write" ? "attention" : "neutral"}>{token.scope}</Badge>
                        </td>
                        <td className="agw-mono">{token.tokenHint}</td>
                        <td className="agw-subtle">{relTime(token.createdAt)}</td>
                        <td className="agw-subtle">{token.lastUsedAt ? relTime(token.lastUsedAt) : "—"}</td>
                        <td>
                          <Badge tone={token.revokedAt ? "danger" : "success"}>
                            {token.revokedAt ? "已吊销" : "有效"}
                          </Badge>
                        </td>
                        <td className="agw-row-actions">
                          <Button
                            size="xs"
                            variant="secondary"
                            type="button"
                            disabled={token.revokedAt !== null}
                            onClick={() => {
                              if (
                                typeof window !== "undefined" &&
                                !window.confirm(`吊销入口令牌「${token.name}」？吊销后立刻失效。`)
                              ) {
                                return;
                              }
                              void revokeIngressToken(token.id, token.name);
                            }}
                          >
                            吊销
                          </Button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Panel>
        </div>
      )}
    </div>
  );
}
