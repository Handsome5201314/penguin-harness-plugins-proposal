/**
 * 项目中心 — the register of projects: table for scanning, cards for choosing.
 *
 * A project here is a business commitment with an owner, a plan, a budget and its own tickets.
 * Status, health and budget are the project's; task counts are read from the tickets planned
 * into it, so nothing on this page can disagree with the board.
 */
import { useEffect, useMemo, useState } from "react";
import { Button, DateField, Input, Modal, Segmented, Select, Textarea } from "@prismshadow/penguin-ui";
import { useApp } from "../app.js";
import { Empty, HealthMark, Rail, Section, errorText } from "../components.js";
import { HEALTH_LABEL, PROJECT_TONE, money, percent, principalLabel, railSegments, shortDate } from "../format.js";
import { HEALTH_LABELS, PRIORITIES, PROJECT_STATUS_LABELS, PROJECT_STATUSES } from "../types.js";
import type { Health, Priority, Project, ProjectStatus } from "../types.js";
import { toastError, toastSuccess } from "@prismshadow/penguin-ui";

interface Draft {
  id: string;
  name: string;
  code: string;
  description: string;
  businessLine: string;
  owner: string;
  priority: Priority;
  status: ProjectStatus;
  health: Health;
  startDate: string;
  plannedEnd: string;
  budgetUsd: string;
  goal: string;
  repoUrl: string;
}

const EMPTY_DRAFT: Draft = {
  id: "",
  name: "",
  code: "",
  description: "",
  businessLine: "",
  owner: "",
  priority: "P1",
  status: "planning",
  health: "unknown",
  startDate: "",
  plannedEnd: "",
  budgetUsd: "",
  goal: "",
  repoUrl: "",
};

function draftOf(project: Project): Draft {
  return {
    id: project.id,
    name: project.name,
    code: project.code,
    description: project.description,
    businessLine: project.businessLine,
    owner: project.owner,
    priority: project.priority,
    status: project.status,
    health: project.health,
    startDate: project.startDate,
    plannedEnd: project.plannedEnd,
    budgetUsd: project.budgetUsd ? String(project.budgetUsd) : "",
    goal: project.goal,
    repoUrl: project.repoUrl,
  };
}

export function Projects() {
  const { snap, names, go, hub, perform, actor, ops, places } = useApp();
  const [mode, setMode] = useState<"table" | "cards">("table");
  const [query, setQuery] = useState("");
  const [line, setLine] = useState("");
  const [owner, setOwner] = useState("");
  const [status, setStatus] = useState("");
  const [priority, setPriority] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [draft, setDraft] = useState<Draft | null>(null);
  const [importing, setImporting] = useState(false);

  // 新建项目 arrives as `/projects?new=1`; clear it so Back does not reopen the dialog.
  useEffect(() => {
    if (places.at.includes("?new=1")) {
      go("/projects");
      setDraft({ ...EMPTY_DRAFT, owner: actor });
    }
    // `places` is new on every navigation, so this also runs when the page is already open.
  }, [actor, places, go]);

  const lines = useMemo(() => Array.from(new Set(snap.projects.map((item) => item.businessLine).filter(Boolean))), [snap.projects]);
  const owners = useMemo(() => {
    const set = new Set<string>();
    for (const item of snap.projects) if (item.owner) set.add(item.owner);
    for (const employee of snap.chart) set.add(`agent:${employee.agentId}`);
    return Array.from(set);
  }, [snap.projects, snap.chart]);

  const filtered = snap.projects.filter((project) => {
    if (query) {
      const haystack = `${project.name} ${project.code} ${project.description} ${project.goal}`.toLowerCase();
      if (!haystack.includes(query.toLowerCase())) return false;
    }
    if (line && project.businessLine !== line) return false;
    if (owner && project.owner !== owner) return false;
    if (status && project.status !== status) return false;
    if (priority && project.priority !== priority) return false;
    if (from && project.plannedEnd && project.plannedEnd < from) return false;
    if (to && project.startDate && project.startDate > to) return false;
    return true;
  });

  const save = async () => {
    if (!draft) return;
    const payload: Record<string, unknown> = {
      name: draft.name,
      code: draft.code,
      description: draft.description,
      businessLine: draft.businessLine,
      owner: draft.owner,
      priority: draft.priority,
      status: draft.status,
      health: draft.health,
      startDate: draft.startDate,
      plannedEnd: draft.plannedEnd,
      budgetUsd: Number(draft.budgetUsd || 0),
      goal: draft.goal,
      repoUrl: draft.repoUrl,
    };
    const done = draft.id
      ? await perform(() => hub.patchProject(draft.id as string, payload), "项目已保存")
      : await perform(() => hub.createProject(payload), "项目已建立");
    if (done) setDraft(null);
  };

  const importable = (ops.inventory?.projects ?? []).filter(
    (item) => !snap.links.some((link) => link.kind === "ops_project" && link.ref === item.id),
  );

  return (
    <>
      <Section
        title={`${filtered.length} 个项目`}
        description="按业务线、负责人、状态、优先级和时间筛选；点一行进入项目工作区。"
        level={2}
        actions={
          <div className="pm-inline-actions">
            <Segmented
              options={[
                { value: "table", label: "表格" },
                { value: "cards", label: "卡片" },
              ]}
              value={mode}
              onChange={(next) => setMode(next as "table" | "cards")}
            />
            <Button variant="primary" size="sm" onClick={() => setDraft({ ...EMPTY_DRAFT, owner: actor })}>
              新建项目
            </Button>
          </div>
        }
      >
        <div className="pm-filters">
          <Input size="sm" placeholder="搜索项目名称、编号、目标" value={query} onChange={(event) => setQuery(event.target.value)} aria-label="搜索项目" />
          <Select size="sm" value={line} onChange={(event) => setLine(event.target.value)} aria-label="业务线">
            <option value="">全部业务线</option>
            {lines.map((item) => (
              <option key={item} value={item}>
                {item}
              </option>
            ))}
          </Select>
          <Select size="sm" value={owner} onChange={(event) => setOwner(event.target.value)} aria-label="负责人">
            <option value="">全部负责人</option>
            {owners.map((item) => (
              <option key={item} value={item}>
                {principalLabel(item, names)}
              </option>
            ))}
          </Select>
          <Select size="sm" value={status} onChange={(event) => setStatus(event.target.value)} aria-label="状态">
            <option value="">全部状态</option>
            {PROJECT_STATUSES.map((item) => (
              <option key={item} value={item}>
                {PROJECT_STATUS_LABELS[item]}
              </option>
            ))}
          </Select>
          <Select size="sm" value={priority} onChange={(event) => setPriority(event.target.value)} aria-label="优先级">
            <option value="">全部优先级</option>
            {PRIORITIES.map((item) => (
              <option key={item} value={item}>
                {item}
              </option>
            ))}
          </Select>
          <div className="pm-date-range">
            <DateField label="" value={from} onChange={setFrom} placeholder="开始自" />
            <span className="pm-muted">→</span>
            <DateField label="" value={to} onChange={setTo} placeholder="结束至" />
          </div>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              setQuery("");
              setLine("");
              setOwner("");
              setStatus("");
              setPriority("");
              setFrom("");
              setTo("");
            }}
          >
            清空
          </Button>
        </div>

        {filtered.length === 0 ? (
          <Empty
            title={snap.projects.length === 0 ? "还没有项目" : "没有符合筛选的项目"}
            description={snap.projects.length === 0 ? "新建一个，或把运维中心已有的部署项目导入。" : "换一个筛选条件试试。"}
            action={
              <div className="pm-inline-actions">
                <Button variant="primary" size="sm" onClick={() => setDraft({ ...EMPTY_DRAFT, owner: actor })}>
                  新建项目
                </Button>
                <Button variant="secondary" size="sm" onClick={() => setImporting(true)}>
                  从运维中心导入
                </Button>
              </div>
            }
          />
        ) : mode === "table" ? (
          <table className="pm-table">
            <thead>
              <tr>
                <th scope="col">项目</th>
                <th scope="col">状态</th>
                <th scope="col">健康</th>
                <th scope="col">负责人</th>
                <th scope="col">任务</th>
                <th scope="col" className="is-num">预算</th>
                <th scope="col">计划结束</th>
                <th scope="col" />
              </tr>
            </thead>
            <tbody>
              {filtered.map((project) => {
                const view = snap.derived.projectViews.find((item) => item.projectId === project.id);
                const counts = view?.counts ?? { total: 0, open: 0, done: 0, blocked: 0, review: 0, overdue: 0, unassigned: 0 };
                return (
                  <tr key={project.id} className="is-clickable" onClick={() => go(`/project/${project.id}`)}>
                    <td>
                      <span className="pm-cell-title">{project.name}</span>
                      <span className="pm-cell-sub">
                        {project.code} · {project.businessLine || "未归业务线"} · {project.priority}
                      </span>
                    </td>
                    <td>
                      <span className="pm-status" data-tone={PROJECT_TONE[project.status]}>
                        {PROJECT_STATUS_LABELS[project.status]}
                      </span>
                    </td>
                    <td>
                      <HealthMark health={project.health} />
                    </td>
                    <td>{principalLabel(project.owner, names)}</td>
                    <td>
                      <span className="pm-rail-cell">
                        <Rail segments={railSegments(counts)} width={72} height={4} />
                        <span className="pm-muted">
                          {counts.done}/{counts.total}
                        </span>
                      </span>
                    </td>
                    <td className="is-num">
                      {project.budgetUsd > 0 ? (
                        <>
                          {money(view?.cost.actualUsd ?? 0)}
                          <span className="pm-muted"> / {money(project.budgetUsd)}</span>
                        </>
                      ) : (
                        <span className="pm-muted">未设</span>
                      )}
                    </td>
                    <td>
                      {project.plannedEnd ? (
                        <span data-tone={view && view.overdueDays > 0 ? "danger" : undefined}>
                          {shortDate(project.plannedEnd)}
                          {view && view.overdueDays > 0 ? ` · 逾期 ${view.overdueDays} 天` : ""}
                        </span>
                      ) : (
                        <span className="pm-muted">未排期</span>
                      )}
                    </td>
                    <td className="is-actions">
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={(event) => {
                          event.stopPropagation();
                          setDraft(draftOf(project));
                        }}
                      >
                        编辑
                      </Button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        ) : (
          <ul className="pm-card-grid">
            {filtered.map((project) => {
              const view = snap.derived.projectViews.find((item) => item.projectId === project.id);
              const counts = view?.counts ?? { total: 0, open: 0, done: 0, blocked: 0, review: 0, overdue: 0, unassigned: 0 };
              return (
                <li key={project.id}>
                  <button type="button" className="pm-project-card" onClick={() => go(`/project/${project.id}`)}>
                    <span className="pm-project-card-top">
                      <span className="pm-cell-title">{project.name}</span>
                      <span className="pm-status" data-tone={PROJECT_TONE[project.status]}>
                        {PROJECT_STATUS_LABELS[project.status]}
                      </span>
                    </span>
                    <span className="pm-cell-sub">{project.code} · {project.businessLine || "未归业务线"}</span>
                    <Rail segments={railSegments(counts)} />
                    <span className="pm-project-card-facts">
                      <span>{counts.done}/{counts.total} 任务</span>
                      <span>{principalLabel(project.owner, names)}</span>
                      <span>{project.budgetUsd > 0 ? `${percent(view?.cost.utilization ?? 0)} 预算` : "未设预算"}</span>
                    </span>
                    <span className="pm-project-card-foot">
                      <HealthMark health={project.health} />
                      <span className="pm-muted">{view?.nextMilestone ? `${view.nextMilestone.name} · ${shortDate(view.nextMilestone.dueAt)}` : "无里程碑"}</span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </Section>

      <Modal
        open={draft !== null}
        title={draft?.id ? "编辑项目" : "新建项目"}
        onClose={() => setDraft(null)}
        widthClass="sm:max-w-2xl"
        footer={
          <>
            <Button variant="secondary" onClick={() => setDraft(null)}>
              取消
            </Button>
            <Button
              variant="primary"
              onClick={() => void save()}
              disabled={!draft?.name.trim()}
              title={!draft?.name.trim() ? "项目名称是必填项" : undefined}
            >
              保存
            </Button>
          </>
        }
      >
        {draft ? (
          <div className="pm-form">
            <Input label="项目名称" value={draft.name} onChange={(event) => setDraft({ ...draft, name: event.target.value })} required />
            <div className="pm-form-row">
              <Input label="项目编号" value={draft.code} placeholder="留空自动生成" onChange={(event) => setDraft({ ...draft, code: event.target.value })} />
              <Input label="业务线" value={draft.businessLine} placeholder="如：个人 IP、企业培训、医疗产品" onChange={(event) => setDraft({ ...draft, businessLine: event.target.value })} />
            </div>
            <div className="pm-form-row">
              <Select label="负责人" value={draft.owner} onChange={(event) => setDraft({ ...draft, owner: event.target.value })}>
                <option value="">由我负责</option>
                {owners.map((item) => (
                  <option key={item} value={item}>
                    {principalLabel(item, names)}
                  </option>
                ))}
              </Select>
              <Select label="优先级" value={draft.priority} onChange={(event) => setDraft({ ...draft, priority: event.target.value as Priority })}>
                {PRIORITIES.map((item) => (
                  <option key={item} value={item}>
                    {item}
                  </option>
                ))}
              </Select>
            </div>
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
            </div>
            <div className="pm-form-row">
              <DateField label="开始日期" value={draft.startDate} onChange={(value) => setDraft({ ...draft, startDate: value })} clearable />
              <DateField label="计划结束" value={draft.plannedEnd} onChange={(value) => setDraft({ ...draft, plannedEnd: value })} clearable />
            </div>
            <div className="pm-form-row">
              <Input
                label="批准预算（USD）"
                value={draft.budgetUsd}
                inputMode="decimal"
                hint="预算要通过预算审批才会增加，这里填的是已批准的数额。"
                onChange={(event) => setDraft({ ...draft, budgetUsd: event.target.value.replace(/[^0-9.]/g, "") })}
              />
              <Input label="关联代码仓库" value={draft.repoUrl} placeholder="https://…" onChange={(event) => setDraft({ ...draft, repoUrl: event.target.value })} />
            </div>
            <Textarea label="项目描述" value={draft.description} rows={2} onChange={(event) => setDraft({ ...draft, description: event.target.value })} />
            <Textarea label="项目目标" value={draft.goal} rows={2} onChange={(event) => setDraft({ ...draft, goal: event.target.value })} />
          </div>
        ) : null}
      </Modal>

      <Modal
        open={importing}
        title="从运维中心导入项目"
        onClose={() => setImporting(false)}
        widthClass="sm:max-w-xl"
        footer={
          <>
            <Button variant="secondary" onClick={() => setImporting(false)}>
              取消
            </Button>
            <Button
              variant="primary"
              disabled={importable.length === 0}
              onClick={async () => {
                const asked = importable.length;
                let imported = 0;
                const done = await perform(async () => {
                  const result = (await hub.importOpsProjects(
                    importable.map((item) => ({ ref: item.id, name: item.name, serverRef: item.serverId ?? "" })),
                  )) as { imported?: number };
                  imported = result.imported ?? 0;
                });
                if (!done) return;
                if (imported === 0) {
                  toastError(`没有导入任何项目：${asked} 个都已导入过，或与已有项目同名。同名的请先改名再导入。`);
                  return;
                }
                toastSuccess(
                  imported < asked ? `已导入 ${imported} 个，跳过 ${asked - imported} 个（已导入过或与已有项目同名）` : `已导入 ${imported} 个运维项目`,
                );
                setImporting(false);
              }}
            >
              导入 {importable.length} 个
            </Button>
          </>
        }
      >
        {ops.error ? (
          <p className="pm-caption">运维中心读不到：{ops.error}</p>
        ) : importable.length === 0 ? (
          <p className="pm-caption">运维中心的部署项目都已导入，或运维中心还没有项目。</p>
        ) : (
          <ul className="pm-plain-list">
            {importable.map((item) => (
              <li key={item.id}>
                <span>{item.name}</span>
                <span className="pm-muted">{item.id}</span>
              </li>
            ))}
          </ul>
        )}
      </Modal>
    </>
  );
}

export function projectName(projects: Project[], id: string): string {
  return projects.find((item) => item.id === id)?.name ?? "未知项目";
}

export { errorText, toastError };
