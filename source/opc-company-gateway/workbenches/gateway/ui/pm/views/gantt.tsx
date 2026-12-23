/**
 * 甘特图与里程碑 — the plan as time.
 *
 * Bars come from two dates that already exist: the plan's start and the ticket's own due date.
 * Dragging either end writes the plan start (this app) or the due date (the organization's
 * ticket), so the chart never holds a third schedule of its own. Dependencies are the plan's
 * Finish-to-Start edges; a cycle is refused by the server before it can be drawn.
 */
import { useMemo, useRef, useState } from "react";
import { Button, Input, Segmented, Select } from "@prismshadow/penguin-ui";
import { useApp } from "../app.js";
import { ColumnMark, Empty, Section } from "../components.js";
import { COLUMN_LABEL, dayDiff, fullDate, shortDate, today } from "../format.js";
import { TaskDrawer } from "./task-drawer.js";

type Zoom = "week" | "month" | "quarter";

const DAY_WIDTH: Record<Zoom, number> = { week: 26, month: 9, quarter: 4 };

function addDays(date: string, days: number): string {
  const at = Date.parse(`${date}T00:00:00Z`);
  if (Number.isNaN(at)) return date;
  return new Date(at + days * 86_400_000).toISOString().slice(0, 10);
}

function monthTicks(start: string, end: string): Array<{ date: string; label: string; span: number }> {
  const ticks: Array<{ date: string; label: string; span: number }> = [];
  let cursor = `${start.slice(0, 7)}-01`;
  while (cursor <= end) {
    const next = new Date(Date.parse(`${cursor}T00:00:00Z`));
    next.setUTCMonth(next.getUTCMonth() + 1);
    const nextIso = next.toISOString().slice(0, 10);
    const from = cursor < start ? start : cursor;
    const to = nextIso > addDays(end, 1) ? addDays(end, 1) : nextIso;
    ticks.push({ date: cursor, label: `${Number(cursor.slice(5, 7))} 月`, span: Math.max(0, dayDiff(from, to)) });
    cursor = nextIso;
  }
  return ticks.filter((tick) => tick.span > 0);
}

export function Gantt() {
  const { snap, org, perform, hub, go } = useApp();
  const [scope, setScope] = useState("");
  const [zoom, setZoom] = useState<Zoom>("month");
  const [onlyLate, setOnlyLate] = useState(false);
  const [openTicket, setOpenTicket] = useState<string | null>(null);
  const [drag, setDrag] = useState<{ ticketId: string; edge: "start" | "end"; deltaDays: number } | null>(null);
  const dragRef = useRef<{ ticketId: string; edge: "start" | "end"; originX: number; base: string } | null>(null);

  const projects = scope ? snap.projects.filter((item) => item.id === scope) : snap.projects;
  const rows = useMemo(() => {
    return projects.map((project) => {
      const tasks = snap.derived.ticketViews
        .filter((view) => view.projectId === project.id)
        .filter((view) => (onlyLate ? view.overdueDays > 0 || view.column === "blocked" : true))
        .map((view) => {
          const plan = snap.plans.find((item) => item.ticketId === view.ticket.ticketId);
          const start = plan?.plannedStart || (view.ticket.due ? addDays(view.ticket.due.slice(0, 10), -3) : project.startDate || today());
          const end = view.ticket.due ? view.ticket.due.slice(0, 10) : addDays(start, 3);
          return { view, start, end: end < start ? start : end, plan };
        });
      return { project, tasks };
    });
  }, [projects, snap.derived.ticketViews, snap.plans, onlyLate]);

  const allDates = rows.flatMap((row) => [
    ...(row.project.startDate ? [row.project.startDate] : []),
    ...(row.project.plannedEnd ? [row.project.plannedEnd] : []),
    ...row.tasks.flatMap((task) => [task.start, task.end]),
  ]);
  const milestones = snap.milestones.filter((item) => projects.some((project) => project.id === item.projectId));
  for (const milestone of milestones) if (milestone.dueAt) allDates.push(milestone.dueAt);

  const start = allDates.length > 0 ? allDates.slice().sort()[0] as string : today();
  const end = allDates.length > 0 ? allDates.slice().sort().slice(-1)[0] as string : addDays(today(), 30);
  const from = addDays(start, -3);
  const to = addDays(end, 7);
  const totalDays = Math.max(7, dayDiff(from, to));
  const unit = DAY_WIDTH[zoom];
  const width = totalDays * unit;

  const x = (date: string) => Math.max(0, dayDiff(from, date)) * unit;
  const lateMilestones = milestones.filter((item) => item.status !== "reached" && item.dueAt && dayDiff(today(), item.dueAt) <= 14);

  const beginDrag = (ticketId: string, edge: "start" | "end", base: string, event: React.PointerEvent) => {
    event.stopPropagation();
    (event.target as HTMLElement).setPointerCapture(event.pointerId);
    dragRef.current = { ticketId, edge, originX: event.clientX, base };
    setDrag({ ticketId, edge, deltaDays: 0 });
  };
  const moveDrag = (event: React.PointerEvent) => {
    const state = dragRef.current;
    if (!state) return;
    setDrag({ ticketId: state.ticketId, edge: state.edge, deltaDays: Math.round((event.clientX - state.originX) / unit) });
  };
  const endDrag = async () => {
    const state = dragRef.current;
    const current = drag;
    dragRef.current = null;
    setDrag(null);
    if (!state || !current || current.deltaDays === 0) return;
    const next = addDays(state.base, current.deltaDays);
    if (state.edge === "end") {
      await perform(() => org!.update(state.ticketId, { due: next }), `截止日期改为 ${next}`);
    } else {
      const plan = snap.plans.find((item) => item.ticketId === state.ticketId);
      await perform(
        () => hub.savePlan(state.ticketId, { projectId: plan?.projectId, dependencies: plan?.dependencies ?? [], plannedStart: next }),
        `计划开始改为 ${next}`,
      );
    }
  };

  const links = rows.flatMap((row) =>
    row.tasks.flatMap((task) =>
      task.view.dependencies
        .map((dep) => {
          const source = row.tasks.find((item) => item.view.ticket.ticketId === dep);
          if (!source) return null;
          return { id: `${dep}-${task.view.ticket.ticketId}`, from: source, to: task };
        })
        .filter((item): item is { id: string; from: typeof task; to: typeof task } => item !== null),
    ),
  );

  if (snap.derived.ticketViews.length === 0) {
    return (
      <Section title="甘特图" description="任务有日期后才会出现在时间线上。" level={2}>
        <Empty title="还没有任务" description="在项目看板里新建任务，给它一个截止日期，再把它排进项目。" />
      </Section>
    );
  }

  return (
    <>
      <Section
        title="项目时间线"
        description="拖右端改截止日期（写原生工单），拖左端改计划开始（写项目计划）；依赖为 Finish-to-Start。"
        level={2}
        actions={
          <div className="pm-inline-actions">
            <Select size="sm" value={scope} onChange={(event) => setScope(event.target.value)} aria-label="范围">
              <option value="">公司级（全部项目）</option>
              {snap.projects.map((project) => (
                <option key={project.id} value={project.id}>
                  {project.name}
                </option>
              ))}
            </Select>
            <Segmented
              options={[
                { value: "week", label: "周" },
                { value: "month", label: "月" },
                { value: "quarter", label: "季度" },
              ]}
              value={zoom}
              onChange={(next) => setZoom(next as Zoom)}
            />
            <Button variant={onlyLate ? "primary" : "secondary"} size="sm" onClick={() => setOnlyLate(!onlyLate)}>
              只看延期/阻塞
            </Button>
          </div>
        }
      >
        <div className="pm-gantt">
          <div className="pm-gantt-labels">
            <div className="pm-gantt-head">项目 / 任务</div>
            {rows.map((row) => (
              <div key={row.project.id} className="pm-gantt-labels-block">
                <button type="button" className="pm-gantt-project" onClick={() => go(`/project/${row.project.id}`)}>
                  {row.project.name}
                  <span className="pm-muted">{row.tasks.length} 任务</span>
                </button>
                {row.tasks.map((task) => (
                  <button key={task.view.ticket.ticketId} type="button" className="pm-gantt-task" onClick={() => setOpenTicket(task.view.ticket.ticketId)}>
                    <span className="pm-gantt-task-title">{task.view.ticket.title}</span>
                    <span className="pm-muted">{COLUMN_LABEL[task.view.column]}</span>
                  </button>
                ))}
              </div>
            ))}
          </div>

          <div className="pm-gantt-track" onPointerMove={moveDrag} onPointerUp={() => void endDrag()} onPointerLeave={() => void endDrag()}>
            <div style={{ width, position: "relative" }}>
              <div className="pm-gantt-axis" style={{ width }}>
                {monthTicks(from, to).map((tick) => (
                  <span key={tick.date} className="pm-gantt-axis-tick" style={{ left: x(tick.date), width: tick.span * unit }}>
                    {tick.label}
                  </span>
                ))}
                <span className="pm-gantt-today" style={{ left: x(today()) }} aria-hidden="true" />
              </div>

              <svg className="pm-gantt-links" width={width} height={rows.reduce((sum, row) => sum + 26 + row.tasks.length * 30, 0)} aria-hidden="true">
                {links.map((link, index) => {
                  const rowIndex = rows.findIndex((row) => row.project.id === rows.find((item) => item.tasks.includes(link.to))?.project.id);
                  const rowStart = rows.slice(0, Math.max(0, rowIndex)).reduce((sum, row) => sum + 26 + row.tasks.length * 30, 0);
                  const fromIndex = rows[rowIndex]?.tasks.indexOf(link.from) ?? 0;
                  const toIndex = rows[rowIndex]?.tasks.indexOf(link.to) ?? 0;
                  const y1 = rowStart + 26 + fromIndex * 30 + 15;
                  const y2 = rowStart + 26 + toIndex * 30 + 15;
                  const x1 = x(link.from.end) + unit;
                  const x2 = x(link.to.start);
                  return (
                    <path
                      key={`${link.id}-${index}`}
                      d={`M ${x1} ${y1} H ${x1 + 8} V ${y2} H ${x2}`}
                      fill="none"
                      stroke="var(--ui-line)"
                      strokeWidth="1.5"
                    />
                  );
                })}
              </svg>

              {rows.map((row) => (
                <div key={row.project.id} className="pm-gantt-block">
                  <div className="pm-gantt-row is-project">
                    {row.project.startDate ? (
                      <span
                        className="pm-gantt-bar is-summary"
                        style={{
                          left: x(row.project.startDate),
                          width: Math.max(unit, x(row.project.plannedEnd || row.project.startDate) - x(row.project.startDate)),
                        }}
                        title={`${row.project.name}：${fullDate(row.project.startDate)} → ${fullDate(row.project.plannedEnd)}`}
                      />
                    ) : null}
                    {milestones
                      .filter((item) => item.projectId === row.project.id)
                      .map((item) => (
                        <span
                          key={item.id}
                          className="pm-gantt-milestone"
                          style={{ left: x(item.dueAt) }}
                          title={`${item.name} · ${fullDate(item.dueAt)}`}
                          data-late={item.dueAt < today() && item.status !== "reached" ? "true" : undefined}
                        />
                      ))}
                  </div>
                  {row.tasks.map((task) => {
                    const dragging = drag && drag.ticketId === task.view.ticket.ticketId ? drag.deltaDays : 0;
                    const left = x(task.start) + (drag?.ticketId === task.view.ticket.ticketId && drag.edge === "start" ? dragging * unit : 0);
                    const right = x(task.end) + (drag?.ticketId === task.view.ticket.ticketId && drag.edge === "end" ? dragging * unit : 0);
                    const late = task.view.overdueDays > 0;
                    return (
                      <div key={task.view.ticket.ticketId} className="pm-gantt-row">
                        <span
                          className="pm-gantt-bar"
                          data-column={task.view.column}
                          data-late={late ? "true" : undefined}
                          style={{ left, width: Math.max(unit * 1.5, right - left) }}
                          onClick={() => setOpenTicket(task.view.ticket.ticketId)}
                          title={`${task.view.ticket.title} · 计划 ${fullDate(task.start)} → ${fullDate(task.end)}${late ? ` · 逾期 ${task.view.overdueDays} 天` : ""}`}
                        >
                          <span className="pm-gantt-bar-label">{task.view.ticket.title}</span>
                          <span
                            className="pm-gantt-handle is-start"
                            onPointerDown={(event) => beginDrag(task.view.ticket.ticketId, "start", task.start, event)}
                            aria-hidden="true"
                          />
                          <span
                            className="pm-gantt-handle is-end"
                            onPointerDown={(event) => beginDrag(task.view.ticket.ticketId, "end", task.end, event)}
                            aria-hidden="true"
                          />
                        </span>
                        {late ? <span className="pm-gantt-late-mark" style={{ left: right + 6 }}>逾期 {task.view.overdueDays} 天</span> : null}
                      </div>
                    );
                  })}
                </div>
              ))}
            </div>
          </div>
        </div>
      </Section>

      <Section title="里程碑" description={`${milestones.length} 个 · 两周内到期 ${lateMilestones.length} 个`} level={2}>
        {milestones.length === 0 ? (
          <Empty title="还没有里程碑" description="在项目工作区的「里程碑」里加关键节点，甘特图上会出现菱形标记。" />
        ) : (
          <table className="pm-table is-compact">
            <thead>
              <tr>
                <th scope="col">里程碑</th>
                <th scope="col">项目</th>
                <th scope="col">日期</th>
                <th scope="col">状态</th>
                <th scope="col">距今天</th>
              </tr>
            </thead>
            <tbody>
              {milestones
                .slice()
                .sort((a, b) => (a.dueAt < b.dueAt ? -1 : 1))
                .map((item) => {
                  const project = snap.projects.find((project) => project.id === item.projectId);
                  const days = dayDiff(today(), item.dueAt);
                  return (
                    <tr key={item.id}>
                      <td>{item.name}</td>
                      <td>{project?.name ?? "—"}</td>
                      <td>{shortDate(item.dueAt)}</td>
                      <td>{item.status === "reached" ? "已达成" : item.status === "missed" ? "已逾期" : "计划中"}</td>
                      <td className="is-num" data-tone={days < 0 && item.status !== "reached" ? "danger" : undefined}>
                        {days < 0 ? `逾期 ${-days} 天` : `${days} 天`}
                      </td>
                    </tr>
                  );
                })}
            </tbody>
          </table>
        )}
      </Section>

      <Section title="延期任务" description="按逾期天数排，先处理最久的。" level={2}>
        {snap.derived.ticketViews.filter((view) => view.overdueDays > 0 && view.ticket.status !== "done").length === 0 ? (
          <Empty title="没有延期任务" />
        ) : (
          <ul className="pm-plain-list">
            {snap.derived.ticketViews
              .filter((view) => view.overdueDays > 0 && view.ticket.status !== "done")
              .sort((a, b) => b.overdueDays - a.overdueDays)
              .slice(0, 12)
              .map((view) => (
                <li key={view.ticket.ticketId}>
                  <button type="button" className="pm-link-row" onClick={() => setOpenTicket(view.ticket.ticketId)}>
                    {view.ticket.title}
                  </button>
                  <span className="pm-muted">
                    <ColumnMark column={view.column} /> · 逾期 {view.overdueDays} 天（{shortDate(view.ticket.due)}）
                  </span>
                </li>
              ))}
          </ul>
        )}
      </Section>

      <TaskDrawer key={openTicket ?? "none"} ticketId={openTicket} onClose={() => setOpenTicket(null)} />
      <p className="pm-footnote">
        时间线 {fullDate(from)} → {fullDate(to)} · 每格 {unit} 像素一日 · 循环依赖会被后端拒绝。
      </p>
    </>
  );
}
