import { useCallback, useEffect, useState } from "react";
import { Button, Input, Select, Textarea } from "@prismshadow/penguin-ui";
import { apiGet, apiSend } from "../api.js";
import { Dialog, Empty, Field, Panel, StatusBadge, Tag } from "../components.js";
import { money } from "../format.js";

interface ProjectRow {
  id: string;
  code: string;
  name: string;
  status: string;
  goal: string;
  ticketCount: number;
  doneCount: number;
}

interface BusinessGoal {
  id: string;
  title: string;
  objective: string;
  successMeasure: string;
  budgetLimit: number;
  currency: "CNY" | "USD";
  status: string;
  projectId: string | null;
  planningCount: number;
  project: ProjectRow | null;
  tickets: Array<{ ticketId: string; status: string; dependencies: string[] }>;
  progress: { done: number; total: number; percent: number; openDependencies: string[]; deliveryClosed: boolean };
  costs: { gatewayReportedUsd: number; projectRecordedActualUsd: number; note: string };
  estimatedOutcomes: Record<string, { revenue: number; saving: number }>;
  outcomes: Record<string, { revenue: number; saving: number }>;
  retrospective: {
    id: string;
    summary: string;
    successes: string[];
    problems: string[];
    nextActions: string[];
    by: string;
    at: string;
  } | null;
}

interface BusinessBody {
  goals: BusinessGoal[];
  plan: { available: boolean; error: string | null; projects: ProjectRow[] };
}

const GOAL_STATUS: Record<string, string> = {
  open: "待拆解",
  planning: "CEO 拆解中",
  active: "执行中",
  blocked: "阻塞",
  done: "已完成",
  cancelled: "已取消",
};

function OutcomeForm({
  goal,
  onSaved,
  notify,
}: {
  goal: BusinessGoal;
  onSaved: () => Promise<void>;
  notify: (message: string, tone?: "ok" | "error") => void;
}) {
  const [kind, setKind] = useState("revenue");
  const [amount, setAmount] = useState("");
  const [currency, setCurrency] = useState<string>(goal.currency);
  const [status, setStatus] = useState("estimated");
  const [evidence, setEvidence] = useState("");
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    try {
      await apiSend(`/business/goals/${goal.id}/outcomes`, {
        kind, amount: Number(amount), currency, status, evidence,
      });
      setAmount("");
      setEvidence("");
      notify("已登记收入/节省，估算与已确认分开统计");
      await onSaved();
    } catch (error) {
      notify(error instanceof Error ? error.message : "登记失败", "error");
    } finally {
      setBusy(false);
    }
  };
  return (
    <details className="agw-business-details">
      <summary>登记收入或节省</summary>
      <div className="agw-form-row">
        <Field label="类型">
          <Select value={kind} onChange={(event) => setKind(event.target.value)}>
            <option value="revenue">收入</option><option value="saving">节省</option>
          </Select>
        </Field>
        <Field label="金额"><Input type="number" min="0" value={amount} onChange={(event) => setAmount(event.target.value)} /></Field>
        <Field label="币种">
          <Select value={currency} onChange={(event) => setCurrency(event.target.value)}>
            <option value="CNY">CNY</option><option value="USD">USD</option>
          </Select>
        </Field>
        <Field label="口径">
          <Select value={status} onChange={(event) => setStatus(event.target.value)}>
            <option value="estimated">测算</option><option value="confirmed">已确认</option>
          </Select>
        </Field>
      </div>
      <Field label="核验依据" hint="合同、回款、账单编号或测算依据；不要填写凭据或隐私">
        <Input value={evidence} onChange={(event) => setEvidence(event.target.value)} />
      </Field>
      <Button variant="primary" type="button" size="sm" disabled={busy || !amount || !evidence.trim()} onClick={() => void save()}>保存成果证据</Button>
    </details>
  );
}

function RetrospectiveForm({
  goal,
  onSaved,
  notify,
}: {
  goal: BusinessGoal;
  onSaved: () => Promise<void>;
  notify: (message: string, tone?: "ok" | "error") => void;
}) {
  const [summary, setSummary] = useState("");
  const [successes, setSuccesses] = useState("");
  const [problems, setProblems] = useState("");
  const [nextActions, setNextActions] = useState("");
  const [busy, setBusy] = useState(false);
  const lines = (value: string) => value.split(/\n/).map((item) => item.trim()).filter(Boolean);
  const save = async () => {
    setBusy(true);
    try {
      await apiSend(`/business/goals/${goal.id}/retrospectives`, {
        summary, successes: lines(successes), problems: lines(problems), nextActions: lines(nextActions),
      });
      setSummary(""); setSuccesses(""); setProblems(""); setNextActions("");
      notify("复盘已归档到经营目标");
      await onSaved();
    } catch (error) {
      notify(error instanceof Error ? error.message : "复盘保存失败", "error");
    } finally {
      setBusy(false);
    }
  };
  return (
    <details className="agw-business-details">
      <summary>记录复盘</summary>
      <Field label="复盘总结"><Textarea value={summary} onChange={(event) => setSummary(event.target.value)} /></Field>
      <div className="agw-form-row">
        <Field label="做对了什么"><Textarea value={successes} onChange={(event) => setSuccesses(event.target.value)} /></Field>
        <Field label="暴露的问题"><Textarea value={problems} onChange={(event) => setProblems(event.target.value)} /></Field>
        <Field label="下一步"><Textarea value={nextActions} onChange={(event) => setNextActions(event.target.value)} /></Field>
      </div>
      <Button variant="primary" type="button" size="sm" disabled={busy || !summary.trim()} onClick={() => void save()}>保存复盘</Button>
    </details>
  );
}

export function BusinessView({
  onRefresh,
  notify,
}: {
  onRefresh: () => Promise<void>;
  notify: (message: string, tone?: "ok" | "error") => void;
}) {
  const [body, setBody] = useState<BusinessBody | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [title, setTitle] = useState("");
  const [objective, setObjective] = useState("");
  const [successMeasure, setSuccessMeasure] = useState("");
  const [budgetLimit, setBudgetLimit] = useState("0");
  const [currency, setCurrency] = useState("CNY");
  const [projectId, setProjectId] = useState("");
  const [busy, setBusy] = useState(false), [adding, setAdding] = useState(false);
  const load = useCallback(async () => {
    try {
      setBody(await apiGet<BusinessBody>("/business/overview"));
      setError(null);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    }
  }, []);
  useEffect(() => { void load(); }, [load]);
  const create = async () => {
    setBusy(true);
    try {
      await apiSend("/business/goals", {
        title, objective, successMeasure, budgetLimit: Number(budgetLimit), currency, projectId,
      });
      setTitle(""); setObjective(""); setSuccessMeasure(""); setBudgetLimit("0"); setProjectId("");
      setAdding(false);
      notify("经营目标已登记，可明确交给 CEO 拆解");
      await load();
      await onRefresh();
    } catch (caught) {
      notify(caught instanceof Error ? caught.message : "目标创建失败", "error");
    } finally {
      setBusy(false);
    }
  };
  const update = async (goalId: string, patch: Record<string, unknown>, message: string) => {
    try {
      await apiSend("/business/goals/" + goalId, patch, "PATCH");
      notify(message);
      await load();
      await onRefresh();
    } catch (caught) {
      notify(caught instanceof Error ? caught.message : "更新失败", "error");
    }
  };
  const plan = async (goal: BusinessGoal) => {
    setBusy(true);
    try {
      await apiSend("/business/goals/" + goal.id + "/plan", {});
      notify("已把目标交给原生 CEO 拆解；该操作会启动 CEO 模型会话");
      await load();
      await onRefresh();
    } catch (caught) {
      notify(caught instanceof Error ? caught.message : "交 CEO 拆解失败", "error");
    } finally {
      setBusy(false);
    }
  };
  if (!body) return <div className="agw-view"><Panel title="经营闭环">{error ?? "正在读取经营闭环…"}</Panel></div>;
  return (
    <div className="agw-view">
      <header className="agw-view-head">
        <div>
          <h1 className="agw-view-title">经营闭环</h1>
          <p className="agw-view-sub">董事长给目标，原生 CEO 拆解原生工单和项目依赖，执行中心跟踪交付与成本，最终用成果证据和复盘闭环。</p>
        </div>
        <Button variant="primary" type="button" onClick={() => setAdding(true)}>登记目标</Button>
      </header>
      {!body.plan.available && <div className="agw-banner">{body.plan.error ?? "项目中心尚未创建计划；目标仍可登记，项目和依赖要等 CEO 在项目中心建立。"}</div>}
      <Panel title={`目标闭环 · ${body.goals.length}`} description="交付以原生工单为准，计划依赖来自项目中心只读数据；成本按两个账本分开显示。">
        {body.goals.length === 0 ? <Empty title="还没有经营目标" description="登记目标后，由 CEO 拆成原生工单和项目依赖。" action={<Button type="button" onClick={() => setAdding(true)}>登记第一个目标</Button>} /> : (
          <div className="agw-business-list">
            {body.goals.map((goal) => (
              <article className="agw-business-card" key={goal.id}>
                <div className="agw-policy-head">
                  <div>
                    <h3>{goal.title}</h3>
                    <p className="agw-prose">{goal.objective}</p>
                    <p className="agw-hint">成功口径：{goal.successMeasure}</p>
                  </div>
                  <StatusBadge tone={goal.progress.deliveryClosed ? "success" : "attention"} label={GOAL_STATUS[goal.status] ?? goal.status} />
                </div>
                <div className="agw-tags">
                  <Tag>{goal.id}</Tag>
                  <Tag tone={goal.progress.deliveryClosed ? "success" : "neutral"}>原生交付 {goal.progress.done}/{goal.progress.total}</Tag>
                  <Tag tone={goal.progress.openDependencies.length > 0 ? "attention" : "neutral"}>未满足前置 {goal.progress.openDependencies.length}</Tag>
                  <Tag>预算上限 {goal.budgetLimit} {goal.currency}</Tag>
                  <Tag>CEO 拆解 {goal.planningCount} 次</Tag>
                </div>
                <div className="agw-metrics">
                  <div className="agw-metric"><span className="agw-metric-label">交付进度</span><span className="agw-metric-value">{goal.progress.percent}%</span></div>
                  <div className="agw-metric"><span className="agw-metric-label">网关已报成本</span><span className="agw-metric-value">{money(goal.costs.gatewayReportedUsd)}</span></div>
                  <div className="agw-metric"><span className="agw-metric-label">项目实际成本</span><span className="agw-metric-value">{money(goal.costs.projectRecordedActualUsd)}</span></div>
                  {Object.entries(goal.outcomes).map(([unit, value]) => (
                    <div className="agw-metric" key={unit}><span className="agw-metric-label">已确认 {unit}</span><span className="agw-metric-value">收 {value.revenue} / 省 {value.saving}</span></div>
                  ))}
                  {Object.entries(goal.estimatedOutcomes ?? {}).map(([unit, value]) => (
                    <div className="agw-metric" key={"est-"+unit}><span className="agw-metric-label">测算 {unit}</span><span className="agw-metric-value">收 {value.revenue} / 省 {value.saving}</span></div>
                  ))}
                </div>
                <p className="agw-hint">{goal.costs.note}</p>
                <div className="agw-form-row">
                  <Field label="状态">
                    <Select value={goal.status} onChange={(event) => void update(goal.id, { status: event.target.value }, "目标状态已更新")}>
                      {Object.entries(GOAL_STATUS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                    </Select>
                  </Field>
                  <Field label="项目中心项目">
                    <Select value={goal.projectId ?? ""} onChange={(event) => void update(goal.id, { projectId: event.target.value }, "已关联项目中心")}>
                      <option value="">未关联</option>
                      {body.plan.projects.map((project) => <option key={project.id} value={project.id}>{project.name} · {project.doneCount}/{project.ticketCount}</option>)}
                    </Select>
                  </Field>
                  <div className="agw-field"><span className="agw-field-label">交给 CEO</span><Button type="button" variant="secondary" disabled={busy} onClick={() => void plan(goal)}>唤醒 CEO 拆解</Button></div>
                </div>
                {goal.tickets.length > 0 && <div className="agw-tags">{goal.tickets.map((ticket) => <Tag key={ticket.ticketId} tone={ticket.status === "done" ? "success" : "neutral"}>{ticket.ticketId} · {ticket.status}</Tag>)}</div>}
                {goal.retrospective && <div className="agw-retro"><strong>最近复盘 · {goal.retrospective.by}</strong><p>{goal.retrospective.summary}</p></div>}
                <OutcomeForm goal={goal} onSaved={load} notify={notify} />
                <RetrospectiveForm goal={goal} onSaved={load} notify={notify} />
              </article>
            ))}
          </div>
        )}
      </Panel>
      <Dialog open={adding} title="登记经营目标" description="这里只登记目标，不创建员工或工单。明确点击“唤醒 CEO 拆解”才会启动原生 CEO 会话。" onClose={() => setAdding(false)}
        footer={<div className="agw-modal-foot"><Button type="button" variant="secondary" onClick={() => setAdding(false)}>取消</Button>
          <Button type="button" variant="primary" disabled={busy || !title.trim() || !objective.trim() || !successMeasure.trim()} onClick={() => void create()}>登记</Button></div>}>
        <div className="agw-form">
        <div className="agw-form-row">
          <Field label="目标名称"><Input value={title} onChange={(event) => setTitle(event.target.value)} /></Field>
          <Field label="费用上限"><Input type="number" min="0" value={budgetLimit} onChange={(event) => setBudgetLimit(event.target.value)} /></Field>
          <Field label="币种">
            <Select value={currency} onChange={(event) => setCurrency(event.target.value)}><option value="CNY">CNY</option><option value="USD">USD</option></Select>
          </Field>
          <Field label="已有项目（可选）">
            <Select value={projectId} onChange={(event) => setProjectId(event.target.value)}>
              <option value="">由 CEO 在项目中心创建</option>
              {body.plan.projects.map((project) => <option key={project.id} value={project.id}>{project.name} · {project.code}</option>)}
            </Select>
          </Field>
        </div>
        <Field label="经营目标"><Textarea value={objective} onChange={(event) => setObjective(event.target.value)} /></Field>
        <Field label="成功口径"><Textarea value={successMeasure} onChange={(event) => setSuccessMeasure(event.target.value)} /></Field>
        </div>
      </Dialog>
    </div>
  );
}
