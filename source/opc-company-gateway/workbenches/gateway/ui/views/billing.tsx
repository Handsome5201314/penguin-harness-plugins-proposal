/**
 * The month's bill: what each executor reported it used, one line per submitted run, and the
 * person's verdict on every line. Nothing here is platform pricing — the numbers are the
 * executor's own report, which is exactly what the company settles against; a line whose
 * executor never reported is counted as 未报 and cannot quietly look free.
 *
 * The month and the export live here, not on the gateway: dropping a bill somebody already
 * checked is never the gateway's call.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { Badge, Button } from "@prismshadow/penguin-ui";
import { Empty, Panel, Stat } from "../components.js";
import { apiGet, apiSend } from "../api.js";
import { ASSIGNMENT_STATUS, clockOf, money, statusOf } from "../format.js";
import type { BillingLine, BillingReport } from "../types.js";

const THIS_MONTH = new Date().toISOString().slice(0, 7);

const REVIEW_LABELS: Record<string, { label: string; tone: "done" | "danger" | "neutral" }> = {
  checked: { label: "已核", tone: "done" },
  disputed: { label: "有异议", tone: "danger" },
};

function download(name: string, text: string, type: string): void {
  const blob = new Blob([text], { type });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function csvCell(value: string | number): string {
  const text = String(value);
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** The bill as a Markdown statement a person can hand to the executor (or file). */
function billMarkdown(report: BillingReport): string {
  const lines: string[] = [
    `# 执行器账单 · ${report.month}`,
    "",
    `生成时间：${clockOf(report.generatedAt)}`,
    "",
    "> 用量为执行器自报（提交成果时随 usage 报来），公司按本账单核对；标「未报」的行需要向执行器索取实际用量。",
    "",
    "## 合计",
    "",
    `- 行数：${report.totals.lines}`,
    `- 时长：${report.totals.minutes} 分钟`,
    `- 自报成本：${money(report.totals.costUsd)}`,
    `- tokens：${report.totals.tokens.toLocaleString("zh-CN")}`,
    `- 未报用量：${report.totals.unreported} 行 · 已核：${report.totals.checked} 行 · 有异议：${report.totals.disputed} 行`,
    "",
  ];
  for (const group of report.groups) {
    lines.push(`## ${group.executorName}（${group.executorId}）`, "");
    lines.push(
      `合计 ${group.lines} 行 · ${group.minutes} 分钟 · ${money(group.costUsd)} · ${group.tokens.toLocaleString("zh-CN")} tokens · 未报 ${group.unreported} 行`,
      "",
      "| 工单 | 标题 | 提交 | 分钟 | 成本 | tokens | 自报 | 核对 | 备注 |",
      "| --- | --- | --- | ---: | ---: | ---: | --- | --- | --- |",
    );
    for (const row of group.rows) {
      lines.push(
        `| ${row.ticketId} | ${row.title.replace(/\|/g, "\\|")} | ${clockOf(row.submittedAt)} | ${row.usage.minutes} | ${money(row.usage.costUsd)} | ${row.usage.tokens} | ${row.usageReported ? "已报" : "未报"} | ${
          row.review === null ? "待核" : row.review.status === "checked" ? "已核" : "有异议"
        } | ${(row.review?.note ?? "").replace(/\|/g, "\\|")} |`,
      );
    }
    lines.push("");
  }
  return lines.join("\n");
}

function billCsv(report: BillingReport): string {
  const rows: string[][] = [
    ["月份", "执行器", "执行器ID", "任务", "工单", "标题", "提交时间", "分钟", "自报成本USD", "tokens", "自报", "核对", "备注", "验收状态"],
  ];
  for (const group of report.groups) {
    for (const row of group.rows) {
      rows.push([
        report.month,
        group.executorName,
        group.executorId,
        row.assignmentId,
        row.ticketId,
        row.title,
        row.submittedAt,
        String(row.usage.minutes),
        row.usage.costUsd.toFixed(4),
        String(row.usage.tokens),
        row.usageReported ? "已报" : "未报",
        row.review === null ? "待核" : row.review.status === "checked" ? "已核" : "有异议",
        row.review?.note ?? "",
        row.status,
      ]);
    }
  }
  return "\ufeff" + rows.map((cells) => cells.map(csvCell).join(",")).join("\r\n");
}

export function BillingView({
  notify,
}: {
  notify: (message: string, tone?: "ok" | "error") => void;
}) {
  const [month, setMonth] = useState(THIS_MONTH);
  const [report, setReport] = useState<BillingReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const body = await apiGet<BillingReport & { ok: true }>(
        `/billing?month=${encodeURIComponent(month)}`,
      );
      setReport(body);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [month]);

  useEffect(() => {
    void load();
  }, [load]);

  const mark = useCallback(
    async (row: BillingLine, status: "checked" | "disputed" | "open") => {
      setBusy(row.assignmentId);
      try {
        await apiSend(`/assignments/${row.assignmentId}/review`, {
          status,
          note: notes[row.assignmentId] ?? "",
        });
        notify(
          status === "open" ? "已撤回核对" : status === "checked" ? "已核这一行" : "已标为有异议",
          "ok",
        );
        await load();
      } catch (err) {
        notify(err instanceof Error ? err.message : String(err), "error");
      } finally {
        setBusy(null);
      }
    },
    [load, notes, notify],
  );

  const totals = report?.totals ?? null;
  const empty = useMemo(
    () => report !== null && report.groups.length === 0,
    [report],
  );

  return (
    <div className="agw-view">
      <header className="agw-view-head">
        <div>
          <h1 className="agw-view-title">账单</h1>
          <p className="agw-view-sub">
            执行器提交成果时自报用量，公司按这张账单核对；未报的行单独计数，不会变成 0 就没人知道。
          </p>
        </div>
        <div className="agw-toolbar">
          <input
            className="agw-search"
            type="month"
            value={month}
            aria-label="账单月份"
            onChange={(event) => setMonth(event.target.value || THIS_MONTH)}
          />
          <Button size="xs" variant="ghost" type="button" onClick={() => void load()}>
            刷新
          </Button>
          <Button
            size="xs"
            variant="secondary"
            type="button"
            disabled={report === null}
            onClick={() => {
              if (report) download(`bill-${report.month}.md`, billMarkdown(report), "text/markdown;charset=utf-8");
            }}
          >
            导出 Markdown
          </Button>
          <Button
            size="xs"
            variant="secondary"
            type="button"
            disabled={report === null}
            onClick={() => {
              if (report) download(`bill-${report.month}.csv`, billCsv(report), "text/csv;charset=utf-8");
            }}
          >
            导出 CSV
          </Button>
        </div>
      </header>

      {error && (
        <div className="agw-banner" role="alert">
          读取账单失败：{error}
          <Button size="xs" variant="secondary" type="button" onClick={() => void load()}>
            重试
          </Button>
        </div>
      )}

      {totals && (
        <div className="agw-stats">
          <Stat label="行数" value={totals.lines} foot="本月提交的成果" />
          <Stat label="自报成本" value={money(totals.costUsd)} foot={`${totals.minutes} 分钟`} />
          <Stat label="tokens" value={totals.tokens.toLocaleString("zh-CN")} foot="执行器自报" />
          <Stat
            label="未报用量"
            value={totals.unreported}
            foot={totals.unreported > 0 ? "要向执行器索取" : "全部有自报"}
          />
          <Stat
            label="核对"
            value={`${totals.checked} / ${totals.lines}`}
            foot={totals.disputed > 0 ? `${totals.disputed} 行有异议` : "没有异议"}
          />
        </div>
      )}

      {empty && (
        <Panel>
          <Empty
            title="这个月还没有可结算的成果"
            description="执行器提交成果时，把它自己的用量（分钟、成本、tokens）一起报上来，账单就有据可查；换个月份看看，或等第一个成果。"
          />
        </Panel>
      )}

      {report?.groups.map((group) => (
        <Panel
          key={group.executorId}
          title={
            <span>
              {group.executorName}{" "}
              <span className="agw-muted agw-mono">· {group.executorId}</span>
            </span>
          }
          description={`${group.lines} 行 · ${money(group.costUsd)} · ${group.minutes} 分钟 · ${group.tokens.toLocaleString("zh-CN")} tokens · 未报 ${group.unreported} 行`}
        >
          <div className="agw-table-wrap">
            <table className="agw-table">
              <thead>
                <tr>
                  <th scope="col">原生工单</th>
                  <th scope="col">提交</th>
                  <th scope="col" className="agw-num">
                    分钟
                  </th>
                  <th scope="col" className="agw-num">
                    成本
                  </th>
                  <th scope="col" className="agw-num">
                    tokens
                  </th>
                  <th scope="col">自报</th>
                  <th scope="col">核对</th>
                  <th scope="col">备注</th>
                  <th scope="col" />
                </tr>
              </thead>
              <tbody>
                {group.rows.map((row) => (
                  <tr key={row.assignmentId}>
                    <td>
                      <div className="agw-ticket-cell">
                        <span className="agw-mono agw-ticket-id">{row.ticketId}</span>
                        <span className="agw-ticket-title">{row.title}</span>
                      </div>
                      <div className="agw-subtle">
                        验收：{statusOf(ASSIGNMENT_STATUS, row.status).label}
                      </div>
                    </td>
                    <td>
                      <span className="agw-subtle">{clockOf(row.submittedAt)}</span>
                    </td>
                    <td className="agw-num agw-tabular">{row.usage.minutes}</td>
                    <td className="agw-num agw-tabular">{money(row.usage.costUsd)}</td>
                    <td className="agw-num agw-tabular">{row.usage.tokens.toLocaleString("zh-CN")}</td>
                    <td>
                      {row.usageReported ? (
                        <Badge tone="neutral" variant="soft" size="sm">
                          已报
                        </Badge>
                      ) : (
                        <Badge tone="danger" variant="soft" size="sm">
                          未报
                        </Badge>
                      )}
                    </td>
                    <td>
                      {row.review === null ? (
                        <Badge tone="attention" variant="soft" size="sm">
                          待核
                        </Badge>
                      ) : (
                        <Badge tone={REVIEW_LABELS[row.review.status].tone} variant="soft" size="sm">
                          {REVIEW_LABELS[row.review.status].label}
                        </Badge>
                      )}
                      {row.review && (
                        <div className="agw-subtle">
                          {clockOf(row.review.at)} · {row.review.by}
                        </div>
                      )}
                    </td>
                    <td>
                      <input
                        className="agw-search"
                        type="text"
                        value={notes[row.assignmentId] ?? row.review?.note ?? ""}
                        placeholder="核对备注（可选）"
                        aria-label={`${row.ticketId} 的核对备注`}
                        onChange={(event) =>
                          setNotes((current) => ({ ...current, [row.assignmentId]: event.target.value }))
                        }
                      />
                    </td>
                    <td className="agw-row-actions">
                      <Button
                        size="xs"
                        variant="ghost"
                        type="button"
                        disabled={busy === row.assignmentId}
                        onClick={() => void mark(row, "checked")}
                      >
                        已核
                      </Button>
                      <Button
                        size="xs"
                        variant="ghost"
                        type="button"
                        disabled={busy === row.assignmentId}
                        onClick={() => void mark(row, "disputed")}
                      >
                        异议
                      </Button>
                      {row.review !== null && (
                        <Button
                          size="xs"
                          variant="ghost"
                          type="button"
                          disabled={busy === row.assignmentId}
                          onClick={() => void mark(row, "open")}
                        >
                          撤回
                        </Button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Panel>
      ))}

      <p className="agw-hint">
        账单是自报口径：数字来自执行器提交成果时上报的 usage，不是平台的模型计费记录，也不是 CodeBuddy
        订阅账单。要逐笔核对，就把导出的账单发给执行器，让它对着自己的会话记录回一份明细；核对结论记在每一行上。
      </p>
    </div>
  );
}
