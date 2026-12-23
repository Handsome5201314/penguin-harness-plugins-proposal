/**
 * 运行动态: what executors did between tickets — every chat turn a runtime answered and reported.
 *
 * Not a task, not a bill line: the company reads it to see that work is happening, which tools
 * ran, how much it cost in tokens and how it ended. Rows come from `POST /v1/activity`; nothing
 * here changes an assignment or a settlement.
 *
 * 收件箱式查看（2026-12-19）：
 * - 每条可点击展开 / 收起，展开后看摘要全文与该条详情（模型、时长、tokens、工具明细、拒绝次数、错误、会话短码）；
 * - 可按「有产出（meaningful）」筛选，自动任务（定时 / 自动任务 / 公众号日检 / 供料采集等）带明确标签并可单独筛选；
 * - 「已读 / 跟进中」是纯前端本地标记，存在浏览器 localStorage（键 `agw.activity.mark.<activityId>`），不改 state.json、不新增后端存储；
 *   6 秒轮询只替换行数据，不改展开、筛选与标记状态。
 */
import { Fragment, useCallback, useEffect, useMemo, useState } from "react";
import { Button } from "@prismshadow/penguin-ui";
import { Empty, FilterChips, Panel, Stat, StatusBadge, Tag } from "../components.js";
import { apiGet } from "../api.js";
import { clockOf, relTime } from "../format.js";
import type { Tone } from "../format.js";
import type { ActivityBody, ActivityRun, ExecutorView } from "../types.js";

type StatusFilter = "all" | "ok" | "failed";
type KindFilter = "all" | "human" | "auto";
type ActivityMark = "read" | "follow";

/** 每条运行动态的本地标记存在各自的 localStorage 键里：`agw.activity.mark.<activityId>` = "read" | "follow"。 */
const MARKS_PREFIX = "agw.activity.mark.";

const STATUS_STYLE: Record<ActivityRun["status"], { label: string; tone: Tone }> = {
  succeeded: { label: "完成", tone: "success" },
  failed: { label: "失败", tone: "danger" },
  timeout: { label: "超时", tone: "attention" },
  aborted: { label: "中断", tone: "neutral" },
};

function durationOf(item: ActivityRun): string {
  const ms = Date.parse(item.endedAt) - Date.parse(item.startedAt);
  if (!Number.isFinite(ms) || ms < 0) return "—";
  if (ms < 1000) return `${ms}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  const minutes = Math.floor(ms / 60_000);
  const seconds = Math.round((ms % 60_000) / 1000);
  return `${minutes}m${seconds > 0 ? ` ${seconds}s` : ""}`;
}

function readMarks(): Record<string, ActivityMark> {
  const result: Record<string, ActivityMark> = {};
  try {
    for (let i = 0; i < window.localStorage.length; i += 1) {
      const key = window.localStorage.key(i);
      if (!key || !key.startsWith(MARKS_PREFIX)) continue;
      const value = window.localStorage.getItem(key);
      if (value === "read" || value === "follow") result[key.slice(MARKS_PREFIX.length)] = value;
    }
  } catch {
    // 存储被禁用时返回空标记
  }
  return result;
}

function writeMark(id: string, next: ActivityMark | null): void {
  try {
    const key = `${MARKS_PREFIX}${id}`;
    if (next === null) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, next);
  } catch {
    // 隐私模式或存储被禁用时仍可用，只是刷新后不保留
  }
}

/**
 * 自动任务与真人对话的区分（纯前端派生，不改后端数据字段语义）：
 * 取摘要里「帅帅：…｜WorkBuddy：」之间的请求语，判断是否由定时 / 自动化任务触发
 * （自动任务、定时、自动化、每日/周度例行、06:30 公众号发布闭环日检、AI 前沿周报每日供料采集等）。
 */
export function autoTaskReason(item: ActivityRun): string | null {
  const summary = item.summary || "";
  const askMatch = /帅帅：([\s\S]*?)(?:｜WorkBuddy：|$)/.exec(summary);
  const ask = (askMatch ? askMatch[1] : summary).trim();
  if (/^(自动任务|定时|自动化|每日|每周|周度)/.test(ask)) return "自动任务";
  if (/自动任务|定时任务|自动化|公众号发布闭环|供料采集|记忆剔除|记忆蒸馏|选题弹药卡|IP\s*数据提醒|每日备份/i.test(ask)) {
    return "自动任务";
  }
  return null;
}

interface ActivityRowProps {
  item: ActivityRun;
  open: boolean;
  mark: ActivityMark | undefined;
  onToggle: (id: string) => void;
  onMark: (id: string, mark: ActivityMark) => void;
}

function ActivityRow({ item, open, mark, onToggle, onMark }: ActivityRowProps) {
  const key = `${item.executorId}:${item.id}`;
  const detailId = `agw-activity-detail-${item.executorId}-${item.id}`;
  const auto = autoTaskReason(item);
  return (
    <Fragment>
      <tr className={`agw-activity-row${open ? " is-expanded" : ""}`}>
        <td>
          <div>{clockOf(item.endedAt)}</div>
          <div className="agw-subtle">{relTime(item.endedAt)}</div>
        </td>
        <td>
          <div>{item.executorName}</div>
          <div className="agw-subtle agw-mono">{item.model || item.executorId}</div>
        </td>
        <td>
          <StatusBadge {...STATUS_STYLE[item.status]} />
          {item.permissionDenials > 0 && <div className="agw-subtle">拒绝 {item.permissionDenials} 次</div>}
        </td>
        <td className="agw-num agw-tabular">{durationOf(item)}</td>
        <td className="agw-num agw-tabular">{item.usage.tokens.toLocaleString("zh-CN")}</td>
        <td className="agw-num agw-tabular">{item.toolCallCount}</td>
        <td>
          <button
            type="button"
            className="agw-activity-summary-btn"
            aria-expanded={open}
            aria-controls={detailId}
            title={item.error ?? item.summary}
            onClick={() => onToggle(item.id)}
          >
            <span className="agw-activity-caret" aria-hidden="true">
              {open ? "▾" : "▸"}
            </span>
            <span className="agw-activity-summary">{item.summary || "（没有文本）"}</span>
          </button>
          <div className="agw-activity-tags">
            {auto && <Tag tone="attention">{auto}</Tag>}
            {item.meaningful === true && <Tag tone="success">有产出</Tag>}
            {mark === "read" && <Tag>已读</Tag>}
            {mark === "follow" && <Tag tone="attention">跟进中</Tag>}
            <span className="agw-subtle agw-mono">会话 {item.sessionKey.slice(0, 8)}</span>
          </div>
        </td>
      </tr>
      {open && (
        <tr className="agw-activity-detail-row" id={detailId}>
          <td colSpan={7}>
            <div className="agw-activity-detail">
              <div className="agw-activity-fulltext">{item.summary || "（没有文本）"}</div>
              {item.error && (
                <div className="agw-activity-error" role="note">
                  错误信息：{item.error}
                </div>
              )}
              <dl className="agw-activity-meta">
                <div>
                  <dt>模型</dt>
                  <dd>{item.model || "未知"}</dd>
                </div>
                <div>
                  <dt>结果</dt>
                  <dd>{STATUS_STYLE[item.status].label}</dd>
                </div>
                <div>
                  <dt>时长</dt>
                  <dd>{durationOf(item)}</dd>
                </div>
                <div>
                  <dt>tokens</dt>
                  <dd>{item.usage.tokens.toLocaleString("zh-CN")}</dd>
                </div>
                <div>
                  <dt>工具调用</dt>
                  <dd>{item.toolCallCount} 次</dd>
                </div>
                <div>
                  <dt>权限拒绝</dt>
                  <dd>{item.permissionDenials} 次</dd>
                </div>
                <div>
                  <dt>会话短码</dt>
                  <dd className="agw-mono">{item.sessionKey.slice(0, 8)}</dd>
                </div>
                <div>
                  <dt>运行动态 ID</dt>
                  <dd className="agw-mono">{item.id}</dd>
                </div>
              </dl>
              <div className="agw-activity-tool-section">
                <div className="agw-activity-section-title">工具调用明细</div>
                {item.toolCalls.length === 0 ? (
                  <div className="agw-subtle">这次运行没有调用工具。</div>
                ) : (
                  <ul className="agw-activity-tools">
                    {item.toolCalls.map((call, index) => (
                      <li key={`${call.name}:${index}`}>
                        <span className="agw-activity-tool-name">{call.name}</span>
                        <span>{call.detail || "—"}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
              <div className="agw-activity-actions">
                <Button
                  size="xs"
                  type="button"
                  variant={mark === "read" ? "primary" : "secondary"}
                  aria-pressed={mark === "read"}
                  onClick={() => onMark(item.id, "read")}
                >
                  {mark === "read" ? "取消已读" : "标为已读"}
                </Button>
                <Button
                  size="xs"
                  type="button"
                  variant={mark === "follow" ? "primary" : "secondary"}
                  aria-pressed={mark === "follow"}
                  onClick={() => onMark(item.id, "follow")}
                >
                  {mark === "follow" ? "取消跟进中" : "标为跟进中"}
                </Button>
                <Button size="xs" variant="ghost" type="button" onClick={() => onToggle(item.id)}>
                  收起
                </Button>
              </div>
            </div>
          </td>
        </tr>
      )}
    </Fragment>
  );
}

export function ActivityView({ executors }: { executors: ExecutorView[] }) {
  const [rows, setRows] = useState<ActivityRun[]>([]);
  const [summary, setSummary] = useState<ActivityBody["summary"] | null>(null);
  const [executorId, setExecutorId] = useState("");
  const [filter, setFilter] = useState<StatusFilter>("all");
  const [meaningfulOnly, setMeaningfulOnly] = useState(false);
  const [kind, setKind] = useState<KindFilter>("all");
  const [expanded, setExpanded] = useState<Record<string, true>>({});
  const [marks, setMarks] = useState<Record<string, ActivityMark>>(readMarks);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    try {
      const query = new URLSearchParams({ limit: "200" });
      if (executorId) query.set("executorId", executorId);
      const body = await apiGet<ActivityBody>(`/activity?${query.toString()}`);
      setRows(body.activity);
      setSummary(body.summary);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [executorId]);

  useEffect(() => {
    void load();
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") void load();
    }, 6000);
    const onVisible = (): void => {
      if (document.visibilityState === "visible") void load();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [load]);

  const toggleExpanded = useCallback((id: string) => {
    setExpanded((current) => {
      const next = { ...current };
      if (next[id]) delete next[id];
      else next[id] = true;
      return next;
    });
  }, []);

  const mark = useCallback((id: string, next: ActivityMark) => {
    setMarks((current) => {
      const updated = { ...current };
      if (updated[id] === next) {
        delete updated[id];
        writeMark(id, null);
      } else {
        updated[id] = next;
        writeMark(id, next);
      }
      return updated;
    });
  }, []);

  // The filters are client-side: the page already holds the newest 200 runs.
  const meaningfulCount = useMemo(() => rows.filter((item) => item.meaningful === true).length, [rows]);
  const autoCount = useMemo(() => rows.filter((item) => autoTaskReason(item) !== null).length, [rows]);
  const visible = useMemo(
    () =>
      rows.filter((item) => {
        if (filter === "ok" && item.status !== "succeeded") return false;
        if (filter === "failed" && item.status === "succeeded") return false;
        if (meaningfulOnly && item.meaningful !== true) return false;
        const auto = autoTaskReason(item) !== null;
        if (kind === "auto" && !auto) return false;
        if (kind === "human" && auto) return false;
        return true;
      }),
    [rows, filter, meaningfulOnly, kind],
  );

  const failed = rows.filter((item) => item.status !== "succeeded").length;

  return (
    <div className="agw-view">
      <header className="agw-view-head">
        <div>
          <h1 className="agw-view-title">运行动态</h1>
          <p className="agw-view-sub">
            执行器在任务之外答的每一轮对话都会上报：用了哪些工具、烧了多少 token、怎么结束的。
            点一条展开看全文与明细；已读 / 跟进中只保存在本浏览器。只记动态，不进任务与账单。
          </p>
        </div>
        <div className="agw-toolbar">
          <select
            className="agw-search"
            aria-label="按执行器筛选"
            value={executorId}
            onChange={(event) => setExecutorId(event.target.value)}
          >
            <option value="">全部执行器</option>
            {executors.map((executor) => (
              <option key={executor.id} value={executor.id}>
                {executor.name}
              </option>
            ))}
          </select>
          <Button size="xs" variant="ghost" type="button" onClick={() => void load()}>
            刷新
          </Button>
        </div>
      </header>

      {error && (
        <div className="agw-banner" role="alert">
          读取运行动态失败：{error}
        </div>
      )}

      <div className="agw-stats">
        <Stat label="运行（最近）" value={summary?.runs ?? rows.length} foot="最新 200 条" />
        <Stat label="今天" value={summary?.today ?? 0} foot="按结束时间" />
        <Stat
          label="tokens"
          value={(summary?.tokens ?? 0).toLocaleString("zh-CN")}
          foot="自报口径"
        />
        <Stat label="工具调用" value={summary?.tools ?? 0} foot="含未授权被拒" />
        <Stat label="未成功" value={failed} foot={failed > 0 ? "失败 / 超时 / 中断" : "全部完成"} />
      </div>

      <Panel
        title="最近运行"
        description="新到旧；同一轮重复上报只记一次。点摘要展开全部内容与明细；已读 / 跟进中记在这台浏览器里。"
        action={
          <div className="agw-activity-filters">
            <FilterChips
              label="按结果筛选"
              value={filter}
              onChange={setFilter}
              options={[
                { value: "all", label: "全部", count: rows.length },
                { value: "ok", label: "完成", count: rows.length - failed },
                { value: "failed", label: "未成功", count: failed },
              ]}
            />
            <button
              type="button"
              className={`agw-chip${meaningfulOnly ? " is-active" : ""}`}
              aria-pressed={meaningfulOnly}
              onClick={() => setMeaningfulOnly((value) => !value)}
            >
              只看有产出（meaningful）
              <span className="agw-chip-count">{meaningfulCount}</span>
            </button>
            <FilterChips
              label="按任务类型筛选"
              value={kind}
              onChange={setKind}
              options={[
                { value: "all", label: "全部类型", count: rows.length },
                { value: "human", label: "真人对话", count: rows.length - autoCount },
                { value: "auto", label: "自动任务", count: autoCount },
              ]}
            />
          </div>
        }
      >
        {visible.length === 0 ? (
          <Empty
            title={loading ? "正在读取运行动态" : rows.length === 0 ? "还没有运行记录" : "当前筛选下没有运行记录"}
            description={
              loading
                ? undefined
                : rows.length === 0
                  ? "桥会在每轮对话结束后上报一次；执行器还没有上报过，或者这轮对话还没结束。"
                  : "调整上面的筛选条件（结果 / 只看有产出 / 任务类型）再看。"
            }
          />
        ) : (
          <div className="agw-table-wrap">
            <table className="agw-table">
              <thead>
                <tr>
                  <th scope="col">结束时间</th>
                  <th scope="col">执行器</th>
                  <th scope="col">结果</th>
                  <th scope="col" className="agw-num">时长</th>
                  <th scope="col" className="agw-num">tokens</th>
                  <th scope="col" className="agw-num">工具</th>
                  <th scope="col">摘要（点击展开全文）</th>
                </tr>
              </thead>
              <tbody>
                {visible.map((item) => (
                  <ActivityRow
                    key={`${item.executorId}:${item.id}`}
                    item={item}
                    open={Boolean(expanded[item.id])}
                    mark={marks[item.id]}
                    onToggle={toggleExpanded}
                    onMark={mark}
                  />
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
    </div>
  );
}
