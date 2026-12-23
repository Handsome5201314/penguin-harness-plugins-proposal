/**
 * 项目看板 — the working surface.
 *
 * Seven columns, all derived: a ticket's own status plus whether its predecessors are done.
 * Dropping a card writes the ticket's status through the organization's API; the plan
 * (project, dependencies) is never touched by a drag.
 */
import { useMemo, useState } from "react";
import { Button, Input, Modal, Segmented, Select, Textarea, toastError } from "@prismshadow/penguin-ui";
import { useApp } from "../app.js";
import { ColumnMark, Empty, Rail, Section } from "../components.js";
import { COLUMN_HINT, COLUMN_LABEL, COLUMN_TO_TICKET, columnAfterMove, dueLabel, principalLabel, sameStatusReason } from "../format.js";
import { PRIORITIES } from "../types.js";
import { TaskDrawer } from "./task-drawer.js";

export function Board() {
  const { snap, names, org, hub, perform, actor, go } = useApp();
  const [projectId, setProjectId] = useState<string>("");
  const [query, setQuery] = useState("");
  const [mine, setMine] = useState<"all" | "mine">("all");
  const [openTicket, setOpenTicket] = useState<string | null>(null);
  const [dragging, setDragging] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [newTask, setNewTask] = useState({ title: "", goal: "", acceptance: "", priority: "P1", due: "", projectId: "", parent: "" });

  const rows = snap.derived.ticketViews.filter((view) => {
    if (projectId && view.projectId !== projectId) return false;
    if (mine === "mine" && view.ticket.owner !== actor) return false;
    if (query) {
      const haystack = `${view.ticket.title} ${view.ticket.ticketId} ${view.ownerName}`.toLowerCase();
      if (!haystack.includes(query.toLowerCase())) return false;
    }
    return true;
  });

  const columns = useMemo(
    () =>
      snap.boardColumns.map((column) => ({
        column,
        rows: rows.filter((view) => view.column === column),
      })),
    [snap.boardColumns, rows],
  );

  const drop = async (column: string, ticketId: string) => {
    setDropTarget(null);
    setDragging(null);
    const view = snap.derived.ticketViews.find((item) => item.ticket.ticketId === ticketId);
    if (!view || view.column === column) return;
    const target = COLUMN_TO_TICKET[column];
    if (!target) {
      toastError("「阻塞」不是工单状态：打开任务，填原因并标记阻塞。");
      return;
    }
    if (column === "done") {
      const accepted = snap.approvals.some(
        (item) => item.ticketId === ticketId && item.kind === "acceptance" && item.status === "approved",
      );
      if (!accepted) {
        toastError("没有验收通过的记录，不能把任务标成完成。打开任务提交成果验收。");
        return;
      }
    }
    if (target === view.ticket.status) {
      toastError(sameStatusReason(view.ticket.blocked));
      return;
    }
    const landed = columnAfterMove(column, view.unmet.length);
    await perform(() => org!.move(ticketId, target, `项目看板：拖到${COLUMN_LABEL[column]}`), `已移到${COLUMN_LABEL[landed]}`);
  };

  return (
    <>
      <Section
        title="任务看板"
        description="同一份工单，在这里按状态看；拖一张卡片就是改它的状态。"
        level={2}
        actions={
          <div className="pm-inline-actions">
            <Button variant="primary" size="sm" onClick={() => setCreating(true)}>
              新建任务
            </Button>
          </div>
        }
      >
        <div className="pm-filters">
          <Select size="sm" value={projectId} onChange={(event) => setProjectId(event.target.value)} aria-label="项目">
            <option value="">全部项目</option>
            {snap.projects.map((project) => (
              <option key={project.id} value={project.id}>
                {project.name}
              </option>
            ))}
          </Select>
          <Input size="sm" placeholder="搜索任务" value={query} onChange={(event) => setQuery(event.target.value)} aria-label="搜索任务" />
          <Segmented
            options={[
              { value: "all", label: "全部任务" },
              { value: "mine", label: "我负责的" },
            ]}
            value={mine}
            onChange={(next) => setMine(next as "all" | "mine")}
          />
          <span className="pm-muted">{rows.length} 个任务</span>
          {rows.filter((item) => !item.projectId).length > 0 ? (
            <span className="pm-caption" data-tone="attention">
              {rows.filter((item) => !item.projectId).length} 个工单还没归入项目
            </span>
          ) : null}
        </div>

        <div className="pm-board">
          {columns.map(({ column, rows: columnRows }) => (
            <div
              key={column}
              className="pm-board-col"
              data-drop={dropTarget === column ? "true" : undefined}
              onDragOver={(event) => {
                if (column === "blocked") return;
                event.preventDefault();
                setDropTarget(column);
              }}
              onDragLeave={() => setDropTarget((current) => (current === column ? null : current))}
              onDrop={(event) => {
                event.preventDefault();
                const ticketId = event.dataTransfer.getData("text/ticket") || dragging;
                if (ticketId) void drop(column, ticketId);
              }}
            >
              <header className="pm-board-head">
                <ColumnMark column={column} />
                <span className="pm-board-count">{columnRows.length}</span>
              </header>
              <p className="pm-board-hint">{COLUMN_HINT[column]}</p>
              <div className="pm-board-cards">
                {columnRows.length === 0 ? (
                  <p className="pm-board-empty">{column === "blocked" ? "没有阻塞" : "空"}</p>
                ) : (
                  columnRows.map((view) => {
                    const project = snap.projects.find((item) => item.id === view.projectId);
                    const due = dueLabel(view.ticket.due);
                    return (
                      <article
                        key={view.ticket.ticketId}
                        className="pm-card"
                        draggable={column !== "blocked"}
                        onDragStart={(event) => {
                          setDragging(view.ticket.ticketId);
                          event.dataTransfer.setData("text/ticket", view.ticket.ticketId);
                          event.dataTransfer.effectAllowed = "move";
                        }}
                        onDragEnd={() => setDragging(null)}
                        tabIndex={0}
                        onKeyDown={(event) => {
                          if (event.key === "Enter" || event.key === " ") {
                            event.preventDefault();
                            setOpenTicket(view.ticket.ticketId);
                          }
                        }}
                        onClick={() => setOpenTicket(view.ticket.ticketId)}
                      >
                        <div className="pm-card-top">
                          <span className="pm-card-title">{view.ticket.title}</span>
                          <span className="pm-card-id">{view.ticket.ticketId.slice(-12)}</span>
                        </div>
                        <div className="pm-card-meta">
                          {project ? (
                            <button
                              type="button"
                              className="pm-card-project"
                              onClick={(event) => {
                                event.stopPropagation();
                                go(`/project/${project.id}`);
                              }}
                            >
                              {project.name}
                            </button>
                          ) : (
                            <span className="pm-muted">未归项目</span>
                          )}
                          <span className="pm-card-owner">{principalLabel(view.ticket.owner, names)}</span>
                        </div>
                        <div className="pm-card-foot">
                          <span className="pm-prio" data-prio={view.ticket.priority}>
                            {view.ticket.priority}
                          </span>
                          {view.ticket.due ? <span data-tone={due.tone}>{due.text}</span> : <span className="pm-muted">无截止</span>}
                          {view.unmet.length > 0 ? <span className="pm-muted">等 {view.unmet.length} 个前置</span> : null}
                        </div>
                        {view.ticket.blocked ? <p className="pm-card-blocked">{view.ticket.blocked}</p> : null}
                      </article>
                    );
                  })
                )}
              </div>
            </div>
          ))}
        </div>
      </Section>

      {snap.derived.ticketViews.length === 0 ? (
        <Empty title="组织里还没有工单" description="工单是公司里的任务真源。先新建一个任务，再把它放进项目。" />
      ) : null}

      <Modal
        open={creating}
        title="新建任务"
        onClose={() => setCreating(false)}
        widthClass="sm:max-w-xl"
        footer={
          <>
            <Button variant="secondary" onClick={() => setCreating(false)}>
              取消
            </Button>
            <Button
              variant="primary"
              disabled={!newTask.title.trim()}
              onClick={async () => {
                const ok = await perform(async () => {
                  const created = await org!.createTicket({
                    title: newTask.title,
                    goal: newTask.goal,
                    acceptanceCriteria: newTask.acceptance,
                    owner: actor,
                    priority: newTask.priority,
                    due: newTask.due || undefined,
                    parent: newTask.parent || undefined,
                  });
                  if (newTask.projectId) {
                    await hub.savePlan(created.ticketId, { projectId: newTask.projectId, dependencies: [] });
                  }
                }, "任务已创建");
                if (ok) {
                  setCreating(false);
                  setNewTask({ title: "", goal: "", acceptance: "", priority: "P1", due: "", projectId: "", parent: "" });
                }
              }}
            >
              创建任务
            </Button>
          </>
        }
      >
        <div className="pm-form">
          <Input label="任务名称" value={newTask.title} onChange={(event) => setNewTask({ ...newTask, title: event.target.value })} required />
          <div className="pm-form-row">
            <Select label="所属项目" value={newTask.projectId} onChange={(event) => setNewTask({ ...newTask, projectId: event.target.value })}>
              <option value="">先不归项目</option>
              {snap.projects.map((project) => (
                <option key={project.id} value={project.id}>
                  {project.name}
                </option>
              ))}
            </Select>
            <Select label="优先级" value={newTask.priority} onChange={(event) => setNewTask({ ...newTask, priority: event.target.value })}>
              {PRIORITIES.map((item) => (
                <option key={item} value={item}>
                  {item}
                </option>
              ))}
            </Select>
          </div>
          <div className="pm-form-row">
            <Input label="截止日期" type="date" value={newTask.due} onChange={(event) => setNewTask({ ...newTask, due: event.target.value })} />
            <Select label="父任务" value={newTask.parent} onChange={(event) => setNewTask({ ...newTask, parent: event.target.value })}>
              <option value="">没有父任务</option>
              {snap.derived.ticketViews
                .filter((view) => !newTask.projectId || view.projectId === newTask.projectId)
                .map((view) => (
                  <option key={view.ticket.ticketId} value={view.ticket.ticketId}>
                    {view.ticket.title}
                  </option>
                ))}
            </Select>
          </div>
          <Textarea label="目标" rows={2} value={newTask.goal} onChange={(event) => setNewTask({ ...newTask, goal: event.target.value })} />
          <Textarea
            label="验收标准"
            rows={2}
            value={newTask.acceptance}
            onChange={(event) => setNewTask({ ...newTask, acceptance: event.target.value })}
            hint="没有验收标准的任务，验收时无法判断做完了没有。"
          />
        </div>
      </Modal>

      <TaskDrawer key={openTicket ?? "none"} ticketId={openTicket} onClose={() => setOpenTicket(null)} />

      {rows.length > 0 ? (
        <p className="pm-footnote">
          看板按「{projectId ? snap.projects.find((item) => item.id === projectId)?.name : "全部项目"}」显示 {rows.length} 个任务；
          <Rail segments={[]} width={0} height={0} empty="" />
          状态改动直接写回原生工单，看板、甘特图与里程碑共用这一份任务。
        </p>
      ) : null}
    </>
  );
}
