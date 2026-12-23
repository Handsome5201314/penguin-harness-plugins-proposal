/**
 * 项目总览 — one page for the person who answers for the whole portfolio.
 *
 * Everything is counted from the same records the other screens read: projects and plans from
 * this app, task state from the organization's tickets, executors from Agent Gateway. A block
 * whose source is unavailable says so instead of showing a zero.
 */
import { useMemo } from "react";
import { Badge, Button } from "@prismshadow/penguin-ui";
import { useApp } from "../app.js";
import { Empty, HealthMark, Rail, Section, Stat, StatRow, StatusPill } from "../components.js";
import {
  ASSIGNMENT_LABEL,
  ASSIGNMENT_TONE,
  HEALTH_TONE,
  PROJECT_TONE,
  TICKET_STATUS_LABEL,
  blockerHours,
  dayDiff,
  dueLabel,
  fullDate,
  money,
  percent,
  principalLabel,
  railSegments,
  relative,
  shortDate,
  today,
} from "../format.js";
import { APPROVAL_STATUS_LABELS, PROJECT_STATUS_LABELS } from "../types.js";
import type { ProjectView } from "../types.js";

export function Dashboard() {
  const { snap, names, go, open, gateway } = useApp();
  // The dashboard is the company as it stands today: an archived project keeps its plan and its
  // money but is out of every count here, exactly as it is out of the sidebar.
  const projects = useMemo(() => snap.projects.filter((item) => item.status !== "archived"), [snap.projects]);
  const liveIds = useMemo(() => new Set(projects.map((item) => item.id)), [projects]);
  const views = snap.derived.projectViews.filter((view) => liveIds.has(view.projectId));
  const tickets = snap.derived.ticketViews;

  const active = projects.filter((item) => item.status === "active");
  const planning = projects.filter((item) => item.status === "planning" || item.status === "ready");
  const atRisk = views.filter((view) => {
    const project = snap.projects.find((item) => item.id === view.projectId);
    if (!project) return false;
    return project.health === "at_risk" || project.health === "off_track" || view.counts.blocked > 0 || view.overdueDays > 0;
  });
  const overdue = tickets.filter((item) => item.overdueDays > 0 && item.ticket.status !== "done");
  const pendingApprovals = snap.approvals.filter((item) => item.status === "pending");
  const openBlockers = snap.blockers.filter((item) => item.status === "open");
  const runningAssignments = gateway.assignments.filter((item) => item.status === "claimed" || item.status === "in_progress" || item.status === "starting");

  const budgetTotal = views.reduce((sum, view) => sum + view.cost.budgetUsd, 0);
  const actualTotal = views.reduce((sum, view) => sum + view.cost.actualUsd, 0);
  const utilization = budgetTotal > 0 ? actualTotal / budgetTotal : 0;

  const ranking = useMemo(
    () =>
      views
        .slice()
        .sort((a, b) => b.progress - a.progress || b.counts.total - a.counts.total)
        .slice(0, 6),
    [views],
  );

  const milestones = useMemo(() => {
    const rows = snap.milestones
      .map((item) => {
        const project = snap.projects.find((project) => project.id === item.projectId);
        return { milestone: item, project, days: item.dueAt ? dayDiff(today(), item.dueAt) : 0 };
      })
      .filter((row) => row.milestone.status !== "reached" && liveIds.has(row.milestone.projectId))
      .sort((a, b) => a.days - b.days);
    return rows.slice(0, 6);
  }, [snap.milestones, snap.projects, liveIds]);

  const activity = useMemo(
    () =>
      tickets
        .slice()
        .sort((a, b) => (a.ticket.updatedAt < b.ticket.updatedAt ? 1 : -1))
        .slice(0, 7),
    [tickets],
  );

  const decisions = openBlockers
    .filter((item) => item.decisionOwner || /^user:/.test(item.owner))
    .concat(openBlockers.filter((item) => !item.decisionOwner && !/^user:/.test(item.owner)))
    .slice(0, 5);

  const budgetRows = views
    .slice()
    .sort((a, b) => b.cost.utilization - a.cost.utilization)
    .slice(0, 6);

  if (projects.length === 0) {
    return (
      <Section title="还没有项目" description="从建立第一个项目开始：一个项目对应一条业务线的一段交付。">
        <Empty
          title="公司还没有登记任何项目"
          description="可以手工新建，也可以把运维中心已经存在的部署项目导入成公司项目，再往里放工单。"
          action={
            <div className="pm-inline-actions">
              <Button variant="primary" onClick={() => go("/projects?new=1")}>
                新建项目
              </Button>
              <Button variant="secondary" onClick={() => go("/projects")}>
                从运维中心导入
              </Button>
            </div>
          }
        />
      </Section>
    );
  }

  return (
    <>
      <StatRow>
        <Stat label="全部项目" value={projects.length} hint={`${projects.filter((item) => item.status === "done").length} 个已完成`} onClick={() => go("/projects")} />
        <Stat label="进行中" value={active.length} hint="状态为「进行中」" onClick={() => go("/projects")} strong />
        <Stat label="规划中" value={planning.length} hint="规划中 + 待启动" onClick={() => go("/projects")} />
        <Stat
          label="风险项目"
          value={atRisk.length}
          tone={atRisk.length > 0 ? "attention" : "success"}
          hint="健康度异常、有阻塞或已过计划结束"
          onClick={() => go("/projects")}
        />
        <Stat
          label="已逾期任务"
          value={overdue.length}
          tone={overdue.length > 0 ? "danger" : "success"}
          hint={overdue.length > 0 ? `最久 ${Math.max(...overdue.map((item) => item.overdueDays))} 天` : "没有逾期"}
          onClick={() => go("/board")}
        />
        <Stat
          label="待审批"
          value={pendingApprovals.length}
          tone={pendingApprovals.length > 0 ? "attention" : "neutral"}
          hint="执行前、验收、预算与变更"
          onClick={() => go("/approvals")}
        />
        <Stat
          label="执行中的 Agent 任务"
          value={gateway.error ? "—" : runningAssignments.length}
          tone={gateway.error ? "neutral" : runningAssignments.length > 0 ? "success" : "neutral"}
          hint={gateway.error ? "公司总控台未接入" : `${gateway.executors.filter((item) => item.online).length} 个执行器在线`}
          onClick={() => open("tasks")}
        />
        <Stat
          label="预算使用率"
          value={budgetTotal > 0 ? percent(utilization) : "未设预算"}
          tone={utilization > 1 ? "danger" : utilization > 0.8 ? "attention" : "success"}
          hint={budgetTotal > 0 ? `${money(actualTotal)} / ${money(budgetTotal)}` : "项目还没有批准预算"}
          onClick={() => go("/costs")}
        />
      </StatRow>

      <div className="pm-grid-two">
        <Section title="项目健康度" description="进度按已完成任务计；一条竖线读出一个项目的任务分布。" level={2}>
          <table className="pm-table">
            <thead>
              <tr>
                <th scope="col">项目</th>
                <th scope="col">健康</th>
                <th scope="col" className="is-num">进度</th>
                <th scope="col">任务分布</th>
                <th scope="col" className="is-num">预算</th>
              </tr>
            </thead>
            <tbody>
              {views.map((view) => {
                const project = snap.projects.find((item) => item.id === view.projectId);
                if (!project) return null;
                return (
                  <tr key={view.projectId} className="is-clickable" onClick={() => go(`/project/${view.projectId}`)}>
                    <td>
                      <span className="pm-cell-title">{project.name}</span>
                      <span className="pm-cell-sub">
                        {PROJECT_STATUS_LABELS[project.status]} · {project.code}
                      </span>
                    </td>
                    <td>
                      <HealthMark health={project.health} />
                    </td>
                    <td className="is-num">
                      {view.counts.total === 0 ? <span className="pm-muted">无任务</span> : `${view.progress}%`}
                    </td>
                    <td>
                      <Rail segments={railSegments(view.counts)} width={120} empty="还没有任务" />
                    </td>
                    <td className="is-num">
                      {view.cost.budgetUsd > 0 ? (
                        <span data-tone={view.cost.utilization > 1 ? "danger" : view.cost.utilization > 0.8 ? "attention" : "neutral"}>
                          {percent(view.cost.utilization)}
                        </span>
                      ) : (
                        <span className="pm-muted">未设</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </Section>

        <Section title="项目进度排行" description="按已完成任务占比排序，只列前六。" level={2}>
          <ol className="pm-rank">
            {ranking.map((row) => {
              const project = snap.projects.find((item) => item.id === row.projectId);
              if (!project) return null;
              return (
                <li key={row.projectId}>
                  <button type="button" className="pm-rank-row" onClick={() => go(`/project/${row.projectId}`)}>
                    <span className="pm-rank-name">{project.name}</span>
                    <span className="pm-rank-value">{row.counts.total === 0 ? "—" : `${row.progress}%`}</span>
                    <Rail segments={railSegments(row.counts)} height={4} />
                    <span className="pm-rank-meta">
                      {row.counts.done}/{row.counts.total} 完成
                      {row.counts.blocked > 0 ? ` · ${row.counts.blocked} 阻塞` : ""}
                      {row.counts.overdue > 0 ? ` · ${row.counts.overdue} 逾期` : ""}
                    </span>
                  </button>
                </li>
              );
            })}
          </ol>
        </Section>
      </div>

      <div className="pm-grid-two">
        <Section title="近期里程碑" description="按日期排序，逾期在前。" level={2}>
          {milestones.length === 0 ? (
            <Empty title="还没有里程碑" description="在项目详情里给项目加一个关键节点，项目总览会按日期排出来。" />
          ) : (
            <ul className="pm-timeline">
              {milestones.map((row) => (
                <li key={row.milestone.id}>
                  <button type="button" className="pm-timeline-row" onClick={() => row.project && go(`/project/${row.project.id}`)}>
                    <span className="pm-timeline-date" data-tone={row.days < 0 ? "danger" : row.days <= 7 ? "attention" : "neutral"}>
                      {shortDate(row.milestone.dueAt)}
                    </span>
                    <span className="pm-timeline-body">
                      <span className="pm-cell-title">{row.milestone.name}</span>
                      <span className="pm-cell-sub">
                        {row.project?.name ?? "未知项目"} · {row.days < 0 ? `逾期 ${-row.days} 天` : row.days === 0 ? "今天" : `${row.days} 天后`}
                      </span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </Section>

        <Section title="预算消耗" description="实际 = 人工录入 + 原生财务接口的模型成本 + 待结算。" level={2}>
          {budgetRows.length === 0 ? (
            <Empty title="还没有项目" />
          ) : (
            <ul className="pm-budget-list">
              {budgetRows.map((row) => {
                const project = snap.projects.find((item) => item.id === row.projectId);
                if (!project) return null;
                const share = row.cost.budgetUsd > 0 ? Math.min(1, row.cost.utilization) : 0;
                return (
                  <li key={row.projectId}>
                    <button type="button" className="pm-budget-row" onClick={() => go(`/project/${row.projectId}`)}>
                      <span className="pm-budget-name">{project.name}</span>
                      <span className="pm-budget-bar" aria-hidden="true">
                        <span
                          className="pm-budget-fill"
                          data-tone={row.cost.utilization > 1 ? "danger" : row.cost.utilization > 0.8 ? "attention" : "neutral"}
                          style={{ width: `${share * 100}%` }}
                        />
                      </span>
                      <span className="pm-budget-value">
                        {money(row.cost.actualUsd)}
                        {row.cost.budgetUsd > 0 ? <span className="pm-muted"> / {money(row.cost.budgetUsd)}</span> : <span className="pm-muted"> / 未设预算</span>}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </Section>
      </div>

      <div className="pm-grid-two">
        <Section
          title="最新任务动态"
          description={`来自组织工单的更新时间 · 读取于 ${relative(snap.native.readAt)}`}
          level={2}
          actions={
            <Button variant="ghost" size="sm" onClick={() => go("/board")}>
              看看板
            </Button>
          }
        >
          <ul className="pm-feed">
            {activity.map((row) => (
              <li key={row.ticket.ticketId}>
                <button type="button" className="pm-feed-row" onClick={() => go(row.projectId ? `/project/${row.projectId}` : "/board")}>
                  <span className="pm-feed-title">{row.ticket.title}</span>
                  <span className="pm-feed-meta">
                    <StatusPill status={row.ticket.status} label={row.column === "blocked" ? "阻塞" : TICKET_STATUS_LABEL[row.ticket.status]} tone={row.column === "done" ? "done" : row.column === "blocked" ? "danger" : row.column === "in_review" ? "attention" : "success"} />
                    <span className="pm-muted">{row.ownerName || "未指派"}</span>
                    <span className="pm-muted">{relative(row.ticket.updatedAt)}</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </Section>

        <Section
          title="Agent 执行动态"
          description={gateway.error ? "公司总控台未接入" : `执行器 ${gateway.executors.length} 个 · 在线 ${gateway.executors.filter((item) => item.online).length} 个`}
          level={2}
          actions={
            <Button variant="ghost" size="sm" onClick={() => open("tasks")}>
              任务中心
            </Button>
          }
        >
          {gateway.error ? (
            <p className="pm-caption pm-muted">读不到 Agent Gateway：{gateway.error}。这里不显示推测的执行状态。</p>
          ) : gateway.assignments.length === 0 ? (
            <Empty title="还没有派给执行器的任务" description="在任务详情里选一个执行器派单，执行记录会出现在这里。" />
          ) : (
            <ul className="pm-feed">
              {gateway.assignments.slice(0, 7).map((item) => (
                <li key={item.id}>
                  <div className="pm-feed-row is-static">
                    <span className="pm-feed-title">{item.title || item.ticketId}</span>
                    <span className="pm-feed-meta">
                      <Badge tone={ASSIGNMENT_TONE[item.status] ?? "neutral"} variant="soft" size="sm">
                        {ASSIGNMENT_LABEL[item.status] ?? item.status}
                      </Badge>
                      <span className="pm-muted">{item.executorName}</span>
                      <span className="pm-muted">{relative(item.updatedAt)}</span>
                    </span>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Section>
      </div>

      <div className="pm-grid-two">
        <Section
          title="待处理审批"
          description={`${pendingApprovals.length} 项等待一个人签字`}
          level={2}
          actions={
            <Button variant="ghost" size="sm" onClick={() => go("/approvals")}>
              全部审批
            </Button>
          }
        >
          {pendingApprovals.length === 0 ? (
            <Empty title="没有待批事项" />
          ) : (
            <ul className="pm-feed">
              {pendingApprovals.slice(0, 6).map((item) => {
                const project = snap.projects.find((project) => project.id === item.projectId);
                return (
                  <li key={item.id}>
                    <button type="button" className="pm-feed-row" onClick={() => go("/approvals")}>
                      <span className="pm-feed-title">{item.title}</span>
                      <span className="pm-feed-meta">
                        <Badge tone="attention" variant="soft" size="sm">
                          {APPROVAL_STATUS_LABELS[item.status]}
                        </Badge>
                        <span className="pm-muted">{project?.name ?? "项目"}</span>
                        <span className="pm-muted">{principalLabel(item.requestedBy, names)}</span>
                        {item.amountUsd > 0 ? <span className="pm-muted">{money(item.amountUsd)}</span> : null}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </Section>

        <Section title="需要 CEO 决策" description="阻塞里指定了决策人，或由人而不是 Agent 负责解除的事项。" level={2}>
          {decisions.length === 0 ? (
            <Empty title="没有等你拍板的事" />
          ) : (
            <ul className="pm-feed">
              {decisions.map((item) => {
                const project = snap.projects.find((project) => project.id === item.projectId);
                const hours = blockerHours(item.openedAt);
                return (
                  <li key={item.id}>
                    <button type="button" className="pm-feed-row" onClick={() => go("/approvals")}>
                      <span className="pm-feed-title">{item.reason}</span>
                      <span className="pm-feed-meta">
                        <Badge tone={hours >= snap.settings.blockerEscalateHours ? "danger" : "attention"} variant="soft" size="sm">
                          已阻塞 {hours} 小时
                        </Badge>
                        <span className="pm-muted">{project?.name ?? "项目"}</span>
                        <span className="pm-muted">
                          {item.decisionOwner ? `待 ${principalLabel(item.decisionOwner, names)} 决策` : `待 ${principalLabel(item.owner, names)}`}
                        </span>
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </Section>
      </div>

      <Section
        title="最近发生的项目阻塞"
        description={`${openBlockers.length} 个未解除 · 超过 ${snap.settings.blockerEscalateHours} 小时自动升级`}
        level={2}
      >
        {openBlockers.length === 0 ? (
          <Empty title="没有阻塞" description="任务被卡住时，在任务详情里记一条阻塞，它就会出现在这里和审批中心。" />
        ) : (
          <table className="pm-table">
            <thead>
              <tr>
                <th scope="col">项目</th>
                <th scope="col">原因</th>
                <th scope="col">谁先动</th>
                <th scope="col" className="is-num">已阻塞</th>
                <th scope="col">下一步</th>
              </tr>
            </thead>
            <tbody>
              {openBlockers.slice(0, 8).map((item) => {
                const project = snap.projects.find((project) => project.id === item.projectId);
                const hours = blockerHours(item.openedAt);
                return (
                  <tr key={item.id} className="is-clickable" onClick={() => go("/approvals")}>
                    <td>{project?.name ?? "—"}</td>
                    <td className="pm-cell-wide">{item.reason}</td>
                    <td>{item.decisionOwner ? principalLabel(item.decisionOwner, names) : principalLabel(item.owner, names)}</td>
                    <td className="is-num" data-tone={hours >= snap.settings.blockerEscalateHours ? "danger" : undefined}>
                      {hours} 小时
                    </td>
                    <td className="pm-muted">{item.nextAction || "未写下一步"}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </Section>

      <p className="pm-footnote">
        数据来源：项目与计划（本应用，修订 {snap.revision}）· 任务状态（组织原生工单 {snap.native.tickets.length} 条，{relative(snap.native.readAt)} 读取）· 执行器（Agent
        Gateway{gateway.error ? "，未接入" : ` ${gateway.status?.app.protocol ?? ""}`}）· 模型成本（{snap.settings.finance ? `${snap.settings.finance.period} 账单快照` : "尚未同步原生财务接口"}）。
      </p>
    </>
  );
}

export { PROJECT_TONE, HEALTH_TONE, dueLabel, fullDate, PROJECT_STATUS_LABELS, type ProjectView };
