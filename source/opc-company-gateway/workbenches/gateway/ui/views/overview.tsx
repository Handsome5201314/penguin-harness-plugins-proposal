import { Badge, Button } from "@prismshadow/penguin-ui";
import { Dot, Empty, HeartRail, Panel, Stat, StatusBadge, useNow } from "../components.js";
import {
  ASSIGNMENT_STATUS,
  AUDIT_KINDS,
  KIND_LABELS,
  clockOf,
  money,
  relTime,
  statusOf,
} from "../format.js";
import type { AssignmentRow, ExecutorView, StatusBody } from "../types.js";

export function OverviewView({network,
  status,
  executors,
  assignments,
  onOpenTasks,
  onOpenOrganization,
  onOpenExecutors,
  onNewExecutor,
}: {
  network:import("react").ReactNode;
  status: StatusBody;
  executors: ExecutorView[];
  assignments: AssignmentRow[];
  onOpenTasks: (filter: string) => void;
  onOpenOrganization: () => void;
  onOpenExecutors: () => void;
  onNewExecutor: () => void;
}) {
  useNow(20_000);
  const counts = status.counts;
  const awaiting = assignments.filter(
    (item) => item.status === "submitted" || item.status === "awaiting_approval",
  );
  const trouble = assignments.filter((item) => item.status === "expired" || item.status === "failed");
  const active = executors.filter((item) => item.online);

  return (
    <div className="agw-view">
      <header className="agw-view-head">
        <div>
          <h1 className="agw-view-title">公司总览</h1>
          <p className="agw-view-sub">AI 新青年 OPC　/　{counts.submitted} 项待验收，{counts.awaitingApproval} 项待审批</p>
        </div>
        <div className={`agw-gateway-chip${status.gateway.running ? " is-live" : " is-down"}`}>
          <Dot tone={status.gateway.running ? "success" : "danger"} pulse={status.gateway.running} />
          <span className="agw-mono">{status.gateway.baseUrl ?? "监听未启动"}</span>
          <span className="agw-gateway-chip-label">
            {status.gateway.running ? `协议 v${status.app.protocol}` : status.gateway.error ?? "未监听"}
          </span>
        </div>
      </header>

      {network}
      <div className="agw-stats">
        <Stat
          label="注册执行器"
          value={counts.executors}
          foot={`${counts.active} 个已授权`}
          onSelect={onOpenExecutors}
        />
        <Stat
          label="执行器在线"
          value={counts.online}
          foot={counts.executors - counts.online > 0 ? `${counts.executors - counts.online} 个离线` : "全部在线"}
          onSelect={onOpenExecutors}
        />
        <Stat
          label="待领取"
          value={counts.pendingTasks}
          foot="已分配、尚未领取"
          onSelect={() => onOpenTasks("pending")}
        />
        <Stat label="执行中" value={counts.running} foot="持有租约" onSelect={() => onOpenTasks("running")} />
        <Stat
          label="待验收"
          value={counts.submitted}
          foot={
            counts.awaitingApproval > 0
              ? `${counts.awaitingApproval} 个待审批`
              : counts.submitted > 0
                ? "需要你处理"
                : "无积压"
          }
          onSelect={() => onOpenTasks(counts.awaitingApproval > 0 && counts.submitted === 0 ? "approval" : "submitted")}
        />
      </div>

      <div className="agw-grid agw-grid-2">
        <Panel
          title="执行器心跳"
          description="点「组织与工具」查看岗位、外部派单和验收结果。"
          action={
            <div className="agw-org-actions">
              <Button size="xs" variant="secondary" type="button" onClick={onOpenOrganization}>组织与工具</Button>
              <Button size="xs" variant="ghost" type="button" onClick={onOpenExecutors}>管理</Button>
            </div>
          }
        >
          {executors.length === 0 ? (
            <Empty
              title="还没有执行器接入"
              description="新增一个执行器，拿到一次性接入码，把它交给 WorkBuddy、Codex 或其他智能体。"
              action={
                <Button type="button" onClick={onNewExecutor}>
                  接入执行器
                </Button>
              }
            />
          ) : (
            <ul className="agw-list">
              {executors.slice(0, 6).map((executor) => (
                <li className="agw-list-row" key={executor.id}>
                  <div className="agw-list-main">
                    <span className="agw-list-title">
                      {executor.name}
                      <span className="agw-muted"> · {KIND_LABELS[executor.kind] ?? executor.kind}</span>
                    </span>
                    <span className="agw-list-sub">
                      {executor.current
                        ? `正在做 ${executor.current.ticketId}`
                        : executor.online
                          ? executor.lastState === "busy"
                            ? "忙碌"
                            : "待命"
                          : executor.lastHeartbeatAt
                            ? `最后心跳 ${relTime(executor.lastHeartbeatAt)}`
                            : "从未心跳"}
                    </span>
                  </div>
                  <div className="agw-list-end">
                    <HeartRail
                      beats={executor.beats}
                      online={executor.online}
                      offlineAfterSeconds={status.settings.offlineAfterSeconds}
                    />
                    <StatusBadge
                      tone={executor.online ? "success" : "neutral"}
                      label={executor.online ? "在线" : "离线"}
                    />
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Panel>

        <Panel
          title="需要你处理"
          description="需要人工审批的提交、外部提交的成果都要人来定；超时和失败也要人决定下一步。"
          action={
            awaiting.length + trouble.length > 0 ? (
              <Badge tone="attention" variant="soft" size="sm">
                {awaiting.length + trouble.length}
              </Badge>
            ) : undefined
          }
        >
          {awaiting.length + trouble.length === 0 ? (
            <Empty title="没有待处理事项" description="执行器提交成果后会出现在这里。" />
          ) : (
            <ul className="agw-list">
              {awaiting.map((item) => (
                <li className="agw-list-row" key={item.id}>
                  <div className="agw-list-main">
                    <span className="agw-list-title">
                      <span className="agw-mono agw-ticket-id">{item.ticketId}</span><span className="agw-list-name">{item.title}</span>
                    </span>
                    <span className="agw-list-sub">
                      {item.executorName} ·{" "}
                      {item.status === "awaiting_approval"
                        ? `等待你批准${item.approval ? `（截止 ${clockOf(item.approval.deadlineAt)}）` : ""}`
                        : `提交于 ${relTime(item.submittedAt)}`}
                    </span>
                  </div>
                  <div className="agw-list-end">
                    <StatusBadge {...statusOf(ASSIGNMENT_STATUS, item.status)} />
                    <Button
                      size="xs"
                      type="button"
                      onClick={() => onOpenTasks(item.status === "awaiting_approval" ? "approval" : "submitted")}
                    >
                      {item.status === "awaiting_approval" ? "去审批" : "去验收"}
                    </Button>
                  </div>
                </li>
              ))}
              {trouble.map((item) => (
                <li className="agw-list-row" key={item.id}>
                  <div className="agw-list-main">
                    <span className="agw-list-title">
                      <span className="agw-mono agw-ticket-id">{item.ticketId}</span><span className="agw-list-name">{item.title}</span>
                    </span>
                    <span className="agw-list-sub">
                      {item.executorName} · {item.failure?.reason ?? "执行异常"}
                    </span>
                  </div>
                  <div className="agw-list-end">
                    <StatusBadge {...statusOf(ASSIGNMENT_STATUS, item.status)} />
                    <Button size="xs" variant="secondary" type="button" onClick={() => onOpenTasks("attention")}>
                      查看
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </div>


      <div className="agw-grid agw-grid-2">
        <Panel title="今日执行" description="只统计上报的真实用量，不替代原生成本记录。">
          <div className="agw-metrics">
            <div className="agw-metric">
              <span className="agw-metric-label">上报成本</span>
              <span className="agw-metric-value">{money(status.today.costUsd)}</span>
            </div>
            <div className="agw-metric">
              <span className="agw-metric-label">耗时</span>
              <span className="agw-metric-value">{Math.round(status.today.minutes)} 分钟</span>
            </div>
            <div className="agw-metric">
              <span className="agw-metric-label">Tokens</span>
              <span className="agw-metric-value">{status.today.tokens.toLocaleString("zh-CN")}</span>
            </div>
            <div className="agw-metric">
              <span className="agw-metric-label">在线执行器</span>
              <span className="agw-metric-value">{active.length}</span>
            </div>
          </div>
          <p className="agw-hint agw-hint-block">
            原生工单：{status.tickets.total} 个，其中进行中 {status.tickets.byStatus.in_progress ?? 0} 个、已完成{" "}
            {status.tickets.byStatus.done ?? 0} 个。
            {status.ticketsError ? ` 读取异常：${status.ticketsError}` : ""}
          </p>
        </Panel>

        <Panel title="最近事件" description="审计留痕：谁在什么时候做了什么。">
          {status.audit.length === 0 ? (
            <Empty title="还没有事件" description="注册执行器、领取任务、验收成果都会记录在这里。" />
          ) : (
            <ul className="agw-event-list">
              {status.audit.slice(0, 6).map((entry, index) => (
                <li key={index} className="agw-event">
                  <span className="agw-event-kind">{AUDIT_KINDS[entry.kind] ?? entry.kind}</span>
                  <span className="agw-event-body">
                    <span className="agw-mono agw-event-action">{entry.action}</span>
                    <span className="agw-muted"> {entry.detail || entry.target}</span>
                  </span>
                  <span className="agw-event-time">{clockOf(entry.at)}</span>
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </div>
    </div>
  );
}

