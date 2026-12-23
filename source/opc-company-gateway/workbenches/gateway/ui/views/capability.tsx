import { Button, Badge } from "@prismshadow/penguin-ui";
import { Empty, Panel, StatusBadge, useNow } from "../components.js";
import {
  ASSIGNMENT_STATUS,
  KIND_LABELS,
  clockOf,
  minutesText,
  money,
  percentText,
  relTime,
  statusOf,
} from "../format.js";
import type { AssignmentRow, ExecutorView } from "../types.js";

export function CapabilityView({
  executors,
  assignments,
  onOpenExecutors,
}: {
  executors: ExecutorView[];
  assignments: AssignmentRow[];
  onOpenExecutors: () => void;
}) {
  useNow(30_000);
  const ranked = executors
    .slice()
    .sort((a, b) => (b.stats.quality ?? -1) - (a.stats.quality ?? -1) || b.stats.accepted - a.stats.accepted);
  const wins = assignments
    .filter((item) => item.status === "accepted" && item.result)
    .slice()
    .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1))
    .slice(0, 6);
  const losses = assignments
    .filter((item) => item.status === "failed" || item.feedback.some((f) => f.decision === "rework"))
    .slice()
    .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1))
    .slice(0, 6);

  const advice = ranked.filter((item) => item.stats.decided > 0).slice(0, 3);

  return (
    <div className="agw-view">
      <header className="agw-view-head">
        <div>
          <h1 className="agw-view-title">组织能力与自进化</h1>
          <p className="agw-view-sub">
            用真实的执行记录给执行器画像：成功率、质量分、返工、耗时与成本，作为 CEO 分配任务的依据。
          </p>
        </div>
        <Button size="sm" variant="secondary" type="button" onClick={onOpenExecutors}>
          查看执行器
        </Button>
      </header>

      <Panel
        title="能力档案"
        description="质量分 = 成功率 × 100 − 返工次数 × 8，范围为 0–100；只有已判定的任务才计入。"
      >
        {executors.length === 0 ? (
          <Empty title="还没有数据" description="执行器完成并验收任务后，这里会出现能力画像。" />
        ) : (
          <div className="agw-table-wrap">
            <table className="agw-table">
              <thead>
                <tr>
                  <th scope="col">执行器</th>
                  <th scope="col">任务</th>
                  <th scope="col">成功率</th>
                  <th scope="col" className="agw-num">
                    质量分
                  </th>
                  <th scope="col" className="agw-num">
                    返工
                  </th>
                  <th scope="col" className="agw-num">
                    平均耗时
                  </th>
                  <th scope="col" className="agw-num">
                    上报成本
                  </th>
                  <th scope="col">最近活动</th>
                </tr>
              </thead>
              <tbody>
                {ranked.map((executor) => (
                  <tr key={executor.id}>
                    <td>
                      <div>{executor.name}</div>
                      <div className="agw-subtle">{KIND_LABELS[executor.kind] ?? executor.kind}</div>
                    </td>
                    <td className="agw-tabular">
                      {executor.stats.assigned} 个
                      <span className="agw-subtle"> · 验收 {executor.stats.accepted}</span>
                    </td>
                    <td>
                      <div className="agw-rate">
                        <span className="agw-rate-bar">
                          <span
                            className="agw-rate-fill"
                            style={{ width: `${Math.round((executor.stats.successRate ?? 0) * 100)}%` }}
                          />
                        </span>
                        <span className="agw-tabular">{percentText(executor.stats.successRate)}</span>
                      </div>
                    </td>
                    <td className="agw-num agw-tabular">{executor.stats.quality ?? "—"}</td>
                    <td className="agw-num agw-tabular">{executor.stats.reworkCount}</td>
                    <td className="agw-num agw-tabular">{minutesText(executor.stats.avgMinutes)}</td>
                    <td className="agw-num agw-tabular">{money(executor.stats.totalCostUsd)}</td>
                    <td className="agw-subtle">{relTime(executor.stats.lastActivityAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>

      <div className="agw-grid agw-grid-2">
        <Panel title="成功经验" description="来自已验收成果的摘要，可以整理成可共享的方法。">
          {wins.length === 0 ? (
            <Empty title="还没有验收记录" description="验收通过的任务会留下成果摘要。" />
          ) : (
            <ul className="agw-experience">
              {wins.map((item) => (
                <li key={item.id}>
                  <div className="agw-experience-head">
                    <span className="agw-mono agw-ticket-id">{item.ticketId}</span>
                    <StatusBadge {...statusOf(ASSIGNMENT_STATUS, item.status)} />
                    <span className="agw-subtle">{relTime(item.updatedAt)}</span>
                  </div>
                  <p className="agw-prose">{item.result?.summary}</p>
                  <p className="agw-hint">{item.executorName}</p>
                </li>
              ))}
            </ul>
          )}
        </Panel>

        <Panel title="失败与返工原因" description="同类问题反复出现时，应该回到任务说明、验收标准或执行器能力上。">
          {losses.length === 0 ? (
            <Empty title="没有失败或返工" description="执行顺利时这里会是空的。" />
          ) : (
            <ul className="agw-experience">
              {losses.map((item) => {
                const rework = item.feedback.filter((entry) => entry.decision === "rework").slice(-1)[0];
                return (
                  <li key={item.id}>
                    <div className="agw-experience-head">
                      <span className="agw-mono agw-ticket-id">{item.ticketId}</span>
                      <StatusBadge {...statusOf(ASSIGNMENT_STATUS, item.status)} />
                      <span className="agw-subtle">{relTime(item.updatedAt)}</span>
                    </div>
                    <p className="agw-prose">{item.failure?.reason ?? rework?.note ?? "—"}</p>
                    <p className="agw-hint">
                      {item.executorName} · {clockOf(item.updatedAt)}
                    </p>
                  </li>
                );
              })}
            </ul>
          )}
        </Panel>
      </div>

      <Panel title="给 CEO 的分配建议" description="按质量分排序；只列已经有判定记录的执行器。">
        {advice.length === 0 ? (
          <Empty
            title="还没有足够的数据"
            description="至少验收或判定一次任务之后，才会给出分配建议。"
          />
        ) : (
          <ol className="agw-advice">
            {advice.map((executor, index) => (
              <li key={executor.id}>
                <Badge tone={index === 0 ? "success" : "neutral"} variant="soft" size="sm">
                  {index === 0 ? "首选" : `第 ${index + 1} 位`}
                </Badge>
                <span className="agw-advice-name">{executor.name}</span>
                <span className="agw-muted">
                  成功率 {percentText(executor.stats.successRate)} · 质量分 {executor.stats.quality ?? "—"} · 返工{" "}
                  {executor.stats.reworkCount} 次 · 平均耗时 {minutesText(executor.stats.avgMinutes)}
                  {executor.capabilities.length > 0 ? ` · 能力：${executor.capabilities.join("、")}` : ""}
                </span>
              </li>
            ))}
          </ol>
        )}
        <p className="agw-hint agw-hint-block">
          建议只是排序参考：任务仍然通过原生工单分配，验收与返工也记在工单上；应用不替代 CEO 的判断。
        </p>
      </Panel>
    </div>
  );
}
