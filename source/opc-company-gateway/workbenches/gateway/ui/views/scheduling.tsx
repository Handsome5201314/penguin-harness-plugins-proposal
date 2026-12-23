import { useState } from "react";
import { Button, Input, Select } from "@prismshadow/penguin-ui";
import { apiGet, apiSend } from "../api.js";
import { Empty, Field, Panel, StatusBadge, Tag } from "../components.js";
import { money } from "../format.js";
import type { ExecutorView, NativeTicket } from "../types.js";

interface Candidate {
  executorId: string;
  executorName: string;
  kind: string;
  eligible: boolean;
  blockers: string[];
  quality: number | null;
  estimatedCostUsd: number | null;
  observedCostUsd: number | null;
  spentTodayUsd: number;
  budgetUsdPerDay: number;
  concurrencyLimit: number;
  inFlight: number;
  score: number | null;
}

interface Preview {
  requiredCapabilities: string[];
  candidates: Candidate[];
  globalBlockers: string[];
}

function PolicyEditor({
  executor,
  onRefresh,
  notify,
}: {
  executor: ExecutorView;
  onRefresh: () => Promise<void>;
  notify: (message: string, tone?: "ok" | "error") => void;
}) {
  const [taskTypes, setTaskTypes] = useState(executor.policy.taskTypes.join(", "));
  const [budget, setBudget] = useState(String(executor.policy.budgetUsdPerDay));
  const [limit, setLimit] = useState(String(executor.policy.maxConcurrent));
  const [cost, setCost] = useState(
    executor.policy.estimatedCostUsd === null ? "" : String(executor.policy.estimatedCostUsd),
  );
  const [threshold, setThreshold] = useState(String(executor.policy.failureThreshold));
  const [cooldown, setCooldown] = useState(String(executor.policy.cooldownMinutes));
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    try {
      await apiSend(
        "/executors/" + executor.id,
        {
          policy: {
            taskTypes: taskTypes.split(/[,，\n]/).map((item) => item.trim()).filter(Boolean),
            budgetUsdPerDay: Number(budget) || 0,
            maxConcurrent: Number(limit) || 0,
            estimatedCostUsd: cost.trim() === "" ? null : Number(cost) || 0,
            failureThreshold: Number(threshold) || 0,
            cooldownMinutes: Number(cooldown) || 30,
          },
        },
        "PATCH",
      );
      notify(`已更新 ${executor.name} 的调度策略`);
      await onRefresh();
    } catch (error) {
      notify(error instanceof Error ? error.message : "策略保存失败", "error");
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="agw-policy">
      <div className="agw-policy-head">
        <div>
          <strong>{executor.name}</strong>
          <div className="agw-hint">
            工具声明：{executor.capabilities.join("、") || "未声明"} · 今日已报 {money(executor.capacity.spentTodayUsd)} ·
            并发 {executor.capacity.inFlight}/{executor.capacity.limit}
          </div>
        </div>
        <StatusBadge
          tone={executor.online && executor.status === "active" ? "success" : "neutral"}
          label={executor.online && executor.status === "active" ? "可接调度" : "当前不可调度"}
        />
      </div>
      <div className="agw-form-row">
        <Field label="公司授权任务类型" hint="只有这里批准且工具也声明的类型参与自动路由">
          <Input value={taskTypes} onChange={(event) => setTaskTypes(event.target.value)} placeholder="coding, testing" />
        </Field>
        <Field label="每日预算 USD" hint="0 = 不单独限额；由已报运行成本累计">
          <Input type="number" min="0" value={budget} onChange={(event) => setBudget(event.target.value)} />
        </Field>
        <Field label="并发上限" hint="0 = 使用全局上限">
          <Input type="number" min="0" value={limit} onChange={(event) => setLimit(event.target.value)} />
        </Field>
      </div>
      <div className="agw-form-row">
        <Field label="单任务预估成本 USD" hint="留空 = 未知；不以未报成本推断免费">
          <Input type="number" min="0" value={cost} onChange={(event) => setCost(event.target.value)} placeholder="未知" />
        </Field>
        <Field label="连续失败熔断阈值" hint="0 = 关闭熔断">
          <Input type="number" min="0" value={threshold} onChange={(event) => setThreshold(event.target.value)} />
        </Field>
        <Field label="熔断冷却分钟">
          <Input type="number" min="1" value={cooldown} onChange={(event) => setCooldown(event.target.value)} />
        </Field>
      </div>
      <Button type="button" size="sm" variant="secondary" disabled={busy} onClick={() => void save()}>
        {busy ? "保存中" : "保存策略"}
      </Button>
    </div>
  );
}

export function SchedulingView({
  executors,
  tickets,
  onRefresh,
  notify,
}: {
  executors: ExecutorView[];
  tickets: NativeTicket[];
  onRefresh: () => Promise<void>;
  notify: (message: string, tone?: "ok" | "error") => void;
}) {
  const openTickets = tickets.filter(
    (ticket) => !["done", "rejected", "cancelled"].includes(ticket.status) && !ticket.assignment,
  );
  const [ticketId, setTicketId] = useState("");
  const [capabilities, setCapabilities] = useState("");
  const [note, setNote] = useState("");
  const [preview, setPreview] = useState<Preview | null>(null);
  const [busy, setBusy] = useState(false);
  const selectedTicket = ticketId || openTickets[0]?.ticketId || "";
  const runPreview = async () => {
    setBusy(true);
    try {
      setPreview(
        await apiGet<Preview>("/routing/preview?capabilities=" + encodeURIComponent(capabilities)),
      );
    } catch (error) {
      notify(error instanceof Error ? error.message : "路由试算失败", "error");
    } finally {
      setBusy(false);
    }
  };
  const assign = async () => {
    setBusy(true);
    try {
      const result = await apiSend<{ candidate: Candidate }>("/routing/assign", {
        ticketId: selectedTicket,
        requiredCapabilities: capabilities.split(/[,，\n]/).map((item) => item.trim()).filter(Boolean),
        note,
      });
      notify(`已路由给 ${result.candidate.executorName}`);
      setPreview(null);
      setNote("");
      await onRefresh();
    } catch (error) {
      notify(error instanceof Error ? error.message : "路由派单失败", "error");
    } finally {
      setBusy(false);
    }
  };
  const winner = preview?.candidates.find((item) => item.eligible) ?? null;
  return (
    <div className="agw-view">
      <header className="agw-view-head">
        <div>
          <h1 className="agw-view-title">智能调度</h1>
          <p className="agw-view-sub">
            按公司授权的任务类型、在线状态、质量、预算、并发和可解释成本选择执行器。豆包等工具沿用同一执行器协议。
          </p>
        </div>
      </header>
      <Panel
        title="路由试算与派单"
        description="先试算再派单；任务仍关联原生工单，实际成本只认执行器自报或明确的公司预估值。"
      >
        <div className="agw-form-row">
          <Field label="原生工单">
            <Select value={selectedTicket} onChange={(event) => setTicketId(event.target.value)}>
              <option value="">选择未关闭且未派单的工单</option>
              {openTickets.map((ticket) => (
                <option key={ticket.ticketId} value={ticket.ticketId}>
                  {ticket.ticketId} · {ticket.title}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="所需任务类型 / 能力" hint="逗号分隔；必须同时由工具声明和公司授权">
            <Input value={capabilities} onChange={(event) => setCapabilities(event.target.value)} placeholder="coding, testing" />
          </Field>
          <Field label="派单备注">
            <Input value={note} onChange={(event) => setNote(event.target.value)} placeholder="范围、验收或停止条件" />
          </Field>
        </div>
        <div className="agw-row-actions">
          <Button type="button" variant="secondary" disabled={busy || !capabilities.trim()} onClick={() => void runPreview()}>
            试算路由
          </Button>
          <Button variant="primary" type="button" disabled={busy || !selectedTicket || !winner} onClick={() => void assign()}>
            按首选派单
          </Button>
        </div>
        {preview && (
          <div className="agw-routing-results">
            {preview.globalBlockers.map((blocker) => (
              <p className="agw-banner" key={blocker}>{blocker}</p>
            ))}
            {preview.candidates.map((candidate) => (
              <div className="agw-routing-row" key={candidate.executorId}>
                <div>
                  <strong>{candidate.executorName}</strong>
                  <div className="agw-hint">
                    质量 {candidate.quality ?? "未知"} · 预估成本{" "}
                    {candidate.estimatedCostUsd === null ? "未知" : money(candidate.estimatedCostUsd)} · 今日已报{" "}
                    {money(candidate.spentTodayUsd)} / {candidate.budgetUsdPerDay || "不限"} · 并发{" "}
                    {candidate.inFlight}/{candidate.concurrencyLimit}
                  </div>
                </div>
                {candidate.eligible ? (
                  <Tag tone="success">可路由 · 分数 {candidate.score}</Tag>
                ) : (
                  <Tag tone="danger">{candidate.blockers.join("；")}</Tag>
                )}
              </div>
            ))}
          </div>
        )}
      </Panel>
      <Panel title="公司授权、预算与熔断" description="自报能力只说明工具能做什么；公司授权决定它可以接什么。">
        {executors.length === 0 ? (
          <Empty title="还没有执行器" description="接入 WorkBuddy、Codex 或豆包适配器后再配置策略。" />
        ) : (
          <div className="agw-policy-list">
            {executors.map((executor) => (
              <PolicyEditor key={executor.id} executor={executor} onRefresh={onRefresh} notify={notify} />
            ))}
          </div>
        )}
      </Panel>
    </div>
  );
}
