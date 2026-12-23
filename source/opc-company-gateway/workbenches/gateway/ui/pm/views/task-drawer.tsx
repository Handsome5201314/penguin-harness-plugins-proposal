/**
 * One task, opened where it was found: the drawer every screen uses.
 *
 * The task is a native organization ticket. What a person can change here is split the same way
 * the company already splits it: the ticket's own state goes through the organization's API, the
 * run of it through Agent Gateway, and the plan around it (project, milestone, dependencies,
 * estimates) through this app. Nothing is edited twice.
 */
import { useMemo, useState } from "react";
import { Badge, Button, Drawer, Input, Select, Textarea, toastError } from "@prismshadow/penguin-ui";
import { useApp } from "../app.js";
import { ColumnMark, Meta } from "../components.js";
import { ASSIGNMENT_LABEL, ASSIGNMENT_TONE, COLUMN_LABEL, COLUMN_TO_TICKET, columnAfterMove, dueLabel, duration, money, principalLabel, relative, sameStatusReason } from "../format.js";
import { PRIORITIES } from "../types.js";
import type { TicketView } from "../types.js";

export function TaskDrawer({ ticketId, onClose }: { ticketId: string | null; onClose: () => void }) {
  const { snap, names, actor, hub, org, gateway, perform, reload, go } = useApp();
  const view: TicketView | undefined = snap.derived.ticketViews.find((item) => item.ticket.ticketId === ticketId);
  const plan = snap.plans.find((item) => item.ticketId === ticketId);
  const project = snap.projects.find((item) => item.id === (view?.projectId ?? plan?.projectId));
  const milestones = snap.milestones.filter((item) => item.projectId === project?.id);
  const assignments = gateway.assignments.filter((item) => item.ticketId === ticketId);
  const approvals = snap.approvals.filter((item) => item.ticketId === ticketId);
  const blockers = snap.blockers.filter((item) => item.ticketId === ticketId);

  const [busy, setBusy] = useState(false);
  const [progressText, setProgressText] = useState("");
  const [blockReason, setBlockReason] = useState("");
  const [planDraft, setPlanDraft] = useState<{ milestoneId: string; estimateHours: string; estimateCostUsd: string; deliverable: string; notes: string } | null>(null);
  const [depToAdd, setDepToAdd] = useState("");
  const [executorId, setExecutorId] = useState("");
  const [dispatchNote, setDispatchNote] = useState("");
  const [confirmUnplan, setConfirmUnplan] = useState(false);

  const ownerOptions = useMemo(() => {
    const rows = snap.chart.map((item) => ({ value: `agent:${item.agentId}`, label: `${item.name} · ${item.title}` }));
    return [{ value: actor, label: `${principalLabel(actor, names)}（我）` }, ...rows];
  }, [snap.chart, names, actor]);

  if (!ticketId || !view) {
    return <Drawer open={false} title="任务" onClose={onClose} children={null} />;
  }

  const ticket = view.ticket;
  const acceptance = approvals.find((item) => item.kind === "acceptance" && item.status === "approved");
  const pendingExecution = approvals.find((item) => item.kind === "execution" && item.status === "pending");
  const running = assignments.find((item) => ["claimed", "in_progress", "starting", "awaiting_approval"].includes(item.status));
  const due = dueLabel(ticket.due);

  const guard = async (work: () => Promise<unknown>, done: string) => {
    setBusy(true);
    const ok = await perform(work, done);
    setBusy(false);
    return ok;
  };

  const moveTo = async (column: string) => {
    const target = COLUMN_TO_TICKET[column];
    if (column === "blocked") {
      toastError("「阻塞」不是工单状态：在下面填原因并标记阻塞，工单会留在原地并带上阻塞标记。");
      return;
    }
    if (!target) return;
    if (column === "done" && !acceptance) {
      toastError("没有验收通过就不能把任务标成完成。先提交成果验收，由负责人或 CEO 批准。");
      return;
    }
    if (target === ticket.status) {
      toastError(sameStatusReason(ticket.blocked));
      return;
    }
    const landed = columnAfterMove(column, view.unmet.length);
    await guard(() => org!.move(ticket.ticketId, target, `项目中心：移动到${COLUMN_LABEL[column]}`), `任务已移动到${COLUMN_LABEL[landed]}`);
  };

  const planValues = planDraft ?? {
    milestoneId: plan?.milestoneId ?? "",
    estimateHours: plan?.estimateHours ? String(plan.estimateHours) : "",
    estimateCostUsd: plan?.estimateCostUsd ? String(plan.estimateCostUsd) : "",
    deliverable: plan?.deliverable ?? "",
    notes: plan?.notes ?? "",
  };

  return (
    <Drawer open title={ticket.title} onClose={onClose} widthClass="max-w-2xl">
      <div className="pm-drawer">
        <div className="pm-drawer-head">
          <div className="pm-drawer-marks">
            <ColumnMark column={view.column} />
            <Badge tone={ticket.priority === "P0" ? "danger" : ticket.priority === "P1" ? "attention" : "neutral"} variant="soft" size="sm">
              {ticket.priority}
            </Badge>
            {ticket.blocked ? (
              <Badge tone="danger" variant="soft" size="sm">
                阻塞中
              </Badge>
            ) : null}
            <span className="pm-muted">{ticket.ticketId}</span>
          </div>
          <span className="pm-muted" data-tone={due.tone}>
            {due.text}
          </span>
        </div>

        {project ? (
          <button
            type="button"
            className="pm-link-row"
            onClick={() => {
              onClose();
              go(`/project/${project.id}`);
            }}
          >
            {project.name} · 回到项目
          </button>
        ) : (
          <p className="pm-notice">这个工单还没有归入任何项目。选一个项目把它放进计划，看板与甘特图才会显示它。</p>
        )}

        <section className="pm-drawer-section">
          <h4 className="pm-h4">任务状态</h4>
          <div className="pm-chip-row">
            {snap.boardColumns.map((column) => (
              <button
                key={column}
                type="button"
                className="pm-chip"
                data-active={view.column === column ? "true" : undefined}
                disabled={busy || view.column === column}
                onClick={() => void moveTo(column)}
                title={column === "blocked" ? "用下面的「标记阻塞」" : `移到${COLUMN_LABEL[column]}`}
              >
                {COLUMN_LABEL[column]}
              </button>
            ))}
          </div>
          <p className="pm-caption">
            状态写在原生工单上（{ticket.status}），项目中心不另存一份。{view.unmet.length > 0 ? `前置任务未完成：${view.unmet.join("、")}` : ""}
          </p>
        </section>

        <section className="pm-drawer-section">
          <h4 className="pm-h4">负责人</h4>
          <div className="pm-inline-actions">
            <Select
              size="sm"
              value={ticket.owner}
              onChange={(event) => void guard(() => org!.update(ticket.ticketId, { owner: event.target.value }), "负责人已更新")}
              aria-label="负责人"
            >
              {ownerOptions.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
              {ticket.owner && !ownerOptions.some((option) => option.value === ticket.owner) ? (
                <option value={ticket.owner}>{principalLabel(ticket.owner, names)}</option>
              ) : null}
            </Select>
            <Input
              size="sm"
              type="date"
              aria-label="截止日期"
              value={ticket.due ? ticket.due.slice(0, 10) : ""}
              onChange={(event) => void guard(() => org!.update(ticket.ticketId, { due: event.target.value || null }), "截止日期已更新")}
            />
          </div>
        </section>

        <section className="pm-drawer-section">
          <h4 className="pm-h4">计划</h4>
          <div className="pm-form-row">
            <Select
              label="所属项目"
              size="sm"
              value={project?.id ?? ""}
              onChange={(event) => {
                const nextProject = event.target.value;
                // 「未归入项目」 takes the ticket out of its plan, which is asked about below.
                if (!nextProject) {
                  setConfirmUnplan(true);
                  return;
                }
                void guard(
                  () => hub.savePlan(ticket.ticketId, { projectId: nextProject, dependencies: plan?.dependencies ?? [] }),
                  "已放入项目",
                ).then((ok) => {
                  if (ok) setPlanDraft((draft) => (draft ? { ...draft, milestoneId: "" } : draft));
                });
              }}
            >
              <option value="">未归入项目</option>
              {snap.projects.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
            </Select>
            <Select
              label="所属里程碑"
              size="sm"
              value={planValues.milestoneId}
              disabled={!project}
              onChange={(event) => setPlanDraft({ ...planValues, milestoneId: event.target.value })}
            >
              <option value="">未排里程碑</option>
              {milestones.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name} · {item.dueAt}
                </option>
              ))}
            </Select>
          </div>
          <div className="pm-form-row">
            <Input
              label="预计工时"
              size="sm"
              inputMode="decimal"
              value={planValues.estimateHours}
              onChange={(event) => setPlanDraft({ ...planValues, estimateHours: event.target.value.replace(/[^0-9.]/g, "") })}
            />
            <Input
              label="预计成本（USD）"
              size="sm"
              inputMode="decimal"
              value={planValues.estimateCostUsd}
              onChange={(event) => setPlanDraft({ ...planValues, estimateCostUsd: event.target.value.replace(/[^0-9.]/g, "") })}
            />
          </div>
          <Textarea
            label="交付物"
            size="sm"
            rows={2}
            value={planValues.deliverable}
            onChange={(event) => setPlanDraft({ ...planValues, deliverable: event.target.value })}
          />
          <Textarea
            label="备注"
            size="sm"
            rows={2}
            value={planValues.notes}
            onChange={(event) => setPlanDraft({ ...planValues, notes: event.target.value })}
          />
          <div className="pm-inline-actions">
            <Button
              variant="secondary"
              size="sm"
              loading={busy}
              disabled={!project}
              title={!project ? "先选一个项目" : undefined}
              onClick={() =>
                void guard(
                  () =>
                    hub.savePlan(ticket.ticketId, {
                      projectId: project?.id,
                      milestoneId: planValues.milestoneId,
                      estimateHours: Number(planValues.estimateHours || 0),
                      estimateCostUsd: Number(planValues.estimateCostUsd || 0),
                      deliverable: planValues.deliverable,
                      notes: planValues.notes,
                      dependencies: plan?.dependencies ?? [],
                    }),
                  "计划已保存",
                ).then((ok) => {
                  if (ok) setPlanDraft(null);
                })
              }
            >
              保存计划
            </Button>
            {plan && !confirmUnplan ? (
              <Button variant="ghost" size="sm" onClick={() => setConfirmUnplan(true)}>
                移出项目
              </Button>
            ) : null}
          </div>
          {plan && confirmUnplan ? (
            <div className="pm-notice" data-tone="attention" role="alert">
              移出项目会删掉这个任务的里程碑、工时、成本估算、交付物、备注和前置任务，其他任务也不再把它当作前置。工单本身保留。此操作不能撤销。
              <div className="pm-inline-actions">
                <Button
                  variant="secondary"
                  size="sm"
                  loading={busy}
                  onClick={() =>
                    void guard(() => hub.unplan(ticket.ticketId), "已移出项目计划").then((ok) => {
                      if (!ok) return;
                      setConfirmUnplan(false);
                      setPlanDraft(null);
                    })
                  }
                >
                  确认移出
                </Button>
                <Button variant="ghost" size="sm" disabled={busy} onClick={() => setConfirmUnplan(false)}>
                  取消
                </Button>
              </div>
            </div>
          ) : null}
        </section>

        <section className="pm-drawer-section">
          <h4 className="pm-h4">前置任务（Finish-to-Start）</h4>
          {view.dependencies.length === 0 ? (
            <p className="pm-caption">没有前置任务，可以随时开始。</p>
          ) : (
            <ul className="pm-plain-list">
              {view.dependencies.map((dep) => {
                const depView = snap.derived.ticketViews.find((item) => item.ticket.ticketId === dep);
                const done = depView?.ticket.status === "done";
                return (
                  <li key={dep}>
                    <span data-tone={done ? undefined : "attention"}>{depView?.ticket.title ?? dep}</span>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() =>
                        void guard(() => hub.savePlan(ticket.ticketId, { projectId: project?.id, dependencies: view.dependencies.filter((id) => id !== dep) }), "已移除依赖")
                      }
                    >
                      移除
                    </Button>
                  </li>
                );
              })}
            </ul>
          )}
          <div className="pm-inline-actions">
            <Select size="sm" value={depToAdd} onChange={(event) => setDepToAdd(event.target.value)} aria-label="选择前置任务">
              <option value="">选一个任务作为前置</option>
              {snap.derived.ticketViews
                .filter((item) => item.ticket.ticketId !== ticket.ticketId && item.projectId === project?.id)
                .map((item) => (
                  <option key={item.ticket.ticketId} value={item.ticket.ticketId}>
                    {item.ticket.title}
                  </option>
                ))}
            </Select>
            <Button
              variant="secondary"
              size="sm"
              disabled={!depToAdd || !project}
              onClick={async () => {
                const ok = await guard(
                  () => hub.savePlan(ticket.ticketId, { projectId: project?.id, dependencies: [...view.dependencies, depToAdd] }),
                  "已添加依赖",
                );
                if (ok) setDepToAdd("");
              }}
            >
              添加
            </Button>
          </div>
          <p className="pm-caption">依赖成环会被后端拒绝，并告诉你环上的任务。</p>
        </section>

        <section className="pm-drawer-section">
          <h4 className="pm-h4">执行</h4>
          {gateway.error ? (
            <p className="pm-notice">公司总控台未接入：{gateway.error}</p>
          ) : (
            <>
              <div className="pm-inline-actions">
                <Select size="sm" value={executorId} onChange={(event) => setExecutorId(event.target.value)} aria-label="选择执行器">
                  <option value="">选择执行器</option>
                  {gateway.executors
                    .filter((item) => item.status === "active")
                    .map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.name} · {item.kind} · {item.online ? "在线" : "离线"}
                      </option>
                    ))}
                </Select>
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={!executorId || busy}
                  onClick={() =>
                    void guard(() => gateway.dispatch(ticket.ticketId, executorId, dispatchNote), "已派发给执行器").then((ok) => {
                      if (ok) setExecutorId("");
                    })
                  }
                >
                  派给这个执行器
                </Button>
              </div>
              <Input size="sm" placeholder="派单说明（可选，写进执行记录）" value={dispatchNote} onChange={(event) => setDispatchNote(event.target.value)} aria-label="派单说明" />
              {pendingExecution ? (
                <p className="pm-notice" data-tone="attention">
                  有执行前审批还没批：{pendingExecution.title}。外部执行器会在提交成果时被网关拦下，等审批通过才拿到一次性凭证。
                </p>
              ) : (
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={!project}
                  onClick={() =>
                    void guard(
                      () =>
                        hub.createApproval({
                          kind: "execution",
                          projectId: project?.id,
                          ticketId: ticket.ticketId,
                          title: `执行前审批：${ticket.title}`,
                          detail: "派发前由负责人确认范围、预算与验收标准。",
                        }),
                      "已提交执行前审批",
                    )
                  }
                >
                  先提交执行前审批
                </Button>
              )}

              {assignments.length === 0 ? (
                <p className="pm-caption">这个任务还没有外部执行记录。</p>
              ) : (
                <table className="pm-table is-compact">
                  <thead>
                    <tr>
                      <th scope="col">执行器</th>
                      <th scope="col">状态</th>
                      <th scope="col">尝试</th>
                      <th scope="col">会话</th>
                      <th scope="col" />
                    </tr>
                  </thead>
                  <tbody>
                    {assignments.map((item) => (
                      <tr key={item.id}>
                        <td>{item.executorName}</td>
                        <td>
                          <Badge tone={ASSIGNMENT_TONE[item.status] ?? "neutral"} variant="soft" size="sm">
                            {ASSIGNMENT_LABEL[item.status] ?? item.status}
                          </Badge>
                        </td>
                        <td className="is-num">{item.attempt}</td>
                        <td className="pm-mono">{item.externalSessionId ?? "—"}</td>
                        <td className="is-actions">
                          {item.status === "awaiting_approval" ? (
                            <Button variant="ghost" size="sm" onClick={() => void guard(() => gateway.act(item.id, "approve", { note: "项目中心批准" }), "已批准执行器提交")}>
                              批准
                            </Button>
                          ) : null}
                          {["pending", "starting", "claimed", "in_progress", "rework"].includes(item.status) ? (
                            <Button variant="ghost" size="sm" onClick={() => void guard(() => gateway.act(item.id, "cancel", { reason: "项目中心取消" }), "已取消执行")}>
                              取消
                            </Button>
                          ) : null}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
              {running ? (
                <p className="pm-caption">
                  当前执行：{running.executorName} · {ASSIGNMENT_LABEL[running.status]} · 更新于 {relative(running.updatedAt)}。
                  {running.progress.length > 0 ? ` 最新进展：${running.progress[running.progress.length - 1]?.text ?? ""}` : ""}
                </p>
              ) : null}
            </>
          )}
        </section>

        <section className="pm-drawer-section">
          <h4 className="pm-h4">阻塞与审批</h4>
          {blockers.filter((item) => item.status === "open").length === 0 ? null : (
            <ul className="pm-plain-list">
              {blockers
                .filter((item) => item.status === "open")
                .map((item) => (
                  <li key={item.id}>
                    <span>{item.reason}</span>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() =>
                        void guard(async () => {
                          if (ticket.blocked) await org!.unblock(ticket.ticketId);
                          await hub.resolveBlocker(item.id, "项目中心解除");
                        }, "阻塞已解除")
                      }
                    >
                      解除
                    </Button>
                  </li>
                ))}
            </ul>
          )}
          <div className="pm-inline-actions">
            <Input size="sm" placeholder="阻塞原因" value={blockReason} onChange={(event) => setBlockReason(event.target.value)} aria-label="阻塞原因" />
            <Button
              variant="secondary"
              size="sm"
              disabled={!blockReason.trim() || !project}
              onClick={async () => {
                const ok = await guard(async () => {
                  await hub.createBlocker({
                    projectId: project?.id,
                    ticketId: ticket.ticketId,
                    reason: blockReason,
                    owner: ticket.owner || actor,
                    decisionOwner: actor,
                    nextAction: "",
                  });
                  await org!.block(ticket.ticketId, blockReason, actor);
                }, "已标记阻塞");
                if (ok) setBlockReason("");
              }}
            >
              标记阻塞
            </Button>
          </div>
          {approvals.length > 0 ? (
            <ul className="pm-plain-list">
              {approvals.map((item) => (
                <li key={item.id}>
                  <span>
                    {item.title} · {item.status === "pending" ? "待批" : item.status === "approved" ? "已批准" : item.status === "withdrawn" ? "已撤回" : "已驳回"}
                  </span>
                  <span className="pm-muted">{principalLabel(item.requestedBy, names)}</span>
                </li>
              ))}
            </ul>
          ) : null}
        </section>

        <section className="pm-drawer-section">
          <h4 className="pm-h4">进展与验收</h4>
          <div className="pm-inline-actions">
            <Input size="sm" placeholder="写一条进展，会进工单的 Progress" value={progressText} onChange={(event) => setProgressText(event.target.value)} aria-label="进展" />
            <Button
              variant="secondary"
              size="sm"
              disabled={!progressText.trim()}
              onClick={async () => {
                const ok = await guard(() => org!.progress(ticket.ticketId, progressText), "进展已写入工单");
                if (ok) setProgressText("");
              }}
            >
              写进展
            </Button>
          </div>
          {ticket.progress.length > 0 ? (
            <ul className="pm-plain-list">
              {ticket.progress.slice(-4).map((line, index) => (
                <li key={`${line}-${index}`}>
                  <span>{line}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="pm-caption">工单里还没有进展记录。</p>
          )}

          {ticket.status === "review" || ticket.result ? (
            <div className="pm-quote">
              <span className="pm-caption">工单结果</span>
              <p>{ticket.result || "还没有写结果。"}</p>
            </div>
          ) : null}

          <div className="pm-inline-actions">
            {ticket.status !== "review" && ticket.status !== "done" ? (
              <Button
                variant="secondary"
                size="sm"
                loading={busy}
                disabled={!ticket.result.trim()}
                title={!ticket.result.trim() ? "工单里还没有结果，先把结果写进工单（PUT ticket result）" : undefined}
                onClick={() => void guard(() => org!.move(ticket.ticketId, "review", "提交成果验收"), "已提交验收")}
              >
                提交成果验收
              </Button>
            ) : null}
            {ticket.status === "review" && !acceptance ? (
              <Button
                variant="primary"
                size="sm"
                loading={busy}
                disabled={!project}
                onClick={() =>
                  void guard(
                    () =>
                      hub.createApproval({
                        kind: "acceptance",
                        projectId: project?.id,
                        ticketId: ticket.ticketId,
                        title: `成果验收：${ticket.title}`,
                        detail: ticket.result.slice(0, 1500),
                      }),
                    "已提交验收审批",
                  )
                }
              >
                提交验收审批
              </Button>
            ) : null}
            {ticket.status === "review" && acceptance ? (
              <Button variant="primary" size="sm" loading={busy} onClick={() => void moveTo("done")}>
                验收通过，标为完成
              </Button>
            ) : null}
          </div>
        </section>

        <section className="pm-drawer-section">
          <h4 className="pm-h4">事实</h4>
          <Meta label="验收标准">{ticket.acceptance || "工单里没写验收标准"}</Meta>
          <Meta label="目标">{ticket.goal || "—"}</Meta>
          <Meta label="工时">{`预计 ${duration(view.estimateHours)} · 实际 ${duration(view.actualHours)}`}</Meta>
          <Meta label="成本">{`预计 ${money(view.estimateCostUsd)}`}</Meta>
          <Meta label="工单文件">
            <span className="pm-mono">{ticket.file}</span>
          </Meta>
          <Meta label="最近更新">{relative(ticket.updatedAt)}</Meta>
          <div className="pm-inline-actions">
            <Button
              variant="ghost"
              size="sm"
              onClick={() =>
                void guard(async () => {
                  const created = await org!.createTicket({
                    title: `(复制) ${ticket.title}`,
                    goal: ticket.goal,
                    acceptanceCriteria: ticket.acceptance,
                    owner: ticket.owner || undefined,
                    priority: ticket.priority,
                    due: ticket.due || undefined,
                  });
                  if (project) await hub.savePlan(created.ticketId, { projectId: project.id, dependencies: [] });
                }, "已复制成新任务")
              }
            >
              复制任务
            </Button>
            <Button variant="ghost" size="sm" onClick={() => void Promise.all([reload(), gateway.refresh()])}>
              刷新
            </Button>
          </div>
        </section>

        <p className="pm-footnote">
          优先级：{PRIORITIES.join(" / ")}。所有改动都会写入操作日志；状态与负责人写的是原生工单，执行记录在 Agent Gateway。
        </p>
      </div>
    </Drawer>
  );
}

