/**
 * 阻塞与审批 — one page where a person signs things and unblocks work.
 *
 * Four approval kinds share one queue: an execution gate, acceptance of a result, a budget, a
 * change of plan. The backend refuses a self-approval and refuses an acceptance for a ticket
 * that is not in review, so this page cannot show a decision the rules would not allow.
 */
import { useMemo, useState } from "react";
import { Badge, Button, Input, Modal, Segmented, Select, Textarea } from "@prismshadow/penguin-ui";
import { useApp } from "../app.js";
import { Empty, Section, errorText } from "../components.js";
import { APPROVAL_TONE, blockerHours, clockTime, fullDate, money, principalLabel, relative, today } from "../format.js";
import { APPROVAL_KINDS, APPROVAL_KIND_LABELS, APPROVAL_STATUS_LABELS } from "../types.js";
import type { Approval, ApprovalKind } from "../types.js";

export function Approvals() {
  const { snap, names, actor, hub, perform, reload, go, org } = useApp();
  const [kind, setKind] = useState<"" | ApprovalKind>("");
  const [showDecided, setShowDecided] = useState(false);
  const [deciding, setDeciding] = useState<{ approval: Approval; decision: "approve" | "reject" } | null>(null);
  const [note, setNote] = useState("");
  const [blocking, setBlocking] = useState(false);
  const [blockDraft, setBlockDraft] = useState({ projectId: "", ticketId: "", reason: "", owner: "", decisionOwner: "", nextAction: "" });
  const [resolving, setResolving] = useState<{ id: string; reason: string } | null>(null);
  const [resolution, setResolution] = useState("");

  const pending = snap.approvals.filter((item) => item.status === "pending" && (kind ? item.kind === kind : true));
  const decided = snap.approvals
    .filter((item) => item.status !== "pending" && (kind ? item.kind === kind : true))
    .slice()
    .sort((a, b) => (a.decidedAt < b.decidedAt ? 1 : -1));
  const openBlockers = snap.blockers.filter((item) => item.status === "open");
  const closedBlockers = snap.blockers.filter((item) => item.status === "resolved").slice(0, 10);

  const projectOf = (id: string) => snap.projects.find((item) => item.id === id);
  const kindCounts = useMemo(() => {
    const rows = APPROVAL_KINDS.map((item) => ({
      kind: item,
      count: snap.approvals.filter((approval) => approval.kind === item && approval.status === "pending").length,
    }));
    return rows;
  }, [snap.approvals]);

  return (
    <>
      <Section
        title={`待处理 ${pending.length} 项`}
        description="执行前、成果验收、预算与计划变更都在这一个队列里；自己提交的事项不能自己批。"
        level={2}
        actions={
          <div className="pm-inline-actions">
            <Select size="sm" value={kind} onChange={(event) => setKind(event.target.value as "" | ApprovalKind)} aria-label="审批类型">
              <option value="">全部类型</option>
              {APPROVAL_KINDS.map((item) => (
                <option key={item} value={item}>
                  {APPROVAL_KIND_LABELS[item]}
                </option>
              ))}
            </Select>
            <Button variant="secondary" size="sm" onClick={() => setBlocking(true)}>
              新建阻塞
            </Button>
          </div>
        }
      >
        <div className="pm-chip-row">
          {kindCounts.map((row) => (
            <button
              key={row.kind}
              type="button"
              className="pm-chip"
              data-active={kind === row.kind ? "true" : undefined}
              onClick={() => setKind(kind === row.kind ? "" : row.kind)}
            >
              {APPROVAL_KIND_LABELS[row.kind]}
              <span className="pm-chip-count">{row.count}</span>
            </button>
          ))}
        </div>

        {pending.length === 0 ? (
          <Empty title="没有待批事项" description="执行前审批、验收和预算都会排到这里。" />
        ) : (
          <table className="pm-table">
            <thead>
              <tr>
                <th scope="col">事项</th>
                <th scope="col">类型</th>
                <th scope="col">项目</th>
                <th scope="col">提交人</th>
                <th scope="col" className="is-num">金额</th>
                <th scope="col">等待</th>
                <th scope="col" />
              </tr>
            </thead>
            <tbody>
              {pending.map((approval) => {
                const mine = approval.requestedBy === actor;
                return (
                  <tr key={approval.id}>
                    <td>
                      <span className="pm-cell-title">{approval.title}</span>
                      {approval.detail ? <span className="pm-cell-sub">{approval.detail.slice(0, 120)}</span> : null}
                    </td>
                    <td>
                      <Badge tone={APPROVAL_TONE[approval.status]} variant="soft" size="sm">
                        {APPROVAL_KIND_LABELS[approval.kind]}
                      </Badge>
                    </td>
                    <td>
                      <button type="button" className="pm-link-row" onClick={() => go(`/project/${approval.projectId}`)}>
                        {projectOf(approval.projectId)?.name ?? "—"}
                      </button>
                    </td>
                    <td>{principalLabel(approval.requestedBy, names)}</td>
                    <td className="is-num">{approval.amountUsd > 0 ? money(approval.amountUsd) : "—"}</td>
                    <td>{relative(approval.requestedAt)}</td>
                    <td className="is-actions">
                      <Button
                        variant="secondary"
                        size="sm"
                        disabled={mine}
                        title={mine ? "不能批准自己提交的事项" : undefined}
                        onClick={() => {
                          setDeciding({ approval, decision: "approve" });
                          setNote("");
                        }}
                      >
                        批准
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={mine}
                        title={mine ? "不能驳回自己提交的事项" : undefined}
                        onClick={() => {
                          setDeciding({ approval, decision: "reject" });
                          setNote("");
                        }}
                      >
                        驳回
                      </Button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </Section>

      <Section
        title="阻塞中心"
        description={`${openBlockers.length} 个未解除；超过 ${snap.settings.blockerEscalateHours} 小时会在项目总览里升级显示。`}
        level={2}
        actions={
          <Segmented
            options={[
              { value: "open", label: `未解除 ${openBlockers.length}` },
              { value: "closed", label: `已解除 ${snap.blockers.length - openBlockers.length}` },
            ]}
            value={showDecided ? "closed" : "open"}
            onChange={(next) => setShowDecided(next === "closed")}
          />
        }
      >
        {!showDecided ? (
          openBlockers.length === 0 ? (
            <Empty title="没有阻塞" description="任务被卡住时记一条阻塞：原因、谁先动、下一步。" />
          ) : (
            <table className="pm-table">
              <thead>
                <tr>
                  <th scope="col">原因</th>
                  <th scope="col">项目</th>
                  <th scope="col">谁先动</th>
                  <th scope="col" className="is-num">已阻塞</th>
                  <th scope="col">下一步</th>
                  <th scope="col" />
                </tr>
              </thead>
              <tbody>
                {openBlockers.map((blocker) => {
                  const hours = blockerHours(blocker.openedAt);
                  return (
                    <tr key={blocker.id}>
                      <td>
                        <span className="pm-cell-title">{blocker.reason}</span>
                        <span className="pm-cell-sub">{blocker.ticketId || "项目级阻塞"}</span>
                      </td>
                      <td>
                        <button type="button" className="pm-link-row" onClick={() => go(`/project/${blocker.projectId}`)}>
                          {projectOf(blocker.projectId)?.name ?? "—"}
                        </button>
                      </td>
                      <td>
                        {blocker.decisionOwner ? `待 ${principalLabel(blocker.decisionOwner, names)} 决策` : principalLabel(blocker.owner, names)}
                      </td>
                      <td className="is-num" data-tone={hours >= snap.settings.blockerEscalateHours ? "danger" : undefined}>
                        {hours} 小时
                      </td>
                      <td className="pm-muted">{blocker.nextAction || "未写下一步"}</td>
                      <td className="is-actions">
                        <Button
                          variant="secondary"
                          size="sm"
                          onClick={() => {
                            setResolving({ id: blocker.id, reason: blocker.reason });
                            setResolution("");
                          }}
                        >
                          解除
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() =>
                            void perform(
                              () => hub.noteBlocker(blocker.id, `跟进：${today()} ${clockTime(new Date().toISOString())} 仍在阻塞`),
                              "已记录跟进",
                            )
                          }
                        >
                          跟进
                        </Button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )
        ) : closedBlockers.length === 0 ? (
          <Empty title="还没有解除过阻塞" />
        ) : (
          <ul className="pm-plain-list">
            {closedBlockers.map((blocker) => (
              <li key={blocker.id}>
                <span>{blocker.reason}</span>
                <span className="pm-muted">
                  {projectOf(blocker.projectId)?.name} · {fullDate(blocker.closedAt.slice(0, 10))} 解除 · {blocker.resolution}
                </span>
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section
        title="审批记录"
        description="每一次批准与驳回都留在操作日志里，谁在什么时候批的都能查。"
        level={2}
      >
        {decided.length === 0 ? (
          <Empty title="还没有处理过的审批" />
        ) : (
          <table className="pm-table is-compact">
            <thead>
              <tr>
                <th scope="col">事项</th>
                <th scope="col">结果</th>
                <th scope="col">审批人</th>
                <th scope="col">时间</th>
                <th scope="col">说明</th>
              </tr>
            </thead>
            <tbody>
              {decided.slice(0, 20).map((approval) => (
                <tr key={approval.id}>
                  <td>{approval.title}</td>
                  <td>
                    <Badge tone={APPROVAL_TONE[approval.status]} variant="soft" size="sm">
                      {APPROVAL_STATUS_LABELS[approval.status]}
                    </Badge>
                  </td>
                  <td>{principalLabel(approval.decidedBy, names)}</td>
                  <td>{relative(approval.decidedAt)}</td>
                  <td className="pm-muted">{approval.decisionNote || "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Section>

      <Modal
        open={deciding !== null}
        title={deciding?.decision === "approve" ? "批准" : "驳回"}
        onClose={() => setDeciding(null)}
        footer={
          <>
            <Button variant="secondary" onClick={() => setDeciding(null)}>
              取消
            </Button>
            <Button
              variant={deciding?.decision === "approve" ? "primary" : "danger"}
              onClick={async () => {
                if (!deciding) return;
                const ok = await perform(() => hub.decide(deciding.approval.id, deciding.decision, note), deciding.decision === "approve" ? "已批准" : "已驳回");
                if (ok) setDeciding(null);
              }}
            >
              {deciding?.decision === "approve" ? "确认批准" : "确认驳回"}
            </Button>
          </>
        }
      >
        <p className="pm-body-text">{deciding?.approval.title}</p>
        <Textarea label="说明（写进审批记录）" rows={3} value={note} onChange={(event) => setNote(event.target.value)} />
        {deciding?.approval.kind === "budget" ? (
          <p className="pm-caption">批准后，{money(deciding.approval.amountUsd)} 会加进项目的已批准预算。</p>
        ) : null}
      </Modal>

      <Modal
        open={blocking}
        title="新建阻塞"
        onClose={() => setBlocking(false)}
        widthClass="sm:max-w-xl"
        footer={
          <>
            <Button variant="secondary" onClick={() => setBlocking(false)}>
              取消
            </Button>
            <Button
              variant="primary"
              disabled={!blockDraft.projectId || !blockDraft.reason.trim()}
              onClick={async () => {
                const ok = await perform(async () => {
                  await hub.createBlocker({ ...blockDraft });
                  const ticket = snap.native.tickets.find((item) => item.ticketId === blockDraft.ticketId);
                  if (!ticket || ticket.blocked || !org) return;
                  try {
                    await org.block(ticket.ticketId, blockDraft.reason, actor);
                  } catch (err) {
                    await reload();
                    throw new Error(`阻塞已登记，但工单没有标成阻塞，请不要重复登记：${errorText(err)}`);
                  }
                }, "阻塞已登记");
                if (ok) {
                  setBlocking(false);
                  setBlockDraft({ projectId: "", ticketId: "", reason: "", owner: "", decisionOwner: "", nextAction: "" });
                }
              }}
            >
              登记
            </Button>
          </>
        }
      >
        <div className="pm-form">
          <Select label="项目" value={blockDraft.projectId} onChange={(event) => setBlockDraft({ ...blockDraft, projectId: event.target.value, ticketId: "" })}>
            <option value="">选择项目</option>
            {snap.projects.map((project) => (
              <option key={project.id} value={project.id}>
                {project.name}
              </option>
            ))}
          </Select>
          <Select label="任务（可选）" value={blockDraft.ticketId} onChange={(event) => setBlockDraft({ ...blockDraft, ticketId: event.target.value })}>
            <option value="">项目级阻塞</option>
            {snap.derived.ticketViews
              .filter((view) => view.projectId === blockDraft.projectId)
              .map((view) => (
                <option key={view.ticket.ticketId} value={view.ticket.ticketId}>
                  {view.ticket.title}
                </option>
              ))}
          </Select>
          <Textarea label="阻塞原因" rows={2} value={blockDraft.reason} onChange={(event) => setBlockDraft({ ...blockDraft, reason: event.target.value })} />
          <Select label="谁先动" value={blockDraft.owner} onChange={(event) => setBlockDraft({ ...blockDraft, owner: event.target.value })}>
            <option value="">由我</option>
            {snap.chart.map((employee) => (
              <option key={employee.agentId} value={`agent:${employee.agentId}`}>
                {employee.name}
              </option>
            ))}
          </Select>
          <Select
            label="需要谁决策"
            value={blockDraft.decisionOwner}
            onChange={(event) => setBlockDraft({ ...blockDraft, decisionOwner: event.target.value })}
            hint="选「董事长」会让它出现在项目总览的「需要 CEO 决策」里。"
          >
            <option value="">由我跟进</option>
            <option value={actor}>{principalLabel(actor, names)}</option>
            {snap.chart.map((employee) => (
              <option key={employee.agentId} value={`agent:${employee.agentId}`}>
                {employee.name}
              </option>
            ))}
          </Select>
          <Input label="下一步行动" value={blockDraft.nextAction} onChange={(event) => setBlockDraft({ ...blockDraft, nextAction: event.target.value })} />
        </div>
      </Modal>

      <Modal
        open={resolving !== null}
        title="解除阻塞"
        onClose={() => setResolving(null)}
        footer={
          <>
            <Button variant="secondary" onClick={() => setResolving(null)}>
              取消
            </Button>
            <Button
              variant="primary"
              disabled={!resolution.trim()}
              onClick={async () => {
                if (!resolving) return;
                const ok = await perform(async () => {
                  // Unblock the ticket first: if that fails the blocker stays open and can be retried.
                  const blocker = snap.blockers.find((item) => item.id === resolving.id);
                  if (blocker?.ticketId) {
                    const ticket = snap.native.tickets.find((item) => item.ticketId === blocker.ticketId);
                    if (ticket?.blocked && org) await org.unblock(blocker.ticketId);
                  }
                  await hub.resolveBlocker(resolving.id, resolution);
                }, "阻塞已解除");
                if (ok) setResolving(null);
              }}
            >
              解除
            </Button>
          </>
        }
      >
        <p className="pm-body-text">{resolving?.reason}</p>
        <Textarea label="解决办法" rows={3} value={resolution} onChange={(event) => setResolution(event.target.value)} />
      </Modal>
    </>
  );
}
