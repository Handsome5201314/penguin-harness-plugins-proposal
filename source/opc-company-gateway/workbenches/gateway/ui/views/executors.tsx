import { useEffect, useMemo, useState } from "react";
import { Badge, Button, Input, Select, Switch, Textarea } from "@prismshadow/penguin-ui";
import {
  Confirm,
  CopyField,
  Dialog,
  Dot,
  Drawer,
  Empty,
  Failure,
  Field,
  FilterChips,
  HeartRail,
  KeyValue,
  Loading,
  Panel,
  StatusBadge,
  Tag,
  useNow,
} from "../components.js";
import { apiGet, apiSend } from "../api.js";
import {
  ASSIGNMENT_STATUS,
  EXECUTOR_STATUS,
  KIND_LABELS,
  RUN_MODE_HINTS,
  RUN_MODE_LABELS,
  clockOf,
  money,
  percentText,
  relTime,
  statusOf,
} from "../format.js";
import type { Assignment, ExecutorRuntime, ExecutorView, StatusBody } from "../types.js";

type Filter = "all" | "online" | "offline" | "inactive";

const KIND_OPTIONS = ["workbuddy", "codex", "claude-code", "deepseek-harness", "hermes", "custom"];
const MODE_OPTIONS = ["event", "manual", "session-resume", "schedule"];

interface DetailBody {
  ok: true;
  executor: ExecutorView;
  assignments: Assignment[];
  runs: Array<{
    id: string;
    startedAt: string;
    endedAt: string | null;
    status: string;
    trigger: string;
    externalSessionId: string | null;
    usage: { minutes: number; costUsd: number; tokens: number };
  }>;
}

export function ExecutorsView({onPersonal,
  initialId,
  suggestion,
  status,
  executors,
  onRefresh,
  notify,
  creating,
  onCreatingChange,
  onOnboard,
}: {
  onPersonal:(name:string)=>void;
  initialId: string | null;
  suggestion: {kind: string; name: string} | null;
  status: StatusBody;
  executors: ExecutorView[];
  onRefresh: () => Promise<void>;
  notify: (message: string, tone?: "ok" | "error") => void;
  creating: boolean;
  onCreatingChange: (open: boolean) => void;
  onOnboard: (executorId: string, code: string | null) => void;
}) {
  useNow(20_000);
  const [filter, setFilter] = useState<Filter>("all");
  const [query, setQuery] = useState("");
  const [openId, setOpenId] = useState<string | null>(initialId);

  const rows = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return executors.filter((executor) => {
      if (filter === "online" && !executor.online) return false;
      if (filter === "offline" && (executor.online || executor.status !== "active")) return false;
      if (filter === "inactive" && !["disabled", "revoked", "pending"].includes(executor.status)) return false;
      if (!needle) return true;
      return [executor.name, executor.id, executor.device, executor.kind, ...executor.capabilities]
        .join(" ")
        .toLowerCase()
        .includes(needle);
    });
  }, [executors, filter, query]);

  return (
    <div className="agw-view">
      <header className="agw-view-head">
        <div>
          <h1 className="agw-view-title">执行器管理</h1>
          <p className="agw-view-sub">
            外部 AI 工具只领取分配给自己的任务。接入执行器不会增加公司员工或改变原工单负责人。
          </p>
        </div>
        <Button variant="primary" type="button" onClick={() => onCreatingChange(true)}>
          接入执行器
        </Button>
      </header>

      <Panel>
        <div className="agw-toolbar">
          <input
            className="agw-search"
            type="search"
            value={query}
            placeholder="搜索名称、设备、能力"
            aria-label="搜索执行器"
            onChange={(event) => setQuery(event.target.value)}
          />
          <FilterChips<Filter>
            value={filter}
            onChange={setFilter}
            label="按状态筛选执行器"
            options={[
              { value: "all", label: "全部", count: executors.length },
              { value: "online", label: "在线", count: executors.filter((e) => e.online).length },
              {
                value: "offline",
                label: "离线",
                count: executors.filter((e) => !e.online && e.status === "active").length,
              },
              {
                value: "inactive",
                label: "未启用",
                count: executors.filter((e) => ["disabled", "revoked", "pending"].includes(e.status)).length,
              },
            ]}
          />
        </div>

        {rows.length === 0 ? (
          <Empty
            title={executors.length === 0 ? "还没有执行器" : "没有符合条件的执行器"}
            description={
              executors.length === 0
                ? "新增一个执行器，把一次性接入码和接入提示词交给外部智能体，它就能领取公司工单。"
                : "换个筛选条件或清空搜索。"
            }
            action={
              executors.length === 0 ? (
                <Button type="button" onClick={() => onCreatingChange(true)}>
                  接入执行器
                </Button>
              ) : undefined
            }
          />
        ) : (
          <div className="agw-table-wrap">
            <table className="agw-table">
              <thead>
                <tr>
                  <th scope="col">执行器</th>
                  <th scope="col">能力</th>
                  <th scope="col">授权范围</th>
                  <th scope="col">状态</th>
                  <th scope="col">最后心跳</th>
                  <th scope="col">当前任务</th>
                  <th scope="col" className="agw-num">
                    成功率
                  </th>
                  <th scope="col" className="agw-num">
                    验收
                  </th>
                  <th scope="col" />
                </tr>
              </thead>
              <tbody>
                {rows.map((executor) => (
                  <tr key={executor.id}>
                    <td>
                      <button type="button" className="agw-link-name" onClick={() => setOpenId(executor.id)}>
                        {executor.name}
                      </button>
                      <div className="agw-subtle">
                        {KIND_LABELS[executor.kind] ?? executor.kind}
                        {executor.device ? ` · ${executor.device}` : ""}
                        {` · ${RUN_MODE_LABELS[executor.runtime.mode] ?? executor.runtime.mode}`}
                      </div>
                    </td>
                    <td>
                      <div className="agw-tags">
                        {executor.capabilities.slice(0, 3).map((capability) => (
                          <Tag key={capability}>{capability}</Tag>
                        ))}
                        {executor.capabilities.length > 3 && <Tag>+{executor.capabilities.length - 3}</Tag>}
                        {executor.capabilities.length === 0 && <span className="agw-muted">未声明</span>}
                      </div>
                    </td>
                    <td>
                      <span
                        className="agw-subtle"
                        title={executor.scopes.dirs.join("\n") || "未授权任何目录"}
                      >
                        {executor.scopes.dirs.length} 个目录
                      </span>
                      <div className="agw-subtle">仅自己的任务</div>
                    </td>
                    <td>
                      <div className="agw-status-cell">
                        <Dot tone={executor.online ? "success" : "neutral"} pulse={executor.online} />
                        <span>{executor.online ? "在线" : statusOf(EXECUTOR_STATUS, executor.status).label}</span>
                      </div>
                      {executor.status === "pending" && <div className="agw-subtle">等待首次接入</div>}
                    </td>
                    <td>
                      <div className="agw-rail-cell">
                        <HeartRail
                          beats={executor.beats}
                          online={executor.online}
                          offlineAfterSeconds={status.settings.offlineAfterSeconds}
                        />
                        <span className="agw-subtle">{relTime(executor.lastHeartbeatAt)}</span>
                      </div>
                    </td>
                    <td>
                      {executor.current ? (
                        <span className="agw-mono agw-ticket-id">{executor.current.ticketId}</span>
                      ) : (
                        <span className="agw-muted">—</span>
                      )}
                    </td>
                    <td className="agw-num agw-tabular">{percentText(executor.stats.successRate)}</td>
                    <td className="agw-num agw-tabular">{executor.stats.accepted}</td>
                    <td className="agw-row-actions">
                      <Button size="xs" variant="ghost" type="button" onClick={() => setOpenId(executor.id)}>
                        详情
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>

      <CreateExecutorDialog onPersonal={onPersonal}
        open={creating}
        suggestion={suggestion}
        defaultMode={status.settings.defaultRunMode}
        onClose={() => onCreatingChange(false)}
        onCreated={async (executorId, code) => {
          await onRefresh();
          notify("执行器已创建，接入码只显示一次。");
          onOnboard(executorId, code);
        }}
      />

      <ExecutorDrawer
        executorId={openId}
        status={status}
        onClose={() => setOpenId(null)}
        onRefresh={onRefresh}
        notify={notify}
        onOnboard={onOnboard}
      />
    </div>
  );
}

function CreateExecutorDialog({onPersonal,
  open,
  suggestion,
  defaultMode,
  onClose,
  onCreated,
}: {
  open: boolean;
  suggestion: {kind: string; name: string} | null;
  onPersonal:(name:string)=>void;
  defaultMode: string;
  onClose: () => void;
  onCreated: (executorId: string, code: string) => Promise<void>;
}) {
  const [name, setName] = useState(suggestion?.name ?? "");
  const [kind, setKind] = useState(suggestion?.kind ?? "workbuddy");
  const [mode, setMode] = useState(suggestion ? "manual" : defaultMode || "event");
  const [device, setDevice] = useState("");
  const [capabilities, setCapabilities] = useState("");
  const [dirs, setDirs] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) {
      setName("");
      setKind("workbuddy");
      setMode(defaultMode || "event");
      setDevice("");
      setCapabilities("");
      setDirs("");
      setNote("");
      setError(null);
      setBusy(false);
    }
  }, [open, defaultMode]);

  const submit = async (): Promise<void> => {
    if (busy) return;
    if (name.trim().length === 0) {
      setError("请填写执行器名称。");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const body = await apiSend<{ enrollmentCode: string; executor: ExecutorView }>("/executors", {
        name: name.trim(),
        kind,
        device: device.trim(),
        capabilities: capabilities
          .split(/[,，、\s]+/)
          .map((item) => item.trim())
          .filter(Boolean),
        dirs: dirs
          .split(/\r?\n/)
          .map((item) => item.trim())
          .filter(Boolean),
        note: note.trim(),
        runtime: suggestion ? { mode, approvalRequired: true } : { mode },
        actor: "user:console",
      });
      await onCreated(body.executor.id, body.enrollmentCode);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      title="接入本机执行器"
      description="在网关登记工具并生成一次性接入码。此操作不会招聘员工、设置汇报关系或分配岗位预算。"
      onClose={onClose}
      footer={
        <div className="agw-modal-foot">
          <Button variant="ghost" type="button" onClick={onClose}>
            取消
          </Button>
          <Button variant="primary" type="button" loading={busy} onClick={() => void submit()}>
            创建并生成接入码
          </Button>
        </div>
      }
    >
      <div className="agw-form">
        <div className="opc-decision">用对话框接入 Grok bot、Dot 等助手？请选择公网配对，无需本机执行器。{" "}
        <Button type="button" variant="secondary" onClick={()=>onPersonal(name.trim())}>个人智能体配对 →</Button></div>
        {suggestion && <p className="agw-hint">已填入工具类型和名称，默认人工启动且提交前须审批。请核对授权目录，确认本机适配器可用后再创建。</p>}
        <Field label="执行器名称" htmlFor="agw-name">
          <Input
            id="agw-name"
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="例如：WorkBuddy-写作位"
            maxLength={60}
          />
        </Field>
        <div className="agw-form-row">
          <Field label="类型" htmlFor="agw-kind">
            <Select id="agw-kind" value={kind} onChange={(event) => setKind(event.target.value)}>
              {KIND_OPTIONS.map((option) => (
                <option key={option} value={option}>
                  {KIND_LABELS[option]}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="所在设备" htmlFor="agw-device" hint="同机或同局域网的机器名，便于排查。">
            <Input
              id="agw-device"
              value={device}
              onChange={(event) => setDevice(event.target.value)}
              placeholder="例如：办公室台式机"
              maxLength={80}
            />
          </Field>
        </div>
        <Field label="启动模式" htmlFor="agw-mode" hint={RUN_MODE_HINTS[mode] ?? ""}>
          <Select id="agw-mode" value={mode} onChange={(event) => setMode(event.target.value)}>
            {MODE_OPTIONS.map((option) => (
              <option key={option} value={option}>
                {RUN_MODE_LABELS[option] ?? option}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="能力标签" htmlFor="agw-caps" hint="用逗号分隔，用来匹配任务，例如：写作、调研、代码。">
          <Input
            id="agw-caps"
            value={capabilities}
            onChange={(event) => setCapabilities(event.target.value)}
            placeholder="写作, 调研"
          />
        </Field>
        <Field
          label="授权目录"
          htmlFor="agw-dirs"
          hint="每行一个绝对路径，必须在设置的授权根目录之内；留空则用根目录。"
        >
          <Textarea
            id="agw-dirs"
            rows={2}
            value={dirs}
            onChange={(event) => setDirs(event.target.value)}
            placeholder="C:\workspace\shared"
          />
        </Field>
        <Field label="备注" htmlFor="agw-note">
          <Input id="agw-note" value={note} onChange={(event) => setNote(event.target.value)} maxLength={200} />
        </Field>
        {error && (
          <p className="agw-field-error" role="alert">
            {error}
          </p>
        )}
      </div>
    </Dialog>
  );
}

function ExecutorDrawer({
  executorId,
  status,
  onClose,
  onRefresh,
  notify,
  onOnboard,
}: {
  executorId: string | null;
  status: StatusBody;
  onClose: () => void;
  onRefresh: () => Promise<void>;
  notify: (message: string, tone?: "ok" | "error") => void;
  onOnboard: (executorId: string, code: string | null) => void;
}) {
  const [detail, setDetail] = useState<DetailBody | "loading" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [code, setCode] = useState<string | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setDetail(null);
    setError(null);
    setCode(null);
    if (!executorId) return;
    let live = true;
    setDetail("loading");
    apiGet<DetailBody>(`/executors/${executorId}`)
      .then((body) => {
        if (live) setDetail(body);
      })
      .catch((err: unknown) => {
        if (live) setError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      live = false;
    };
  }, [executorId]);

  const patch = async (patchBody: Record<string, unknown>, message: string): Promise<void> => {
    if (!executorId) return;
    setBusy(true);
    try {
      await apiSend(`/executors/${executorId}`, { ...patchBody, actor: "user:console" }, "PATCH");
      await onRefresh();
      const fresh = await apiGet<DetailBody>(`/executors/${executorId}`);
      setDetail(fresh);
      notify(message);
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), "error");
    } finally {
      setBusy(false);
    }
  };

  const reissue = async (): Promise<void> => {
    if (!executorId) return;
    setBusy(true);
    try {
      const body = await apiSend<{ enrollmentCode: string; expiresAt: string }>(
        `/executors/${executorId}/enroll`,
        { actor: "user:console" },
      );
      setCode(body.enrollmentCode);
      notify("新的接入码已签发，旧令牌在重新注册后失效。");
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), "error");
    } finally {
      setBusy(false);
    }
  };

  const remove = async (): Promise<void> => {
    if (!executorId) return;
    setBusy(true);
    try {
      await apiSend(`/executors/${executorId}/remove`, { actor: "user:console" });
      setConfirmRemove(false);
      onClose();
      await onRefresh();
      notify("执行器已删除。");
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), "error");
    } finally {
      setBusy(false);
    }
  };

  const executor = detail && detail !== "loading" ? detail.executor : null;

  return (
    <>
      <Drawer
        open={executorId !== null}
        title={executor?.name ?? "执行器"}
        subtitle={executor ? `${KIND_LABELS[executor.kind] ?? executor.kind} · ${executor.id}` : undefined}
        onClose={onClose}
        footer={
          executor ? (
            <div className="agw-drawer-actions">
              {executor.status === "active" ? (
                <Button
                  size="sm"
                  variant="secondary"
                  type="button"
                  disabled={busy}
                  onClick={() => void patch({ status: "disabled" }, "已停用，令牌不再可用。")}
                >
                  停用
                </Button>
              ) : (
                <Button
                  size="sm"
                  variant="secondary"
                  type="button"
                  disabled={busy || executor.status === "revoked"}
                  onClick={() => void patch({ status: "active" }, "已启用。")}
                >
                  启用
                </Button>
              )}
              <Button size="sm" variant="secondary" type="button" disabled={busy} onClick={() => void reissue()}>
                重新签发接入码
              </Button>
              <Button size="sm" variant="ghost" type="button" onClick={() => onOnboard(executor.id, null)}>
                接入说明
              </Button>
              <Button size="sm" variant="danger" type="button" onClick={() => setConfirmRemove(true)}>
                删除
              </Button>
            </div>
          ) : undefined
        }
      >
        {detail === "loading" && <Loading />}
        {error && <Failure message={error} />}
        {executor && detail && detail !== "loading" && (
          <div className="agw-stack">
            <div className="agw-inline-status agw-inline-status-split">
              <Dot tone={executor.online ? "success" : "neutral"} pulse={executor.online} />
              <span>{executor.online ? "在线" : "离线"}</span>
              <StatusBadge {...statusOf(EXECUTOR_STATUS, executor.status)} />
              <HeartRail
                beats={executor.beats}
                online={executor.online}
                offlineAfterSeconds={status.settings.offlineAfterSeconds}
              />
            </div>

            <KeyValue
              rows={[
                ["最后心跳", `${clockOf(executor.lastHeartbeatAt)}（${relTime(executor.lastHeartbeatAt)}）`],
                ["最后上报", executor.lastState ?? "—"],
                ["来源地址", executor.lastAddress ?? "—"],
                ["客户端版本", executor.lastVersion ?? "—"],
                ["令牌", executor.tokenHint ? `尾号 ${executor.tokenHint}` : "尚未签发"],
                ["签发时间", clockOf(executor.tokenIssuedAt)],
                ["创建", `${clockOf(executor.createdAt)} · ${executor.createdBy}`],
              ]}
            />

            <div>
              <h3 className="agw-mini-title">能力</h3>
              <div className="agw-tags">
                {executor.capabilities.length === 0 ? (
                  <span className="agw-muted">未声明</span>
                ) : (
                  executor.capabilities.map((capability) => <Tag key={capability}>{capability}</Tag>)
                )}
              </div>
            </div>

            <div>
              <h3 className="agw-mini-title">授权目录</h3>
              <ul className="agw-path-list">
                {executor.scopes.dirs.map((dir) => (
                  <li key={dir} className="agw-mono">
                    {dir}
                  </li>
                ))}
              </ul>
              <p className="agw-hint">只能读写这些目录；交付物路径必须落在任务返回的 artifactDir 或这些目录内。</p>
            </div>

            <RuntimeEditor
              runtime={executor.runtime}
              busy={busy}
              onSave={(next) =>
                void patch({ runtime: next }, `运行模式已保存（${RUN_MODE_LABELS[String(next.mode)] ?? next.mode}）。`)
              }
            />

            {code && (
              <CopyField
                label="新的接入码（只显示一次）"
                value={code}
                hint="30 分钟内有效，只能兑换一次；兑换后旧令牌立即失效。"
              />
            )}

            <div>
              <h3 className="agw-mini-title">历史执行</h3>
              {detail.assignments.length === 0 ? (
                <p className="agw-muted">还没有分配过任务。</p>
              ) : (
                <ul className="agw-history">
                  {detail.assignments.slice(0, 8).map((assignment) => (
                    <li key={assignment.id}>
                      <span className="agw-mono agw-ticket-id">{assignment.ticketId}</span>
                      <span className="agw-history-title">{assignment.title}</span>
                      <StatusBadge {...statusOf(ASSIGNMENT_STATUS, assignment.status)} />
                      <span className="agw-history-time">{relTime(assignment.updatedAt)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <div>
              <h3 className="agw-mini-title">表现</h3>
              <div className="agw-metrics">
                <div className="agw-metric">
                  <span className="agw-metric-label">成功率</span>
                  <span className="agw-metric-value">{percentText(executor.stats.successRate)}</span>
                </div>
                <div className="agw-metric">
                  <span className="agw-metric-label">平均耗时</span>
                  <span className="agw-metric-value">
                    {executor.stats.avgMinutes === null ? "—" : `${executor.stats.avgMinutes} 分钟`}
                  </span>
                </div>
                <div className="agw-metric">
                  <span className="agw-metric-label">返工</span>
                  <span className="agw-metric-value">{executor.stats.reworkCount}</span>
                </div>
                <div className="agw-metric">
                  <span className="agw-metric-label">上报成本</span>
                  <span className="agw-metric-value">{money(executor.stats.totalCostUsd)}</span>
                </div>
              </div>
            </div>
          </div>
        )}
      </Drawer>
      <Confirm
        open={confirmRemove}
        title="删除这个执行器？"
        description={
          <>
            执行器 <strong>{executor?.name}</strong> 的记录会被删除，它已运行的任务留在任务中心。
            如果只是不想让它继续领任务，用「停用」或「撤销授权」。
          </>
        }
        confirmLabel="删除"
        confirmVariant="danger"
        busy={busy}
        onConfirm={() => void remove()}
        onClose={() => setConfirmRemove(false)}
      />
    </>
  );
}

/** Which trigger starts this executor's sessions, and whether it stops for a human before submitting. */
function RuntimeEditor({
  runtime,
  busy,
  onSave,
}: {
  runtime: ExecutorRuntime;
  busy: boolean;
  onSave: (next: Record<string, unknown>) => void;
}) {
  const [mode, setMode] = useState(runtime.mode);
  const [resumeSession, setResumeSession] = useState(runtime.resumeSession);
  const [pullSeconds, setPullSeconds] = useState(String(runtime.pullSeconds));
  const [approvalRequired, setApprovalRequired] = useState(runtime.approvalRequired);

  useEffect(() => {
    setMode(runtime.mode);
    setResumeSession(runtime.resumeSession);
    setPullSeconds(String(runtime.pullSeconds));
    setApprovalRequired(runtime.approvalRequired);
  }, [runtime.mode, runtime.resumeSession, runtime.pullSeconds, runtime.approvalRequired]);

  return (
    <div>
      <h3 className="agw-mini-title">运行模式</h3>
      <div className="agw-form">
        <Field
          label="新任务的启动方式"
          htmlFor="agw-runtime-mode"
          hint={RUN_MODE_HINTS[mode] ?? `长轮询单次最长等待 ${runtime.eventWaitSeconds} 秒。`}
        >
          <Select id="agw-runtime-mode" value={mode} onChange={(event) => setMode(event.target.value)}>
            {MODE_OPTIONS.map((option) => (
              <option key={option} value={option}>
                {RUN_MODE_LABELS[option] ?? option}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="定时拉取间隔（秒）" htmlFor="agw-runtime-pull" hint="只对「定时拉取」模式有效；事件模式用长轮询。">
          <Input
            id="agw-runtime-pull"
            type="number"
            min={30}
            max={3600}
            value={pullSeconds}
            onChange={(event) => setPullSeconds(event.target.value)}
          />
        </Field>
        <label className="agw-switch-row">
          <Switch checked={resumeSession} onChange={(checked: boolean) => setResumeSession(checked)} />
          <span>
            返工时续用上一次的外部会话
            <span className="agw-hint">领取答复会带上 resumeSessionId，执行器用同一个会话接着改。</span>
          </span>
        </label>
        <label className="agw-switch-row">
          <Switch checked={approvalRequired} onChange={(checked: boolean) => setApprovalRequired(checked)} />
          <span>
            提交前需要人工批准
            <span className="agw-hint">执行器停下等你批准；等待期间不占租约、不计入任务超时。</span>
          </span>
        </label>
        <div className="agw-inline-actions">
          <Button
            size="sm"
            type="button"
            loading={busy}
            onClick={() =>
              onSave({
                mode,
                resumeSession,
                pullSeconds: Number(pullSeconds),
                approvalRequired,
              })
            }
          >
            保存运行模式
          </Button>
        </div>
      </div>
    </div>
  );
}
