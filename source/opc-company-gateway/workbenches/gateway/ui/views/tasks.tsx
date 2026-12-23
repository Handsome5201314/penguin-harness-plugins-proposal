import { useEffect, useMemo, useState } from "react";
import { Badge, Button, Input, Select, Textarea } from "@prismshadow/penguin-ui";
import {
  Confirm,
  CopyField,
  Dialog,
  Drawer,
  Empty,
  Failure,
  Field,
  FilterChips,
  KeyValue,
  Loading,
  Panel,
  StatusBadge,
  useNow,
} from "../components.js";
import { apiGet, apiSend, nativeMove, nativeProgress } from "../api.js";
import { closeLoop } from "../collaboration.js";
import { HelpQueue } from "./collaboration.js";
import {
  ASSIGNMENT_STATUS,
  KIND_LABELS,
  RUN_MODE_LABELS,
  clockOf,
  money,
  relTime,
  shortId,
  statusOf,
  TICKET_STATUS,
} from "../format.js";
import type { Assignment, AssignmentRow, ExecutorView, NativeTicket, StatusBody } from "../types.js";

export type TaskFilter = "waiting" | "blocked" | "all" | "starting" | "pending" | "running" | "approval" | "submitted" | "rework" | "ended";

const FILTERS: Record<TaskFilter, (item: AssignmentRow) => boolean> = {
  all: () => true,
  waiting: (item) => item.status === "waiting",
  blocked: (item) => item.status === "blocked",
  starting: (item) => item.status === "starting",
  pending: (item) => item.status === "pending",
  running: (item) => item.status === "claimed" || item.status === "in_progress",
  approval: (item) => item.status === "awaiting_approval",
  submitted: (item) => item.status === "submitted",
  rework: (item) => item.status === "rework",
  ended: (item) => ["accepted", "failed", "cancelled", "expired"].includes(item.status),
};

export function TasksView({
  initialId,
  status,
  assignments,
  executors,
  tickets,
  ticketsError,
  filter,
  onFilterChange,
  onRefresh,
  notify,
  creating,
  onCreatingChange,
}: {
  initialId: string | null;
  status: StatusBody;
  assignments: AssignmentRow[];
  executors: ExecutorView[];
  tickets: NativeTicket[];
  ticketsError: string | null;
  filter: TaskFilter;
  onFilterChange: (filter: TaskFilter) => void;
  onRefresh: () => Promise<void>;
  notify: (message: string, tone?: "ok" | "error") => void;
  creating: boolean;
  onCreatingChange: (open: boolean) => void;
}) {
  useNow(20_000);
  const [openId, setOpenId] = useState<string | null>(initialId);
  const rows = useMemo(() => assignments.filter(FILTERS[filter]), [assignments, filter]);

  return (
    <div className="agw-view">
      <header className="agw-view-head">
        <div>
          <h1 className="agw-view-title">任务中心</h1>
          <p className="agw-view-sub">
            每个外部任务都挂在一张原生工单上；验收与返工写回原生工单，应用只保存运行记录。
          </p>
        </div>
        <Button variant="primary" type="button" onClick={() => onCreatingChange(true)}>
          新建任务
        </Button>
      </header>

      <HelpQueue rows={assignments} executors={executors} settings={status.settings} open={setOpenId} refresh={onRefresh} notify={notify}/>
      <Panel>
        <div className="agw-toolbar">
          <FilterChips<TaskFilter>
            value={filter}
            onChange={onFilterChange}
            label="按状态筛选任务"
            options={[
              { value: "all", label: "全部", count: assignments.length },
              { value: "waiting", label: "等待协作", count: assignments.filter(FILTERS.waiting).length },
              { value: "blocked", label: "等待前置", count: assignments.filter(FILTERS.blocked).length },
              { value: "starting", label: "启动中", count: assignments.filter(FILTERS.starting).length },
              { value: "pending", label: "待领取", count: assignments.filter(FILTERS.pending).length },
              { value: "running", label: "执行中", count: assignments.filter(FILTERS.running).length },
              { value: "approval", label: "待审批", count: assignments.filter(FILTERS.approval).length },
              { value: "submitted", label: "待验收", count: assignments.filter(FILTERS.submitted).length },
              { value: "rework", label: "返工", count: assignments.filter(FILTERS.rework).length },
              { value: "ended", label: "已结束", count: assignments.filter(FILTERS.ended).length },
            ]}
          />
        </div>

        {rows.length === 0 ? (
          <Empty
            title={assignments.length === 0 ? "还没有外部任务" : "这个筛选下没有任务"}
            description={
              assignments.length === 0
                ? "把一张原生工单指派给执行器，它领取后就会出现在这里。"
                : "换一个筛选条件看看。"
            }
            action={
              assignments.length === 0 ? (
                <Button type="button" onClick={() => onCreatingChange(true)}>
                  新建任务
                </Button>
              ) : undefined
            }
          />
        ) : (
          <div className="agw-table-wrap">
            <table className="agw-table">
              <thead>
                <tr>
                  <th scope="col">原生工单</th>
                  <th scope="col">执行器</th>
                  <th scope="col">状态</th>
                  <th scope="col">尝试</th>
                  <th scope="col">租约</th>
                  <th scope="col">更新</th>
                  <th scope="col" className="agw-num">
                    成本
                  </th>
                  <th scope="col" />
                </tr>
              </thead>
              <tbody>
                {rows.map((item) => (
                  <tr key={item.id}>
                    <td>
                      <div className="agw-ticket-cell">
                        <span className="agw-mono agw-ticket-id">{item.ticketId}</span>
                        <span className="agw-ticket-title">{item.title}</span>
                      </div>
                      <div className="agw-subtle">
                        原生状态：
                        {item.ticketStatus
                          ? statusOf(TICKET_STATUS, item.ticketStatus).label
                          : "工单已不在磁盘上"}
                      </div>
                    </td>
                    <td>
                      <div>{item.executorName}</div>
                      <div className="agw-subtle">{item.executorOnline ? "在线" : "离线"}</div>
                    </td>
                    <td>
                      <StatusBadge {...statusOf(ASSIGNMENT_STATUS, item.status)} />
                    </td>
                    <td className="agw-tabular">第 {item.attempt} 次</td>
                    <td>
                      {item.leaseUntil ? (
                        <span className="agw-subtle">到 {clockOf(item.leaseUntil)}</span>
                      ) : (
                        <span className="agw-muted">—</span>
                      )}
                    </td>
                    <td>
                      <span className="agw-subtle">{relTime(item.updatedAt)}</span>
                    </td>
                    <td className="agw-num agw-tabular">{money(item.result?.usage.costUsd ?? 0)}</td>
                    <td className="agw-row-actions">
                      <Button size="xs" variant="ghost" type="button" onClick={() => setOpenId(item.id)}>
                        查看
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>

      <NewAssignmentDialog
        open={creating}
        onClose={() => onCreatingChange(false)}
        tickets={tickets}
        ticketsError={ticketsError}
        executors={executors}
        onCreated={() => {
          void onRefresh();
          notify("任务已分配，等待执行器领取。");
        }}
      />

      <TaskDrawer
        assignmentId={openId}
        status={status}
        executors={executors}
        onClose={() => setOpenId(null)}
        onRefresh={onRefresh}
        notify={notify}
      />
    </div>
  );
}

function NewAssignmentDialog({
  open,
  onClose,
  tickets,
  ticketsError,
  executors,
  onCreated,
}: {
  open: boolean;
  onClose: () => void;
  tickets: NativeTicket[];
  ticketsError: string | null;
  executors: ExecutorView[];
  onCreated: () => void;
}) {
  const [query, setQuery] = useState("");
  const [ticketId, setTicketId] = useState<string | null>(null);
  const [executorId, setExecutorId] = useState<string>("");
  const [helperId,setHelperId]=useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const activeExecutors = executors.filter((item) => item.status === "active");
  const visibleTickets = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return tickets
      .filter((ticket) => (needle ? `${ticket.ticketId} ${ticket.title}`.toLowerCase().includes(needle) : true))
      .slice(0, 40);
  }, [tickets, query]);

  useEffect(() => {
    if (!open) {
      setQuery("");
      setTicketId(null);
      setExecutorId("");
      setHelperId("");
      setNote("");
      setError(null);
      setBusy(false);
    }
  }, [open]);

  const submit = async (): Promise<void> => {
    if (!ticketId) {
      setError("请选择一张原生工单。");
      return;
    }
    if (!executorId) {
      setError("请选择执行器。");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const body=await apiSend<{assignment:Assignment}>("/assignments", { ticketId, executorId, helperId, note, actor: "user:console" });
      if (helperId) {
        try { sessionStorage.setItem("agw-help:"+body.assignment.id,helperId); } catch { /* manual dispatch remains available */ }
      }
      onCreated();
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
      title="新建外部任务"
      description="原工单负责人继续负责验收。这里仅指定执行工具，不改变员工、岗位或原单归属。"
      onClose={onClose}
      footer={
        <div className="agw-modal-foot">
          <Button variant="ghost" type="button" onClick={onClose}>
            取消
          </Button>
          <Button variant="primary" type="button" loading={busy} onClick={() => void submit()}>
            分配
          </Button>
        </div>
      }
    >
      <div className="agw-form">
        <Field label="选择原生工单">
          <Input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="搜索工单编号或标题"
            aria-label="搜索工单"
          />
          {ticketsError && <p className="agw-field-error">{ticketsError}</p>}
          <div className="agw-ticket-picker" role="listbox" aria-label="原生工单">
            {visibleTickets.length === 0 ? (
              <p className="agw-muted agw-picker-empty">没有可选的工单。</p>
            ) : (
              visibleTickets.map((ticket) => {
                const busyWith = ticket.assignment;
                const disabled = Boolean(busyWith);
                return (
                  <button
                    key={ticket.ticketId}
                    type="button"
                    role="option"
                    aria-selected={ticketId === ticket.ticketId}
                    disabled={disabled}
                    className={`agw-picker-row${ticketId === ticket.ticketId ? " is-selected" : ""}`}
                    onClick={() => setTicketId(ticket.ticketId)}
                  >
                    <span className="agw-mono agw-ticket-id">{ticket.ticketId}</span>
                    <span className="agw-picker-title">{ticket.title}</span>
                    <StatusBadge {...statusOf(TICKET_STATUS, ticket.status)} />
                    {disabled && <span className="agw-subtle">已有外部任务</span>}
                  </button>
                );
              })
            )}
          </div>
        </Field>
        <Field label="指定执行器" htmlFor="agw-executor">
          <Select id="agw-executor" value={executorId} onChange={(event) => {setExecutorId(event.target.value);setHelperId("");}}>
            <option value="">选择一个已授权的执行器</option>
            {activeExecutors.map((executor) => (
              <option key={executor.id} value={executor.id}>
                {executor.name} · {KIND_LABELS[executor.kind] ?? executor.kind}
                {executor.online ? "（在线）" : "（离线）"}
              </option>
            ))}
          </Select>
          {activeExecutors.length === 0 && (
            <p className="agw-field-error">没有已授权的执行器，先在「执行器管理」里完成接入。</p>
          )}
        </Field>
        {activeExecutors.some(e=>e.id===executorId && e.kind==="codex") && (
          <Field label="WorkBuddy 协作" htmlFor="agw-helper">
            <Select id="agw-helper" value={helperId} onChange={e=>setHelperId(e.target.value)}>
              <option value="">收到协作申请后，由我确认派单</option>
              {activeExecutors.filter(e=>e.kind==="workbuddy" && ["event","session-resume"].includes(e.runtime.mode)).map(e=>
                <option key={e.id} value={e.id}>允许自动派给 {e.name} 一次{e.online?"":"（等待上线）"}</option>)}
            </Select>
            <p className="agw-hint">自动派单使用当前登录页的权限。请保持此页面打开，关闭后可在任务中心手动续派。子单仍需验收。</p>
          </Field>
        )}
        <Field label="给执行器的说明" htmlFor="agw-note">
          <Textarea
            id="agw-note"
            rows={2}
            value={note}
            onChange={(event) => setNote(event.target.value)}
            placeholder="重点、边界、参考材料的位置"
          />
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

function TaskDrawer({
  assignmentId,
  status,
  executors,
  onClose,
  onRefresh,
  notify,
}: {
  assignmentId: string | null;
  status: StatusBody;
  executors: ExecutorView[];
  onClose: () => void;
  onRefresh: () => Promise<void>;
  notify: (message: string, tone?: "ok" | "error") => void;
}) {
  const [row, setRow] = useState<AssignmentRow | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const [approvalToken, setApprovalToken] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<null | "rework" | "cancel" | "recover">(null);
  const settings = status.settings;

  const load = async (): Promise<void> => {
    if (!assignmentId) return;
    setError(null);
    try {
      const body = await apiGet<{ ok: true; assignments: AssignmentRow[] }>("/assignments");
      const found = body.assignments.find((item) => item.id === assignmentId) ?? null;
      setRow(found);
      if (!found) setError("这个任务已经不在记录里。");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  useEffect(() => {
    setRow(null);
    setNote("");
    setApprovalToken(null);
    setConfirm(null);
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [assignmentId]);

  const after = async (message: string): Promise<void> => {
    await onRefresh();
    await load();
    setNote("");
    setConfirm(null);
    notify(message);
  };

  const accept = async (): Promise<void> => {
    if (!row) return;
    setBusy("accept");
    try {
      await closeLoop(settings,row,note.trim());
      await after("已验收，原生工单已标记完成。");
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), "error");
    } finally {
      setBusy(null);
    }
  };

  const rework = async (): Promise<void> => {
    if (!row) return;
    if (note.trim().length === 0) {
      notify("返工必须写清要改什么。", "error");
      return;
    }
    setBusy("rework");
    try {
      await nativeProgress(settings, row.ticketId, `返工要求：${note.trim()}`);
      if (row.ticketStatus !== "in_progress") {
        await nativeMove(settings, row.ticketId, "in_progress", "验收退回：需要返工");
      }
      await apiSend(`/assignments/${row.id}/rework`, { note: note.trim(), actor: "user:console" });
      await after("已退回返工，执行器会在下次领取时看到意见。");
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), "error");
    } finally {
      setBusy(null);
    }
  };

  const cancel = async (): Promise<void> => {
    if (!row) return;
    setBusy("cancel");
    try {
      await apiSend(`/assignments/${row.id}/cancel`, {
        reason: note.trim() || "由控制台取消",
        actor: "user:console",
      });
      await after("任务已取消；原生工单未改动。");
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), "error");
    } finally {
      setBusy(null);
    }
  };

  const syncProgress = async (): Promise<void> => {
    if (!row) return;
    const latest = row.progress[row.progress.length - 1];
    if (!latest) return;
    setBusy("sync");
    try {
      await nativeProgress(settings, row.ticketId, `外部执行器进度：${latest.text}`);
      await after("已写入原生工单进度。");
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), "error");
    } finally {
      setBusy(null);
    }
  };

  const launch = async (): Promise<void> => {
    if (!row) return;
    setBusy("launch");
    try {
      await apiSend(`/assignments/${row.id}/launch`, { note: note.trim(), actor: "user:console" });
      await after("已请求立即启动：执行器会在事件流里收到启动事件。");
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), "error");
    } finally {
      setBusy(null);
    }
  };

  const approve = async (): Promise<void> => {
    if (!row) return;
    setBusy("approve");
    try {
      const body = await apiSend<{ approvalToken: string; expiresAt: string }>(
        `/assignments/${row.id}/approve`,
        { note: note.trim(), actor: "user:console" },
      );
      setApprovalToken(body.approvalToken);
      await after("已批准提交；一次性凭证只显示这一次。");
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), "error");
    } finally {
      setBusy(null);
    }
  };

  const recover = async (): Promise<void> => {
    if (!row) return;
    setBusy("recover");
    try {
      await apiSend(`/assignments/${row.id}/recover`, {
        reason: note.trim() || "人工回收：执行器没有继续推进。",
        actor: "user:console",
      });
      await after("已回收：任务回到待领取，可以重新启动。");
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), "error");
    } finally {
      setBusy(null);
    }
  };

  const wake = async (): Promise<void> => {
    if (!row) return;
    setBusy("wake");
    try {
      const body = await apiSend<{ wake: { woken: boolean; skipped: string | null } }>(
        `/assignments/${row.id}/wake`,
        { reason: "manual", actor: "user:console" },
      );
      notify(body.wake.woken ? "已唤醒 CEO。" : body.wake.skipped ?? "未唤醒。", body.wake.woken ? "ok" : "error");
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), "error");
    } finally {
      setBusy(null);
    }
  };

  const executor = row ? executors.find((item) => item.id === row.executorId) : undefined;
  const decided = row ? ["submitted", "accepted", "rework"].includes(row.status) : false;

  return (
    <>
      <Drawer
        open={assignmentId !== null}
        title={row ? row.title : "任务"}
        subtitle={row ? `${row.ticketId} · ${row.id}` : assignmentId ?? undefined}
        onClose={onClose}
        footer={
          row ? (
            <div className="agw-drawer-actions">
              {["pending", "rework", "expired"].includes(row.status) && (
                <Button variant="primary" type="button" size="sm" loading={busy === "launch"} onClick={() => void launch()}>
                  立即启动
                </Button>
              )}
              {row.status === "awaiting_approval" && (
                <Button variant="primary" type="button" size="sm" loading={busy === "approve"} onClick={() => void approve()}>
                  批准提交
                </Button>
              )}
              {["starting", "claimed", "in_progress", "awaiting_approval"].includes(row.status) && (
                <Button type="button" size="sm" variant="secondary" onClick={() => setConfirm("recover")}>
                  回收任务
                </Button>
              )}
              {row.status==="accepted" && row.result && row.ticketStatus!=="done" && (
                <Button variant="primary" size="sm" type="button" loading={busy==="accept"} onClick={()=>void accept()}>补写原单并核对</Button>
              )}
              {row.status === "submitted" && (
                <>
                  <Button variant="primary"
                    type="button"
                    size="sm"
                    loading={busy === "accept"}
                    onClick={() => void accept()}
                  >
                    验收通过
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    onClick={() => setConfirm("rework")}
                  >
                    要求返工
                  </Button>
                </>
              )}
              {!["accepted", "cancelled"].includes(row.status) && (
                <Button type="button" size="sm" variant="ghost" onClick={() => setConfirm("cancel")}>
                  取消任务
                </Button>
              )}
              <Button type="button" size="sm" variant="ghost" loading={busy === "wake"} onClick={() => void wake()}>
                唤醒 CEO
              </Button>
            </div>
          ) : undefined
        }
      >
        {!row && !error && <Loading />}
        {error && <Failure message={error} onRetry={() => void load()} />}
        {row && (
          <div className="agw-stack">
            <div className="agw-inline-status">
              <StatusBadge {...statusOf(ASSIGNMENT_STATUS, row.status)} />
              {row.ticketStatus && <StatusBadge {...statusOf(TICKET_STATUS, row.ticketStatus)} />}
              <Badge tone="neutral" variant="outline" size="sm">
                第 {row.attempt} 次领取
              </Badge>
            </div>

            {row.collaboration && <div>
              <strong>WorkBuddy 协作</strong>
              <p>{row.collaboration.goal}</p>
              <p className="agw-hint">{row.collaboration.outcome ?? (row.collaboration.childId?"等待子单验收":"等待派单")}</p>
            </div>}
            {row.parentAssignmentId && <p className="agw-hint">协作子单 · 验收后将唤醒主任务 {row.parentAssignmentId}</p>}
            {row.status === "blocked" && (
              <div className="agw-note-box">
                <strong>等待前置工单</strong>
                <p className="agw-prose">{(row.dependencies ?? []).join("、") || "正在核对项目中心依赖"}</p>
                <p className="agw-hint">前置全部完成后由网关自动唤醒，不需要再次点“立即启动”。</p>
              </div>
            )}
            {row.routing && (
              <p className="agw-hint">
                智能路由：{row.routing.requiredCapabilities.join("、")} · 分数 {row.routing.score} · {row.routing.summary}
              </p>
            )}
            <KeyValue
              rows={[
                ["执行器", executor ? `${executor.name}（${executor.online ? "在线" : "离线"}）` : row.executorName],
                [
                  "运行模式",
                  row.runtimeMode ? RUN_MODE_LABELS[row.runtimeMode] ?? row.runtimeMode : "—",
                ],
                ["创建", `${clockOf(row.createdAt)} · ${row.createdBy}`],
                ["最近更新", `${clockOf(row.updatedAt)}（${relTime(row.updatedAt)}）`],
                ["租约", row.leaseUntil ? `到 ${clockOf(row.leaseUntil)}` : "未持有"],
                ["截止", row.expiresAt ? clockOf(row.expiresAt) : "—"],
                [
                  "启动请求",
                  row.launch
                    ? `${clockOf(row.launch.at)} · ${row.launch.by} · 领取期限 ${clockOf(row.launch.ackBy)}`
                    : "—",
                ],
                [
                  "外部会话",
                  row.externalSessionId ? (
                    <span className="agw-mono" title={row.externalSessionId}>
                      {shortId(row.externalSessionId)}
                    </span>
                  ) : (
                    "—"
                  ),
                ],
                [
                  "审批",
                  row.approval
                    ? row.approval.grantedAt
                      ? `已批准 · ${clockOf(row.approval.grantedAt)} · ${row.approval.grantedBy ?? ""}`
                      : `等待批准 · 截止 ${clockOf(row.approval.deadlineAt)}`
                    : "—",
                ],
                ["外部运行", row.lastRunId ?? "—"],
              ]}
            />

            {row.goal && (
              <div>
                <h3 className="agw-mini-title">原生工单目标</h3>
                <p className="agw-prose">{row.goal}</p>
              </div>
            )}
            {row.acceptance && (
              <div>
                <h3 className="agw-mini-title">验收标准</h3>
                <p className="agw-prose">{row.acceptance}</p>
              </div>
            )}

            {row.status === "awaiting_approval" && (
              <div className="agw-note-box">
                <h3 className="agw-mini-title">等待你批准</h3>
                <p className="agw-prose">
                  {row.approval?.reason || "执行器完成了工作，提交成果前需要公司点头。"}
                </p>
                {row.approval?.summary && <p className="agw-prose">{row.approval.summary}</p>}
                <p className="agw-hint">
                  截止 {clockOf(row.approval?.deadlineAt ?? null)}；等待审批不占租约、不计入任务超时，批准后执行器
                  会自动取回一次性凭证并提交。
                </p>
                <label className="agw-mini-title" htmlFor="agw-approval-note">
                  批准意见（可选）
                </label>
                <Textarea
                  id="agw-approval-note"
                  rows={2}
                  value={note}
                  onChange={(event) => setNote(event.target.value)}
                  placeholder="批准的理由、边界或后续要求"
                />
              </div>
            )}

            {approvalToken && (
              <CopyField
                label="一次性批准凭证（只显示一次）"
                value={approvalToken}
                hint="执行器在下一次取回审批状态时自动拿到它；提交成果时要同时带上当前版本号与这个凭证。"
              />
            )}

            {row.status === "submitted" && (
              <div className="agw-note-box">
                <label className="agw-mini-title" htmlFor="agw-review-note">
                  验收意见
                </label>
                <Textarea
                  id="agw-review-note"
                  rows={3}
                  value={note}
                  onChange={(event) => setNote(event.target.value)}
                  placeholder="通过时写入工单结果；返工时必须写清要改什么。"
                />
              </div>
            )}

            <div>
              <h3 className="agw-mini-title">外部进度</h3>
              {row.progress.length === 0 ? (
                <p className="agw-muted">执行器还没有上报进度。</p>
              ) : (
                <>
                  <ol className="agw-timeline">
                    {row.progress
                      .slice()
                      .reverse()
                      .map((entry, index) => (
                        <li key={index}>
                          <span className="agw-timeline-time">{clockOf(entry.at)}</span>
                          <span className="agw-timeline-text">
                            {entry.text}
                            {typeof entry.percent === "number" ? `（${entry.percent}%）` : ""}
                          </span>
                        </li>
                      ))}
                  </ol>
                  <Button
                    size="xs"
                    variant="secondary"
                    type="button"
                    loading={busy === "sync"}
                    onClick={() => void syncProgress()}
                  >
                    把最新进度写入原生工单
                  </Button>
                </>
              )}
            </div>

            {row.result && (
              <div>
                <h3 className="agw-mini-title">提交的成果</h3>
                <p className="agw-prose">{row.result.summary}</p>
                {row.result.artifacts.length > 0 && (
                  <ul className="agw-path-list">
                    {row.result.artifacts.map((artifact) => (
                      <li key={artifact.path}>
                        <span className="agw-mono">{artifact.path}</span>
                        {artifact.note && <span className="agw-muted"> · {artifact.note}</span>}
                      </li>
                    ))}
                  </ul>
                )}
                {row.result.links.length > 0 && (
                  <ul className="agw-path-list">
                    {row.result.links.map((link) => (
                      <li key={link}>
                        <a href={link} target="_blank" rel="noreferrer noopener">
                          {link}
                        </a>
                      </li>
                    ))}
                  </ul>
                )}
                <p className="agw-hint">
                  {row.result.usageReported
                    ? `用量：${row.result.usage.minutes} 分钟 · ${money(row.result.usage.costUsd)} · ${row.result.usage.tokens.toLocaleString("zh-CN")} tokens（执行器自报，账单按它结算）`
                    : "执行器没有报用量：账单上这一行标为「未报」，按 0 结算之前先向它索取实际用量。"}
                </p>
              </div>
            )}

            {row.failure && (
              <div>
                <h3 className="agw-mini-title">失败与阻塞</h3>
                <p className="agw-prose agw-danger-text">{row.failure.reason}</p>
                <p className="agw-hint">{clockOf(row.failure.at)}</p>
              </div>
            )}

            {row.feedback.length > 0 && (
              <div>
                <h3 className="agw-mini-title">验收记录</h3>
                <ol className="agw-timeline">
                  {row.feedback
                    .slice()
                    .reverse()
                    .map((entry, index) => (
                      <li key={index}>
                        <span className="agw-timeline-time">{clockOf(entry.at)}</span>
                        <span className="agw-timeline-text">
                          {entry.decision === "accept" ? "通过" : entry.decision === "rework" ? "返工" : "失败"}
                          {entry.note ? `：${entry.note}` : ""}
                        </span>
                      </li>
                    ))}
                </ol>
              </div>
            )}

            {decided && row.status === "accepted" && (
              <p className="agw-hint">{row.ticketStatus === "done"
                ? "网关已验收，原工单已完成。可在「组织与工具」核对交付摘要。"
                : "网关已验收，但原工单尚未核实完成。请检查原单和回写记录。"}</p>
            )}
          </div>
        )}
      </Drawer>

      <Confirm
        open={confirm === "rework"}
        title="退回返工"
        description={
          <>
            返工会把意见写进原生工单进度，并把工单退回「进行中」；执行器下次领取时能看到意见。
            请先在验收意见里写清要改什么。
          </>
        }
        confirmLabel="确认返工"
        busy={busy === "rework"}
        onConfirm={() => void rework()}
        onClose={() => setConfirm(null)}
      />
      <Confirm
        open={confirm === "cancel"}
        title="取消这个外部任务？"
        description="只取消应用里的外部任务记录，不改动原生工单；需要改工单请在工单页面操作。"
        confirmLabel="取消任务"
        confirmVariant="danger"
        busy={busy === "cancel"}
        onConfirm={() => void cancel()}
        onClose={() => setConfirm(null)}
      />
      <Confirm
        open={confirm === "recover"}
        title="把这个任务回收？"
        description="执行器可能已经卡住：回收会结束它当前的运行、清掉租约与启动请求，把任务放回待领取；进度、成果与审计记录都保留，之后可以再「立即启动」。"
        confirmLabel="回收任务"
        busy={busy === "recover"}
        onConfirm={() => void recover()}
        onClose={() => setConfirm(null)}
      />
    </>
  );
}
