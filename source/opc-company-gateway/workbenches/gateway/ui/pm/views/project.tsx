/**
 * 项目工作区 — one project, everything about it, in one place.
 *
 * Eleven reads of the same records: what the plan says (this app), what the tickets say (the
 * organization), what the executors did (Agent Gateway), and which servers run it (the ops
 * center — linked, never copied).
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { Badge, Button, DateField, Input, Select, Tabs, Textarea } from "@prismshadow/penguin-ui";
import { useApp } from "../app.js";
import { ColumnMark, Confirm, Empty, HealthMark, Meta, Rail, Section, errorText } from "../components.js";
import { openApp } from "../api.js";
import {
  ASSIGNMENT_LABEL,
  ASSIGNMENT_TONE,
  COLUMN_LABEL,
  PROJECT_TONE,
  blockerHours,
  dayDiff,
  fullDate,
  money,
  percent,
  principalLabel,
  railSegments,
  relative,
  shortDate,
  today,
} from "../format.js";
import { COST_CATEGORIES, COST_CATEGORY_LABELS, COST_KIND_LABELS, COST_KINDS, HEALTH_LABELS, PRIORITIES, PROJECT_STATUS_LABELS, PROJECT_STATUSES, RESOURCE_KIND_LABELS } from "../types.js";
import type { AuditEvent, CostCategory, CostKind, Health, ProjectStatus, ResourceKind } from "../types.js";
import { apiGet, dockerProjectOverview, type DockerProjectOverview } from "../api.js";
import { TaskDrawer } from "./task-drawer.js";

type Tab = "overview" | "tasks" | "board" | "timeline" | "milestones" | "runs" | "risks" | "cost" | "ops" | "docker" | "docs" | "log";

function formatBytes(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return "N/A";
  if (n < 1024) return `${n} B`;
  const kb = n / 1024;
  if (kb < 1024) return `${kb.toFixed(0)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb.toFixed(1)} MB`;
  const gb = mb / 1024;
  if (gb < 1024) return `${gb.toFixed(1)} GB`;
  return `${(gb / 1024).toFixed(2)} TB`;
}

export function ProjectWorkspace({ projectId }: { projectId: string }) {
  const { snap, names, hub, perform, reload, org, gateway, ops, placement, actor, go, open } = useApp();
  const project = snap.projects.find((item) => item.id === projectId);
  const view = snap.derived.projectViews.find((item) => item.projectId === projectId);
  const [tab, setTab] = useState<Tab>("overview");
  const [openTicket, setOpenTicket] = useState<string | null>(null);
  const [audit, setAudit] = useState<AuditEvent[] | null>(null);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState({
    status: "planning" as ProjectStatus,
    health: "unknown" as Health,
    plannedEnd: "",
    budgetUsd: "",
    goal: "",
    deliverables: "",
    repoUrl: "",
  });
  const [milestone, setMilestone] = useState({ name: "", dueAt: "", description: "" });
  const [cost, setCost] = useState({ category: "labor" as CostCategory, kind: "actual" as CostKind, amountUsd: "", note: "", occurredAt: today() });
  const [blocker, setBlocker] = useState({ reason: "", nextAction: "", ticketId: "" });
  const [confirming, setConfirming] = useState<{ title: string; body: string; run: () => Promise<boolean> } | null>(null);
  const [linkKind, setLinkKind] = useState<ResourceKind>("server");
  const [linkRef, setLinkRef] = useState("");
  const [dockerState, setDockerState] = useState<{ data: DockerProjectOverview | null; loading: boolean; error: string | null; loadedAt: number }>({
    data: null,
    loading: false,
    error: null,
    loadedAt: 0,
  });

  const loadDocker = useCallback(async () => {
    if (!placement) {
      setDockerState({ data: null, loading: false, error: "这个页面不在应用窗口里，无法读取 Docker 运行态。", loadedAt: 0 });
      return;
    }
    setDockerState((prev) => ({ ...prev, loading: true, error: null }));
    try {
      const data = await dockerProjectOverview(placement, projectId);
      setDockerState({ data, loading: false, error: null, loadedAt: Date.now() });
    } catch (err) {
      setDockerState({ data: null, loading: false, error: err instanceof Error ? err.message : String(err), loadedAt: 0 });
    }
  }, [placement, projectId]);

  useEffect(() => {
    if (tab !== "docker") return;
    void loadDocker();
  }, [tab, loadDocker, snap.revision]);

  useEffect(() => {
    if (tab !== "log") return;
    void apiGet<{ entries: AuditEvent[] }>("/audit?limit=200").then((body) => setAudit(body.entries), () => setAudit([]));
  }, [tab, snap.revision]);

  useEffect(() => {
    if (!project || editing) return;
    setDraft({
      status: project.status,
      health: project.health,
      plannedEnd: project.plannedEnd,
      budgetUsd: project.budgetUsd ? String(project.budgetUsd) : "",
      goal: project.goal,
      deliverables: project.deliverables.join("\n"),
      repoUrl: project.repoUrl,
    });
  }, [project, editing]);

  const tasks = snap.derived.ticketViews.filter((item) => item.projectId === projectId);
  const milestones = snap.milestones.filter((item) => item.projectId === projectId);
  const blockers = snap.blockers.filter((item) => item.projectId === projectId);
  const costs = snap.costs.filter((item) => item.projectId === projectId);
  const approvals = snap.approvals.filter((item) => item.projectId === projectId);
  const links = snap.links.filter((item) => item.projectId === projectId);
  const runs = gateway.assignments.filter((item) => tasks.some((task) => task.ticket.ticketId === item.ticketId));

  const timelineRange = useMemo(() => {
    const dates = [
      ...(project?.startDate ? [project.startDate] : []),
      ...(project?.plannedEnd ? [project.plannedEnd] : []),
      ...tasks.flatMap((task) => [task.ticket.due?.slice(0, 10) ?? "", snap.plans.find((plan) => plan.ticketId === task.ticket.ticketId)?.plannedStart ?? ""]),
      ...milestones.map((item) => item.dueAt),
    ].filter(Boolean);
    const sorted = dates.sort();
    const from = sorted[0] ?? today();
    const to = sorted[sorted.length - 1] ?? today();
    return { from, to, days: Math.max(1, dayDiff(from, to)) };
  }, [project, tasks, milestones, snap.plans]);

  if (!project) {
    return (
      <Section title="项目不存在" description="它可能已被归档或删除。" level={2}>
        <Button variant="secondary" onClick={() => go("/projects")}>
          回到项目列表
        </Button>
      </Section>
    );
  }

  const counts = view?.counts ?? { total: 0, open: 0, done: 0, blocked: 0, review: 0, overdue: 0, unassigned: 0 };
  const opsServers = ops.inventory?.servers ?? [];
  const opsProjects = ops.inventory?.projects ?? [];
  const opsProxies = ops.inventory?.proxies ?? [];
  const opsMonitors = ops.inventory?.monitors ?? [];

  const linkOptions = (kind: ResourceKind): Array<{ ref: string; label: string }> => {
    if (kind === "server") return opsServers.map((item) => ({ ref: item.id, label: `${item.name} · ${item.host}` }));
    if (kind === "ops_project") return opsProjects.map((item) => ({ ref: item.id, label: item.name }));
    if (kind === "domain") return opsProxies.map((item) => ({ ref: item.id, label: item.domain }));
    if (kind === "monitor") return opsMonitors.map((item) => ({ ref: item.id, label: item.name }));
    return [];
  };

  const tabs = [
    { key: "overview" as Tab, label: "概况" },
    { key: "tasks" as Tab, label: `任务 ${tasks.length}` },
    { key: "board" as Tab, label: "看板" },
    { key: "timeline" as Tab, label: "甘特图" },
    { key: "milestones" as Tab, label: `里程碑 ${milestones.length}` },
    { key: "runs" as Tab, label: `执行记录 ${runs.length}` },
    { key: "risks" as Tab, label: `风险 ${blockers.filter((item) => item.status === "open").length}` },
    { key: "cost" as Tab, label: "成本" },
    { key: "ops" as Tab, label: "运维资源" },
    { key: "docker" as Tab, label: "Docker 运行态" },
    { key: "docs" as Tab, label: "文档" },
    { key: "log" as Tab, label: "操作日志" },
  ];

  return (
    <>
      <Section
        title={project.name}
        description={`${project.code} · ${project.businessLine || "未归业务线"} · 负责人 ${principalLabel(project.owner, names)}`}
        level={2}
        actions={
          <div className="pm-inline-actions">
            <span className="pm-status" data-tone={PROJECT_TONE[project.status]}>
              {PROJECT_STATUS_LABELS[project.status]}
            </span>
            <HealthMark health={project.health} />
            <Button variant="secondary" size="sm" onClick={() => setEditing(!editing)}>
              {editing ? "收起编辑" : "编辑项目"}
            </Button>
            {project.status === "archived" ? null : (
              <Button variant="secondary" size="sm" onClick={() => open("collab", `share:${project.id}`)}>
                分享为协作项目
              </Button>
            )}
            <Button variant="ghost" size="sm" onClick={() => go("/board")}>
              到完整看板
            </Button>
          </div>
        }
      >
        <div className="pm-project-header">
          <Rail segments={railSegments(counts)} height={8} />
          <div className="pm-project-header-facts">
            <span>
              进度 <strong>{counts.total === 0 ? "—" : `${view?.progress ?? 0}%`}</strong>
            </span>
            <span>{counts.total} 任务 · {counts.open} 在办 · {counts.blocked} 阻塞 · {counts.review} 待验收</span>
            <span>
              预算 <strong>{money(view?.cost.actualUsd ?? 0)}</strong>
              <span className="pm-muted"> / {project.budgetUsd > 0 ? money(project.budgetUsd) : "未设"}</span>
            </span>
            <span>
              计划结束 {project.plannedEnd ? fullDate(project.plannedEnd) : "未排期"}
              {view && view.overdueDays > 0 ? <span data-tone="danger"> · 已逾期 {view.overdueDays} 天</span> : null}
            </span>
          </div>
        </div>

        {editing ? (
          <div className="pm-form pm-edit-panel">
            <div className="pm-form-row">
              <Select label="状态" value={draft.status} onChange={(event) => setDraft({ ...draft, status: event.target.value as ProjectStatus })}>
                {PROJECT_STATUSES.map((item) => (
                  <option key={item} value={item}>
                    {PROJECT_STATUS_LABELS[item]}
                  </option>
                ))}
              </Select>
              <Select label="健康度" value={draft.health} onChange={(event) => setDraft({ ...draft, health: event.target.value as Health })}>
                {(Object.keys(HEALTH_LABELS) as Health[]).map((item) => (
                  <option key={item} value={item}>
                    {HEALTH_LABELS[item]}
                  </option>
                ))}
              </Select>
              <DateField label="计划结束" value={draft.plannedEnd} onChange={(value) => setDraft({ ...draft, plannedEnd: value })} clearable />
            </div>
            <div className="pm-form-row">
              <Input label="批准预算（USD）" value={draft.budgetUsd} onChange={(event) => setDraft({ ...draft, budgetUsd: event.target.value.replace(/[^0-9.]/g, "") })} />
              <Input label="代码仓库" value={draft.repoUrl} onChange={(event) => setDraft({ ...draft, repoUrl: event.target.value })} />
            </div>
            <Textarea label="项目目标" rows={2} value={draft.goal} onChange={(event) => setDraft({ ...draft, goal: event.target.value })} />
            <Textarea
              label="交付成果（一行一个）"
              rows={3}
              value={draft.deliverables}
              onChange={(event) => setDraft({ ...draft, deliverables: event.target.value })}
            />
            <div className="pm-inline-actions">
              <Button
                variant="primary"
                size="sm"
                onClick={() =>
                  void perform(
                    () =>
                      hub.patchProject(project.id, {
                        status: draft.status,
                        health: draft.health,
                        plannedEnd: draft.plannedEnd,
                        budgetUsd: Number(draft.budgetUsd || 0),
                        goal: draft.goal,
                        deliverables: draft.deliverables.split(/\r?\n/).map((line) => line.trim()).filter(Boolean),
                        repoUrl: draft.repoUrl,
                        expectedVersion: project.version,
                      }),
                    "项目已保存",
                  ).then((ok) => {
                    if (ok) setEditing(false);
                  })
                }
              >
                保存
              </Button>
              <Button variant="ghost" size="sm" onClick={() => setEditing(false)}>
                取消
              </Button>
            </div>
          </div>
        ) : null}

        <Tabs items={tabs} active={tab} onChange={(next) => setTab(next as Tab)} />

        {tab === "overview" ? (
          <div className="pm-grid-two">
            <div>
              <Meta label="项目编号">{project.code}</Meta>
              <Meta label="业务线">{project.businessLine || "未归业务线"}</Meta>
              <Meta label="负责人">{principalLabel(project.owner, names)}</Meta>
              <Meta label="成员">{project.members.length === 0 ? "只有负责人" : project.members.map((item) => principalLabel(item, names)).join("、")}</Meta>
              <Meta label="优先级">{project.priority}</Meta>
              <Meta label="开始">{project.startDate ? fullDate(project.startDate) : "未定"}</Meta>
              <Meta label="计划结束">{project.plannedEnd ? fullDate(project.plannedEnd) : "未排期"}</Meta>
              <Meta label="实际结束">{project.actualEnd ? fullDate(project.actualEnd) : "未结束"}</Meta>
              <Meta label="预算">
                {project.budgetUsd > 0 ? money(project.budgetUsd) : "未设"}
                {project.requestedBudgetUsd > 0 ? `（另有 ${money(project.requestedBudgetUsd)} 待批）` : ""}
              </Meta>
              <Meta label="代码仓库">
                {project.repoUrl ? (
                  <a className="pm-link" href={project.repoUrl} target="_blank" rel="noreferrer">
                    {project.repoUrl}
                  </a>
                ) : (
                  "未关联"
                )}
              </Meta>
            </div>
            <div>
              <h4 className="pm-h4">项目目标</h4>
              <p className="pm-body-text">{project.goal || "还没有写目标。目标决定了验收时看什么。"}</p>
              <h4 className="pm-h4">交付成果</h4>
              {project.deliverables.length === 0 ? (
                <p className="pm-caption">还没有列交付成果。</p>
              ) : (
                <ul className="pm-plain-list">
                  {project.deliverables.map((item) => (
                    <li key={item}>
                      <span>{item}</span>
                    </li>
                  ))}
                </ul>
              )}
              <h4 className="pm-h4">描述</h4>
              <p className="pm-body-text">{project.description || "没有描述。"}</p>
            </div>
          </div>
        ) : null}

        {tab === "tasks" ? (
          <div>
            <div className="pm-inline-actions">
              <Button
                variant="secondary"
                size="sm"
                onClick={() =>
                  void perform(
                    async () => {
                      const created = await org!.createTicket({ title: "新任务", owner: actor, priority: "P2" });
                      await hub.savePlan(created.ticketId, { projectId: project.id, dependencies: [] });
                    },
                    "已在本项目新建任务",
                  )
                }
              >
                新建任务
              </Button>
              <Select
                size="sm"
                value=""
                onChange={(event) => {
                  const picked = event.target.value;
                  if (!picked) return;
                  const dependencies = snap.plans.find((item) => item.ticketId === picked)?.dependencies ?? [];
                  void perform(() => hub.savePlan(picked, { projectId: project.id, dependencies }), "已把工单放进项目");
                }}
                aria-label="把已有工单放进项目"
              >
                <option value="">把已有工单放进项目…</option>
                {snap.derived.ticketViews
                  .filter((item) => !item.projectId || item.projectId !== project.id)
                  .map((item) => (
                    <option key={item.ticket.ticketId} value={item.ticket.ticketId}>
                      {item.ticket.title}
                      {item.projectId ? `（将从「${snap.projects.find((row) => row.id === item.projectId)?.name ?? "其他项目"}」移过来）` : ""}
                    </option>
                  ))}
              </Select>
            </div>
            {tasks.length === 0 ? (
              <Empty title="这个项目还没有任务" description="新建一个任务，或把组织里已有的工单放进来。" />
            ) : (
              <table className="pm-table">
                <thead>
                  <tr>
                    <th scope="col">任务</th>
                    <th scope="col">状态</th>
                    <th scope="col">负责人</th>
                    <th scope="col">截止</th>
                    <th scope="col">里程碑</th>
                    <th scope="col">前置</th>
                  </tr>
                </thead>
                <tbody>
                  {tasks.map((task) => {
                    const item = milestones.find((row) => row.id === task.milestoneId);
                    return (
                      <tr key={task.ticket.ticketId} className="is-clickable" onClick={() => setOpenTicket(task.ticket.ticketId)}>
                        <td>
                          <span className="pm-cell-title">{task.ticket.title}</span>
                          <span className="pm-cell-sub">{task.ticket.priority} · {task.ticket.ticketId}</span>
                        </td>
                        <td>
                          <ColumnMark column={task.column} />
                        </td>
                        <td>{principalLabel(task.ticket.owner, names)}</td>
                        <td>{task.ticket.due ? shortDate(task.ticket.due) : "未设"}</td>
                        <td className="pm-muted">{item?.name ?? "未排"}</td>
                        <td className="pm-muted">{task.dependencies.length === 0 ? "—" : task.unmet.length > 0 ? `等 ${task.unmet.length} 个` : "已完成"}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>
        ) : null}

        {tab === "board" ? (
          <div className="pm-board is-compact">
            {snap.boardColumns.map((column) => {
              const rows = tasks.filter((task) => task.column === column);
              return (
                <div key={column} className="pm-board-col">
                  <header className="pm-board-head">
                    <ColumnMark column={column} />
                    <span className="pm-board-count">{rows.length}</span>
                  </header>
                  <div className="pm-board-cards">
                    {rows.map((task) => (
                      <button key={task.ticket.ticketId} type="button" className="pm-card is-button" onClick={() => setOpenTicket(task.ticket.ticketId)}>
                        <span className="pm-card-title">{task.ticket.title}</span>
                        <span className="pm-card-foot">
                          <span className="pm-card-owner">{principalLabel(task.ticket.owner, names)}</span>
                          {task.ticket.due ? <span>{shortDate(task.ticket.due)}</span> : null}
                        </span>
                      </button>
                    ))}
                    {rows.length === 0 ? <p className="pm-board-empty">{COLUMN_LABEL[column]} 空</p> : null}
                  </div>
                </div>
              );
            })}
          </div>
        ) : null}

        {tab === "timeline" ? (
          <div className="pm-timeline-bars">
            <p className="pm-caption">
              范围 {fullDate(timelineRange.from)} → {fullDate(timelineRange.to)}（{timelineRange.days} 天）。拖拽在完整甘特图里做，这里只读。
            </p>
            {tasks.length === 0 && milestones.length === 0 ? (
              <Empty title="没有可排期的任务或里程碑" />
            ) : (
              <>
                {milestones.map((item) => (
                  <div key={item.id} className="pm-timeline-bar-row">
                    <span className="pm-timeline-bar-label">{item.name}</span>
                    <span className="pm-timeline-bar-track">
                      <span
                        className="pm-timeline-bar is-milestone"
                        style={{ left: `${(dayDiff(timelineRange.from, item.dueAt) / timelineRange.days) * 100}%` }}
                        title={`${item.name} · ${fullDate(item.dueAt)}`}
                      />
                    </span>
                  </div>
                ))}
                {tasks.map((task) => {
                  const plan = snap.plans.find((row) => row.ticketId === task.ticket.ticketId);
                  const start = plan?.plannedStart || (task.ticket.due ? shortIso(task.ticket.due) : timelineRange.from);
                  const end = task.ticket.due ? shortIso(task.ticket.due) : start;
                  const left = (dayDiff(timelineRange.from, start) / timelineRange.days) * 100;
                  const width = Math.max(1.5, (Math.max(0, dayDiff(start, end)) / timelineRange.days) * 100);
                  return (
                    <div key={task.ticket.ticketId} className="pm-timeline-bar-row">
                      <button type="button" className="pm-timeline-bar-label" onClick={() => setOpenTicket(task.ticket.ticketId)}>
                        {task.ticket.title}
                      </button>
                      <span className="pm-timeline-bar-track">
                        <span className="pm-timeline-bar" data-column={task.column} style={{ left: `${left}%`, width: `${width}%` }} title={`${fullDate(start)} → ${fullDate(end)}`} />
                      </span>
                    </div>
                  );
                })}
              </>
            )}
          </div>
        ) : null}

        {tab === "milestones" ? (
          <div>
            <div className="pm-filters">
              <Input size="sm" placeholder="里程碑名称" value={milestone.name} onChange={(event) => setMilestone({ ...milestone, name: event.target.value })} aria-label="里程碑名称" />
              <DateField label="" value={milestone.dueAt} onChange={(value) => setMilestone({ ...milestone, dueAt: value })} placeholder="日期" />
              <Input size="sm" placeholder="说明" value={milestone.description} onChange={(event) => setMilestone({ ...milestone, description: event.target.value })} aria-label="说明" />
              <Button
                variant="primary"
                size="sm"
                disabled={!milestone.name || !milestone.dueAt}
                onClick={async () => {
                  const ok = await perform(() => hub.createMilestone({ projectId: project.id, ...milestone }), "里程碑已添加");
                  if (ok) setMilestone({ name: "", dueAt: "", description: "" });
                }}
              >
                添加里程碑
              </Button>
            </div>
            {milestones.length === 0 ? (
              <Empty title="还没有里程碑" description="里程碑是交付的关键节点：给客户看的日期、上线日、验收日。" />
            ) : (
              <table className="pm-table">
                <thead>
                  <tr>
                    <th scope="col">里程碑</th>
                    <th scope="col">日期</th>
                    <th scope="col">状态</th>
                    <th scope="col">距今天</th>
                    <th scope="col" />
                  </tr>
                </thead>
                <tbody>
                  {milestones
                    .slice()
                    .sort((a, b) => (a.dueAt < b.dueAt ? -1 : 1))
                    .map((item) => {
                      const days = dayDiff(today(), item.dueAt);
                      return (
                        <tr key={item.id}>
                          <td>
                            <span className="pm-cell-title">{item.name}</span>
                            <span className="pm-cell-sub">{item.description || "—"}</span>
                          </td>
                          <td>{fullDate(item.dueAt)}</td>
                          <td>
                            <Select
                              size="sm"
                              value={item.status}
                              onChange={(event) => void perform(() => hub.patchMilestone(item.id, { status: event.target.value }), "里程碑状态已更新")}
                              aria-label="里程碑状态"
                            >
                              <option value="planned">计划中</option>
                              <option value="reached">已达成</option>
                              <option value="missed">已逾期</option>
                            </Select>
                          </td>
                          <td data-tone={days < 0 && item.status !== "reached" ? "danger" : undefined}>{days < 0 ? `逾期 ${-days} 天` : `${days} 天`}</td>
                          <td className="is-actions">
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() =>
                                setConfirming({
                                  title: "删除里程碑",
                                  body: `确定删除「${item.name}」？排在它下面的 ${tasks.filter((task) => task.milestoneId === item.id).length} 个任务会变成未排里程碑。此操作不能撤销。`,
                                  run: () => perform(() => hub.deleteMilestone(item.id), "里程碑已删除"),
                                })
                              }
                            >
                              删除
                            </Button>
                          </td>
                        </tr>
                      );
                    })}
                </tbody>
              </table>
            )}
          </div>
        ) : null}

        {tab === "runs" ? (
          gateway.error ? (
            <p className="pm-caption">Agent Gateway 未接入：{gateway.error}</p>
          ) : runs.length === 0 ? (
            <Empty title="这个项目还没有 Agent 执行记录" description="在任务详情或 Agent 任务中心把任务派给执行器。" />
          ) : (
            <table className="pm-table">
              <thead>
                <tr>
                  <th scope="col">任务</th>
                  <th scope="col">执行器</th>
                  <th scope="col">状态</th>
                  <th scope="col">会话</th>
                  <th scope="col">用量</th>
                  <th scope="col">更新</th>
                </tr>
              </thead>
              <tbody>
                {runs.map((item) => (
                  <tr key={item.id}>
                    <td>{item.title || item.ticketId}</td>
                    <td>{item.executorName}</td>
                    <td>
                      <Badge tone={ASSIGNMENT_TONE[item.status] ?? "neutral"} variant="soft" size="sm">
                        {ASSIGNMENT_LABEL[item.status] ?? item.status}
                      </Badge>
                    </td>
                    <td className="pm-mono pm-cell-sub">{item.externalSessionId ?? "—"}</td>
                    <td>{item.result?.usageReported ? `${item.result.usage?.tokens ?? 0} tokens` : "未报"}</td>
                    <td>{relative(item.updatedAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )
        ) : null}

        {tab === "risks" ? (
          <div>
            <div className="pm-filters">
              <Select size="sm" value={blocker.ticketId} onChange={(event) => setBlocker({ ...blocker, ticketId: event.target.value })} aria-label="相关任务">
                <option value="">项目级阻塞</option>
                {tasks.map((task) => (
                  <option key={task.ticket.ticketId} value={task.ticket.ticketId}>
                    {task.ticket.title}
                  </option>
                ))}
              </Select>
              <Input size="sm" placeholder="阻塞原因" value={blocker.reason} onChange={(event) => setBlocker({ ...blocker, reason: event.target.value })} aria-label="原因" />
              <Input size="sm" placeholder="下一步" value={blocker.nextAction} onChange={(event) => setBlocker({ ...blocker, nextAction: event.target.value })} aria-label="下一步" />
              <Button
                variant="primary"
                size="sm"
                disabled={!blocker.reason.trim()}
                onClick={async () => {
                  const ok = await perform(async () => {
                    await hub.createBlocker({ projectId: project.id, ...blocker, owner: project.owner, decisionOwner: actor });
                    const ticket = tasks.find((task) => task.ticket.ticketId === blocker.ticketId)?.ticket;
                    if (!ticket || ticket.blocked || !org) return;
                    try {
                      await org.block(ticket.ticketId, blocker.reason, actor);
                    } catch (err) {
                      await reload();
                      throw new Error(`阻塞已登记，但工单没有标成阻塞，请不要重复登记：${errorText(err)}`);
                    }
                  }, "阻塞已登记");
                  if (ok) setBlocker({ reason: "", nextAction: "", ticketId: "" });
                }}
              >
                登记阻塞
              </Button>
            </div>
            {blockers.length === 0 ? (
              <Empty title="没有阻塞记录" description="风险与阻塞集中在这里，也会出现在公司审批中心。" />
            ) : (
              <table className="pm-table is-compact">
                <thead>
                  <tr>
                    <th scope="col">原因</th>
                    <th scope="col">任务</th>
                    <th scope="col">状态</th>
                    <th scope="col">已阻塞</th>
                    <th scope="col">下一步</th>
                    <th scope="col" />
                  </tr>
                </thead>
                <tbody>
                  {blockers.map((item) => (
                    <tr key={item.id}>
                      <td>{item.reason}</td>
                      <td className="pm-muted">{tasks.find((task) => task.ticket.ticketId === item.ticketId)?.ticket.title ?? "项目级"}</td>
                      <td>
                        <Badge tone={item.status === "open" ? "danger" : "done"} variant="soft" size="sm">
                          {item.status === "open" ? "未解除" : "已解除"}
                        </Badge>
                      </td>
                      <td className="is-num">{item.status === "open" ? `${blockerHours(item.openedAt)} 小时` : "—"}</td>
                      <td className="pm-muted">{item.nextAction || "—"}</td>
                      <td className="is-actions">
                        {item.status === "open" ? (
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() =>
                              void perform(async () => {
                                const ticket = snap.native.tickets.find((row) => row.ticketId === item.ticketId);
                                if (ticket?.blocked && org) await org.unblock(ticket.ticketId);
                                await hub.resolveBlocker(item.id, "项目工作区解除");
                              }, "已解除")
                            }
                          >
                            解除
                          </Button>
                        ) : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            {approvals.filter((item) => item.status === "pending").length > 0 ? (
              <p className="pm-caption">
                这个项目还有 {approvals.filter((item) => item.status === "pending").length} 个待批事项，
                <button type="button" className="pm-link" onClick={() => go("/approvals")}>
                  去审批中心
                </button>
              </p>
            ) : null}
          </div>
        ) : null}

        {tab === "cost" ? (
          <div>
            <div className="pm-money-row">
              <div className="pm-money">
                <span className="pm-stat-label">已批准预算</span>
                <span className="pm-stat-value">{view && view.cost.budgetUsd > 0 ? money(view.cost.budgetUsd) : "未设"}</span>
              </div>
              <div className="pm-money">
                <span className="pm-stat-label">实际发生</span>
                <span className="pm-stat-value is-strong">{money(view?.cost.actualUsd ?? 0)}</span>
                <span className="pm-stat-hint">人工 {money(view?.cost.actualManualUsd ?? 0)} · 模型 {money(view?.cost.modelCostUsd ?? 0)}</span>
              </div>
              <div className="pm-money">
                <span className="pm-stat-label">使用率</span>
                <span className="pm-stat-value">{view && view.cost.budgetUsd > 0 ? percent(view.cost.utilization) : "—"}</span>
              </div>
            </div>
            <div className="pm-filters">
              <Select size="sm" value={cost.category} onChange={(event) => setCost({ ...cost, category: event.target.value as CostCategory })} aria-label="类型">
                {COST_CATEGORIES.map((item) => (
                  <option key={item} value={item}>
                    {COST_CATEGORY_LABELS[item]}
                  </option>
                ))}
              </Select>
              <Select size="sm" value={cost.kind} onChange={(event) => setCost({ ...cost, kind: event.target.value as CostKind })} aria-label="性质">
                {COST_KINDS.map((item) => (
                  <option key={item} value={item}>
                    {COST_KIND_LABELS[item]}
                  </option>
                ))}
              </Select>
              <Input size="sm" placeholder="金额 USD" value={cost.amountUsd} onChange={(event) => setCost({ ...cost, amountUsd: event.target.value.replace(/[^0-9.]/g, "") })} aria-label="金额" />
              <Input size="sm" placeholder="说明" value={cost.note} onChange={(event) => setCost({ ...cost, note: event.target.value })} aria-label="说明" />
              <Button
                variant="primary"
                size="sm"
                disabled={!cost.amountUsd}
                onClick={async () => {
                  const ok = await perform(() => hub.addCost({ projectId: project.id, ...cost, amountUsd: Number(cost.amountUsd || 0) }), "成本已记录");
                  if (ok) setCost({ ...cost, amountUsd: "", note: "" });
                }}
              >
                记一笔
              </Button>
            </div>
            {costs.length === 0 ? (
              <Empty title="还没有人工成本记录" description="模型成本从原生财务接口来；外包、云、订阅在这里记。" />
            ) : (
              <table className="pm-table is-compact">
                <thead>
                  <tr>
                    <th scope="col">日期</th>
                    <th scope="col">类型</th>
                    <th scope="col">性质</th>
                    <th scope="col" className="is-num">金额</th>
                    <th scope="col">说明</th>
                    <th scope="col" />
                  </tr>
                </thead>
                <tbody>
                  {costs.map((entry) => (
                    <tr key={entry.id}>
                      <td>{fullDate(entry.occurredAt)}</td>
                      <td>{COST_CATEGORY_LABELS[entry.category]}</td>
                      <td>{COST_KIND_LABELS[entry.kind]}</td>
                      <td className="is-num">{money(entry.amountUsd)}</td>
                      <td className="pm-muted">{entry.note || "—"}</td>
                      <td className="is-actions">
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() =>
                            setConfirming({
                              title: "删除成本记录",
                              body: `确定删除 ${fullDate(entry.occurredAt)} 的 ${money(entry.amountUsd)}${entry.note ? `（${entry.note}）` : ""}？此操作不能撤销。`,
                              run: () => perform(() => hub.deleteCost(entry.id), "已删除"),
                            })
                          }
                        >
                          删除
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        ) : null}

        {tab === "ops" ? (
          <div>
            <p className="pm-caption">
              这里只建立关联，服务器、域名与监控的详情仍在运维中心。
              {placement ? (
                <button type="button" className="pm-link" onClick={() => openApp(placement.agentId, "ops")}>
                  打开运维中心
                </button>
              ) : null}
            </p>
            <div className="pm-filters">
              <Select size="sm" value={linkKind} onChange={(event) => { setLinkKind(event.target.value as ResourceKind); setLinkRef(""); }} aria-label="资源类型">
                {(Object.keys(RESOURCE_KIND_LABELS) as ResourceKind[])
                  .filter((item) => item !== "service")
                  .map((item) => (
                    <option key={item} value={item}>
                      {RESOURCE_KIND_LABELS[item]}
                    </option>
                  ))}
              </Select>
              <Select size="sm" value={linkRef} onChange={(event) => setLinkRef(event.target.value)} aria-label="资源">
                <option value="">选择要关联的 {RESOURCE_KIND_LABELS[linkKind]}</option>
                {linkOptions(linkKind).map((option) => (
                  <option key={option.ref} value={option.ref}>
                    {option.label}
                  </option>
                ))}
              </Select>
              <Button
                variant="primary"
                size="sm"
                disabled={!linkRef}
                onClick={async () => {
                  const option = linkOptions(linkKind).find((item) => item.ref === linkRef);
                  const ok = await perform(() => hub.addLink({ projectId: project.id, kind: linkKind, ref: linkRef, label: option?.label ?? linkRef }), "已关联");
                  if (ok) setLinkRef("");
                }}
              >
                关联
              </Button>
            </div>
            {ops.error ? <p className="pm-caption">运维中心读不到：{ops.error}</p> : null}
            {links.length === 0 ? (
              <Empty title="还没有关联运维资源" description="把项目和服务器、域名、监控连起来，项目详情就能看到运行状态。" />
            ) : (
              <table className="pm-table is-compact">
                <thead>
                  <tr>
                    <th scope="col">类型</th>
                    <th scope="col">资源</th>
                    <th scope="col">运维中心状态</th>
                    <th scope="col" />
                  </tr>
                </thead>
                <tbody>
                  {links.map((link) => {
                    const server = opsServers.find((item) => item.id === link.ref);
                    const proxy = opsProxies.find((item) => item.id === link.ref);
                    const monitor = opsMonitors.find((item) => item.id === link.ref);
                    const opsProject = opsProjects.find((item) => item.id === link.ref);
                    const state =
                      link.kind === "server"
                        ? server
                          ? server.lastTest?.ok
                            ? "可达"
                            : "未验证/不可达"
                          : "运维中心里已不存在"
                        : link.kind === "domain"
                          ? proxy
                            ? `证书至 ${proxy.cert?.expiresAt ? shortDate(proxy.cert.expiresAt.slice(0, 10)) : "未知"}`
                            : "已不存在"
                          : link.kind === "monitor"
                            ? monitor
                              ? monitor.status || "无状态"
                              : "已不存在"
                            : opsProject
                              ? `部署项目 · ${server?.name ?? "未挂服务器"}`
                              : "已不存在";
                    return (
                      <tr key={link.id}>
                        <td>{RESOURCE_KIND_LABELS[link.kind]}</td>
                        <td>
                          <span className="pm-cell-title">{link.label}</span>
                          <span className="pm-cell-sub pm-mono">{link.ref}</span>
                        </td>
                        <td>{state}</td>
                        <td className="is-actions">
                          <Button variant="ghost" size="sm" onClick={() => void perform(() => hub.removeLink(link.id), "已取消关联")}>
                            取消关联
                          </Button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>
        ) : null}

        {tab === "docker" ? (
          <div>
            <p className="pm-caption">
              只读运行态区块：数据来自 Docker 资产与协同中心的只读聚合接口，按已人工确认的 Compose 项目关联统计。真实 Docker 操作（重启/停止/删除等）请到 Docker Desktop 手动完成；本页不提供任何写按钮。
              {placement ? (
                <button type="button" className="pm-link" onClick={() => openApp(placement.agentId, "docker-ops-center")}>
                  打开 Docker 资产与协同中心
                </button>
              ) : null}
            </p>
            {dockerState.loading ? <p className="pm-caption">正在读取 Docker 运行态（只读快照约需数秒）…</p> : null}
            {dockerState.error ? (
              <p className="pm-caption" data-tone="danger">
                Docker 运行态读不到：{dockerState.error}
              </p>
            ) : null}
            {dockerState.data ? (
              <>
                <div className="pm-inline-actions">
                  <Badge tone={dockerState.data.summary.composeProjects > 0 ? "success" : "neutral"} variant="soft" size="sm">
                    Compose 项目 {dockerState.data.summary.composeProjects}
                  </Badge>
                  <Badge tone={dockerState.data.summary.running > 0 ? "success" : "neutral"} variant="soft" size="sm">
                    运行 {dockerState.data.summary.running} / 容器 {dockerState.data.summary.containers}
                  </Badge>
                  <Badge tone={dockerState.data.summary.exited > 0 ? "attention" : "neutral"} variant="soft" size="sm">
                    退出 {dockerState.data.summary.exited}
                  </Badge>
                  <Badge tone={dockerState.data.summary.unhealthy > 0 ? "danger" : "neutral"} variant="soft" size="sm">
                    不健康 {dockerState.data.summary.unhealthy}
                  </Badge>
                  <Badge tone={dockerState.data.summary.restartsTotal > 0 ? "attention" : "neutral"} variant="soft" size="sm">
                    累计重启 {dockerState.data.summary.restartsTotal}
                  </Badge>
                  <Button variant="ghost" size="sm" onClick={() => void loadDocker()}>
                    刷新
                  </Button>
                </div>
                {dockerState.data.summary.composeProjects === 0 ? (
                  <Empty
                    title="尚未关联任何 Docker Compose 项目"
                    description="请到 Docker 资产与协同中心「Compose 项目」页面人工确认关联到本项目的 Compose 项目；未确认项目保持未归属，不会混入本项目。"
                  />
                ) : (
                  <>
                    <h4 className="pm-h4">关联的 Compose 项目</h4>
                    <table className="pm-table is-compact">
                      <thead>
                        <tr>
                          <th scope="col">Compose 项目</th>
                          <th scope="col">容器</th>
                          <th scope="col">运行 / 退出</th>
                          <th scope="col">确认人</th>
                        </tr>
                      </thead>
                      <tbody>
                        {dockerState.data.linkedComposeProjects.map((item) => (
                          <tr key={item.name}>
                            <td>
                              <span className="pm-cell-title pm-mono">{item.name}</span>
                            </td>
                            <td>{item.running + item.exited + item.other}</td>
                            <td>
                              {item.running} / {item.exited}
                            </td>
                            <td>
                              {item.confirmedBy ?? "—"}
                              {item.confirmedAt ? <span className="pm-cell-sub">{shortDate(item.confirmedAt.slice(0, 10))}</span> : null}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>

                    <h4 className="pm-h4">容器（{dockerState.data.containers.length}）</h4>
                    {dockerState.data.containers.length === 0 ? (
                      <p className="pm-caption">已确认的 Compose 项目当前没有关联容器。</p>
                    ) : (
                      <table className="pm-table is-compact">
                        <thead>
                          <tr>
                            <th scope="col">容器</th>
                            <th scope="col">状态</th>
                            <th scope="col">健康</th>
                            <th scope="col">重启</th>
                            <th scope="col">Compose / 服务</th>
                          </tr>
                        </thead>
                        <tbody>
                          {dockerState.data.containers.map((c) => (
                            <tr key={c.id}>
                              <td>
                                <span className="pm-cell-title">{c.name}</span>
                                <span className="pm-cell-sub pm-mono">{c.image}</span>
                              </td>
                              <td>{c.state}</td>
                              <td>{c.health ?? "无健康检查"}</td>
                              <td>{c.restartCount}</td>
                              <td>
                                <span className="pm-mono">{c.composeProject ?? "—"}</span>
                                {c.composeService ? <span className="pm-cell-sub">{c.composeService}</span> : null}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    )}

                    <h4 className="pm-h4">资源占用（只读采样摘要）</h4>
                    <p className="pm-caption">
                      CPU 合计：
                      {dockerState.data.resources.cpuPercentTotal === null ? " N/A" : ` ${dockerState.data.resources.cpuPercentTotal.toFixed(1)}%`} · 内存合计：
                      {dockerState.data.resources.memUsageBytesTotal === null ? " N/A" : ` ${formatBytes(dockerState.data.resources.memUsageBytesTotal)}`} · 网络 rx/tx：
                      {dockerState.data.resources.netRxBytesTotal === null ? " N/A" : ` ${formatBytes(dockerState.data.resources.netRxBytesTotal)}`} /{" "}
                      {dockerState.data.resources.netTxBytesTotal === null ? " N/A" : formatBytes(dockerState.data.resources.netTxBytesTotal)}
                      {dockerState.data.resources.sampledAt ? `（采样于 ${shortDate(dockerState.data.resources.sampledAt.slice(0, 10))}，最近 5 分钟内）` : ""}
                    </p>
                    <p className="pm-caption">{dockerState.data.resources.note}</p>

                    <h4 className="pm-h4">风险告警（本项目的容器）</h4>
                    {dockerState.data.risks.length === 0 ? (
                      <p className="pm-caption">当前没有针对本项目容器的风险发现。</p>
                    ) : (
                      <>
                        <p className="pm-caption">
                          共 {dockerState.data.riskSummary.total} 条：高 {dockerState.data.riskSummary.high} · 中 {dockerState.data.riskSummary.medium} · 低{" "}
                          {dockerState.data.riskSummary.low}
                        </p>
                        <table className="pm-table is-compact">
                          <thead>
                            <tr>
                              <th scope="col">等级</th>
                              <th scope="col">风险</th>
                              <th scope="col">容器</th>
                              <th scope="col">建议</th>
                            </tr>
                          </thead>
                          <tbody>
                            {dockerState.data.risks.slice(0, 12).map((r) => (
                              <tr key={r.id}>
                                <td>{r.grade === "high" ? "高" : r.grade === "medium" ? "中" : "低"}</td>
                                <td>
                                  <span className="pm-cell-title">{r.title}</span>
                                  <span className="pm-cell-sub">{r.reason}</span>
                                </td>
                                <td>{r.containerName ?? "—"}</td>
                                <td>{r.suggestion}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </>
                    )}

                    <h4 className="pm-h4">最近异常</h4>
                    {dockerState.data.recentAnomalies.length === 0 ? (
                      <p className="pm-caption">最近没有异常退出、OOM、重启或高负载事件。</p>
                    ) : (
                      <table className="pm-table is-compact">
                        <thead>
                          <tr>
                            <th scope="col">等级</th>
                            <th scope="col">容器</th>
                            <th scope="col">事件</th>
                            <th scope="col">时间</th>
                          </tr>
                        </thead>
                        <tbody>
                          {dockerState.data.recentAnomalies.map((a) => (
                            <tr key={a.id}>
                              <td>{a.severity === "high" ? "高" : a.severity === "medium" ? "中" : "低"}</td>
                              <td>{a.containerName ?? "—"}</td>
                              <td>{a.summary}</td>
                              <td>{a.at ? a.at.replace("T", " ").slice(0, 19) : "—"}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    )}
                    <p className="pm-caption">{dockerState.data.note}</p>
                  </>
                )}
              </>
            ) : null}
          </div>
        ) : null}

        {tab === "docs" ? (
          <div>
            <h4 className="pm-h4">交付成果</h4>
            {project.deliverables.length === 0 ? (
              <p className="pm-caption">还没有登记交付成果；在「编辑项目」里一行一个写上。</p>
            ) : (
              <ul className="pm-plain-list">
                {project.deliverables.map((item) => (
                  <li key={item}>
                    <span>{item}</span>
                  </li>
                ))}
              </ul>
            )}
            <h4 className="pm-h4">任务交付物</h4>
            {snap.plans.filter((plan) => plan.projectId === project.id && plan.deliverable).length === 0 ? (
              <p className="pm-caption">任务计划里还没有写交付物。</p>
            ) : (
              <ul className="pm-plain-list">
                {snap.plans
                  .filter((plan) => plan.projectId === project.id && plan.deliverable)
                  .map((plan) => (
                    <li key={plan.ticketId}>
                      <span>{tasks.find((task) => task.ticket.ticketId === plan.ticketId)?.ticket.title ?? plan.ticketId}</span>
                      <span className="pm-muted">{plan.deliverable}</span>
                    </li>
                  ))}
              </ul>
            )}
            <h4 className="pm-h4">代码仓库</h4>
            <p className="pm-body-text">
              {project.repoUrl ? (
                <a className="pm-link" href={project.repoUrl} target="_blank" rel="noreferrer">
                  {project.repoUrl}
                </a>
              ) : (
                "未关联代码仓库。"
              )}
            </p>
            <p className="pm-caption">文档本体留在工作区与工单里；这里只做索引，不复制正文。</p>
          </div>
        ) : null}

        {tab === "log" ? (
          audit === null ? (
            <p className="pm-caption">读取中…</p>
          ) : (
            <ul className="pm-audit">
              {audit
                .filter((entry) => entry.target === project.id || entry.detail.includes(project.name) || tasks.some((task) => entry.target === task.ticket.ticketId))
                .slice(0, 80)
                .map((entry, index) => (
                  <li key={`${entry.at}-${index}`}>
                    <span className="pm-muted">{relative(entry.at)}</span>
                    <span className="pm-mono">{entry.action}</span>
                    <span>{entry.detail}</span>
                    <span className="pm-muted">{principalLabel(entry.actor, names)}</span>
                  </li>
                ))}
            </ul>
          )
        ) : null}
      </Section>

      <Confirm
        open={confirming !== null}
        title={confirming?.title ?? ""}
        body={confirming?.body ?? ""}
        confirmLabel="删除"
        onCancel={() => setConfirming(null)}
        onConfirm={() => {
          const run = confirming?.run;
          setConfirming(null);
          if (run) void run();
        }}
      />
      <TaskDrawer key={openTicket ?? "none"} ticketId={openTicket} onClose={() => setOpenTicket(null)} />
      <p className="pm-footnote">
        本项目：{tasks.length} 个任务 · {milestones.length} 个里程碑 · {runs.length} 条执行记录 · {costs.length} 条人工成本 · {links.length} 条运维关联。
        优先级 {PRIORITIES.join(" / ")}。
      </p>
    </>
  );
}

function shortIso(value: string): string {
  return value.slice(0, 10);
}


