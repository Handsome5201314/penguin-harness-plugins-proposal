/**
 * 项目成本中心 — three kinds of money, never added into one number by accident.
 *
 * Budget is what the board approved. Estimate is what the plan expects. Actual is what the
 * company spent: money a person recorded, plus the model cost the organization's own finance
 * API reports for a project's tickets, plus what is still to be settled. Agent token usage is
 * shown as usage, never as a settled cost, and every line says where it came from.
 */
import { useState } from "react";
import { Badge, Button, DateField, Input, Select, toastError, toastSuccess } from "@prismshadow/penguin-ui";
import { useApp } from "../app.js";
import { Confirm, Empty, Section, errorText } from "../components.js";
import { COST_CATEGORY_LABELS, COST_KIND_LABELS, COST_SOURCE_LABELS } from "../types.js";
import { fullDate, money, percent, principalLabel, relative, today } from "../format.js";
import type { CostCategory, CostEntry, CostKind } from "../types.js";

export function Costs() {
  const { snap, names, hub, perform, org } = useApp();
  const [period, setPeriod] = useState(today().slice(0, 7));
  const [syncing, setSyncing] = useState(false);
  const [deleting, setDeleting] = useState<CostEntry | null>(null);
  const [draft, setDraft] = useState({
    projectId: "",
    ticketId: "",
    category: "labor" as CostCategory,
    kind: "actual" as CostKind,
    amountUsd: "",
    occurredAt: today(),
    note: "",
  });

  const finance = snap.settings.finance;
  const totals = snap.derived.projectViews.reduce(
    (acc, view) => ({
      budget: acc.budget + view.cost.budgetUsd,
      requested: acc.requested + view.cost.requestedBudgetUsd,
      actual: acc.actual + view.cost.actualUsd,
      manual: acc.manual + view.cost.actualManualUsd,
      model: acc.model + view.cost.modelCostUsd,
      committed: acc.committed + view.cost.committedUsd,
      estimate: acc.estimate + view.cost.estimateUsd,
      forecast: acc.forecast + view.cost.forecastUsd,
    }),
    { budget: 0, requested: 0, actual: 0, manual: 0, model: 0, committed: 0, estimate: 0, forecast: 0 },
  );

  const byCategory = (["model", "labor", "outsourcing", "cloud", "subscription", "other"] as CostCategory[]).map((category) => {
    const manual = snap.costs.filter((item) => item.category === category && item.kind === "actual").reduce((sum, item) => sum + item.amountUsd, 0);
    const model = category === "model" ? totals.model : 0;
    return { category, amount: manual + model };
  });
  const categoryMax = Math.max(1, ...byCategory.map((row) => row.amount));

  const sync = async () => {
    if (!org) return;
    setSyncing(true);
    try {
      const report = await org.finance(period);
      await hub.syncFinance({
        period: report.period,
        currency: report.currency,
        total: report.total,
        tickets: report.tickets.map((item) => ({ ticketId: item.ticketId, cost: item.cost, rolledUp: item.rolledUp })),
        employees: report.employees.map((item) => ({
          agentId: item.agentId,
          name: item.name,
          title: item.title,
          budget: item.budget ?? null,
          own: item.own,
          cumulative: item.cumulative,
        })),
      });
      toastSuccess(`已同步 ${report.period} 的原生财务数据`);
      await perform(async () => undefined);
    } catch (err) {
      toastError(errorText(err));
    } finally {
      setSyncing(false);
    }
  };

  return (
    <>
      <Section
        title="成本总览"
        description={
          finance
            ? `模型成本来自原生财务接口（${finance.period} 账单，${relative(finance.fetchedAt)}同步）；人工与待结算由人录入。`
            : "还没有同步原生财务接口：下面的模型成本显示为 0，不代表没有花钱。"
        }
        level={2}
        actions={
          <div className="pm-inline-actions">
            <Input size="sm" value={period} onChange={(event) => setPeriod(event.target.value)} placeholder="2026-12" aria-label="账单期间" />
            <Button variant="secondary" size="sm" loading={syncing} onClick={() => void sync()} disabled={!org}>
              同步原生财务
            </Button>
          </div>
        }
      >
        <div className="pm-money-row">
          <div className="pm-money">
            <span className="pm-stat-label">已批准预算</span>
            <span className="pm-stat-value">{money(totals.budget)}</span>
            <span className="pm-stat-hint">{totals.requested > 0 ? `另有 ${money(totals.requested)} 待批` : "没有待批预算"}</span>
          </div>
          <div className="pm-money">
            <span className="pm-stat-label">实际发生</span>
            <span className="pm-stat-value is-strong">{money(totals.actual)}</span>
            <span className="pm-stat-hint">
              人工 {money(totals.manual)} · 模型 {money(totals.model)}
              {totals.committed > 0 ? ` · 待结算 ${money(totals.committed)}` : ""}
            </span>
          </div>
          <div className="pm-money">
            <span className="pm-stat-label">使用率</span>
            <span className="pm-stat-value" data-tone={totals.budget > 0 && totals.actual / totals.budget > 1 ? "danger" : undefined}>
              {totals.budget > 0 ? percent(totals.actual / totals.budget) : "未设预算"}
            </span>
            <span className="pm-stat-hint">{totals.budget > 0 ? `还剩 ${money(Math.max(0, totals.budget - totals.actual))}` : "先批准预算"}</span>
          </div>
          <div className="pm-money">
            <span className="pm-stat-label">预计完工成本</span>
            <span className="pm-stat-value">{money(totals.forecast)}</span>
            <span className="pm-stat-hint">实际 + 未发生的估算 {money(totals.estimate)}</span>
          </div>
        </div>
        <p className="pm-caption">
          口径：Agent 的 token 预算是额度，不是已发生的财务支出；只有原生财务接口回报的会话成本与人工录入的金额才计入「实际发生」。
        </p>
      </Section>

      <Section title="按项目" description="每个项目的预算、实际与预计；点项目名进入它的成本页。" level={2}>
        {snap.derived.projectViews.length === 0 ? (
          <Empty title="还没有项目" />
        ) : (
          <table className="pm-table">
            <thead>
              <tr>
                <th scope="col">项目</th>
                <th scope="col" className="is-num">预算</th>
                <th scope="col" className="is-num">人工</th>
                <th scope="col" className="is-num">模型</th>
                <th scope="col" className="is-num">待结算</th>
                <th scope="col" className="is-num">实际</th>
                <th scope="col" className="is-num">预计完工</th>
                <th scope="col">使用率</th>
              </tr>
            </thead>
            <tbody>
              {snap.derived.projectViews.map((view) => {
                const project = snap.projects.find((item) => item.id === view.projectId);
                if (!project) return null;
                return (
                  <tr key={view.projectId}>
                    <td>
                      <span className="pm-cell-title">{project.name}</span>
                      <span className="pm-cell-sub">{project.code}</span>
                    </td>
                    <td className="is-num">{view.cost.budgetUsd > 0 ? money(view.cost.budgetUsd) : <span className="pm-muted">未设</span>}</td>
                    <td className="is-num">{money(view.cost.actualManualUsd)}</td>
                    <td className="is-num">{money(view.cost.modelCostUsd)}</td>
                    <td className="is-num">{money(view.cost.committedUsd)}</td>
                    <td className="is-num is-strong">{money(view.cost.actualUsd)}</td>
                    <td className="is-num">{money(view.cost.forecastUsd)}</td>
                    <td>
                      <span className="pm-budget-bar" aria-hidden="true">
                        <span
                          className="pm-budget-fill"
                          data-tone={view.cost.utilization > 1 ? "danger" : view.cost.utilization > 0.8 ? "attention" : "neutral"}
                          style={{ width: `${Math.min(100, view.cost.utilization * 100)}%` }}
                        />
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </Section>

      <div className="pm-grid-two">
        <Section title="按成本类型" description="模型成本出自财务接口，其余为人工录入。" level={2}>
          <ul className="pm-budget-list">
            {byCategory.map((row) => (
              <li key={row.category}>
                <span className="pm-budget-row is-static">
                  <span className="pm-budget-name">{COST_CATEGORY_LABELS[row.category]}</span>
                  <span className="pm-budget-bar" aria-hidden="true">
                    <span className="pm-budget-fill" style={{ width: `${(row.amount / categoryMax) * 100}%` }} />
                  </span>
                  <span className="pm-budget-value">{money(row.amount)}</span>
                </span>
              </li>
            ))}
          </ul>
        </Section>

        <Section
          title="员工成本与额度"
          description={finance ? `原生财务 ${finance.period}：员工自身的会话成本与月度预算` : "同步原生财务后显示"}
          level={2}
        >
          {!finance ? (
            <p className="pm-caption">还没有同步：这里不显示估算的员工成本。</p>
          ) : finance.employees.length === 0 ? (
            <Empty title="财务接口没有返回员工数据" />
          ) : (
            <table className="pm-table is-compact">
              <thead>
                <tr>
                  <th scope="col">员工</th>
                  <th scope="col" className="is-num">本期</th>
                  <th scope="col" className="is-num">累计</th>
                  <th scope="col" className="is-num">月度额度</th>
                  <th scope="col">使用</th>
                </tr>
              </thead>
              <tbody>
                {finance.employees.map((employee) => {
                  const ratio = employee.budget && employee.budget > 0 ? employee.cumulative / employee.budget : 0;
                  return (
                    <tr key={employee.agentId}>
                      <td>
                        <span className="pm-cell-title">{employee.name}</span>
                        <span className="pm-cell-sub">{employee.title}</span>
                      </td>
                      <td className="is-num">{money(employee.own)}</td>
                      <td className="is-num">{money(employee.cumulative)}</td>
                      <td className="is-num">{employee.budget !== null ? money(employee.budget) : "—"}</td>
                      <td>
                        <span className="pm-budget-bar" aria-hidden="true">
                          <span className="pm-budget-fill" data-tone={ratio > 1 ? "danger" : ratio > 0.8 ? "attention" : "neutral"} style={{ width: `${Math.min(100, ratio * 100)}%` }} />
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </Section>
      </div>

      <Section
        title="成本流水"
        description="人工录入的每一笔；来源、类型、金额与发生时间都可追溯。"
        level={2}
        actions={<span className="pm-caption">{snap.costs.length} 条</span>}
      >
        <div className="pm-filters">
          <Select size="sm" value={draft.projectId} onChange={(event) => setDraft({ ...draft, projectId: event.target.value })} aria-label="记到哪个项目">
            <option value="">记到哪个项目</option>
            {snap.projects.map((project) => (
              <option key={project.id} value={project.id}>
                {project.name}
              </option>
            ))}
          </Select>
          <Select size="sm" value={draft.category} onChange={(event) => setDraft({ ...draft, category: event.target.value as CostCategory })} aria-label="成本类型">
            {(Object.keys(COST_CATEGORY_LABELS) as CostCategory[]).map((item) => (
              <option key={item} value={item}>
                {COST_CATEGORY_LABELS[item]}
              </option>
            ))}
          </Select>
          <Select size="sm" value={draft.kind} onChange={(event) => setDraft({ ...draft, kind: event.target.value as CostKind })} aria-label="金额性质">
            {(Object.keys(COST_KIND_LABELS) as CostKind[]).map((item) => (
              <option key={item} value={item}>
                {COST_KIND_LABELS[item]}
              </option>
            ))}
          </Select>
          <Input size="sm" placeholder="金额 USD" value={draft.amountUsd} onChange={(event) => setDraft({ ...draft, amountUsd: event.target.value.replace(/[^0-9.]/g, "") })} aria-label="金额" />
          <DateField label="" value={draft.occurredAt} onChange={(value) => setDraft({ ...draft, occurredAt: value })} placeholder="发生日期" />
          <Input size="sm" placeholder="说明" value={draft.note} onChange={(event) => setDraft({ ...draft, note: event.target.value })} aria-label="说明" />
          <Button
            variant="primary"
            size="sm"
            disabled={!draft.projectId || !draft.amountUsd}
            onClick={async () => {
              const ok = await perform(
                () =>
                  hub.addCost({
                    projectId: draft.projectId,
                    ticketId: draft.ticketId,
                    category: draft.category,
                    kind: draft.kind,
                    amountUsd: Number(draft.amountUsd || 0),
                    occurredAt: draft.occurredAt,
                    note: draft.note,
                  }),
                "成本已记录",
              );
              if (ok) setDraft({ ...draft, amountUsd: "", note: "" });
            }}
          >
            记一笔
          </Button>
        </div>

        {snap.costs.length === 0 ? (
          <Empty title="还没有人工成本记录" description="外包、云服务器、订阅费用都可以在这里记；模型成本从财务接口来。" />
        ) : (
          <table className="pm-table is-compact">
            <thead>
              <tr>
                <th scope="col">日期</th>
                <th scope="col">项目</th>
                <th scope="col">类型</th>
                <th scope="col">性质</th>
                <th scope="col" className="is-num">金额</th>
                <th scope="col">来源</th>
                <th scope="col">说明</th>
                <th scope="col">录入</th>
                <th scope="col" />
              </tr>
            </thead>
            <tbody>
              {snap.costs
                .slice()
                .sort((a, b) => (a.occurredAt < b.occurredAt ? 1 : -1))
                .map((entry) => (
                  <tr key={entry.id}>
                    <td>{fullDate(entry.occurredAt)}</td>
                    <td>{snap.projects.find((item) => item.id === entry.projectId)?.name ?? "—"}</td>
                    <td>{COST_CATEGORY_LABELS[entry.category]}</td>
                    <td>
                      <Badge tone={entry.kind === "actual" ? "done" : entry.kind === "committed" ? "attention" : "neutral"} variant="soft" size="sm">
                        {COST_KIND_LABELS[entry.kind]}
                      </Badge>
                    </td>
                    <td className="is-num">{money(entry.amountUsd, entry.currency)}</td>
                    <td className="pm-muted">{COST_SOURCE_LABELS[entry.source]}</td>
                    <td className="pm-muted">{entry.note || "—"}</td>
                    <td>{principalLabel(entry.createdBy, names)}</td>
                    <td className="is-actions">
                      <Button variant="ghost" size="sm" onClick={() => setDeleting(entry)}>
                        删除
                      </Button>
                    </td>
                  </tr>
                ))}
            </tbody>
          </table>
        )}
      </Section>

      <Confirm
        open={deleting !== null}
        title="删除成本记录"
        body={
          deleting
            ? `确定删除 ${fullDate(deleting.occurredAt)} 的 ${money(deleting.amountUsd, deleting.currency)}${deleting.note ? `（${deleting.note}）` : ""}？此操作不能撤销。`
            : ""
        }
        confirmLabel="删除"
        onCancel={() => setDeleting(null)}
        onConfirm={() => {
          const entry = deleting;
          setDeleting(null);
          if (entry) void perform(() => hub.deleteCost(entry.id), "已删除");
        }}
      />
    </>
  );
}
