/** Deterministic, inspectable executor routing. No model or hidden price is used here. */
import type { Assignment, Executor } from "./types.js";

interface RoutingStats {
  quality: number | null;
  totalCostUsd: number;
  reportedCostLines: number;
  decided: number;
}

export interface RoutingSubject {
  executor: Executor;
  stats: RoutingStats;
  online: boolean;
  inFlight: number;
  concurrencyLimit: number;
  spentTodayUsd: number;
  circuitOpenUntil: string | null;
}

export interface RouteCandidate {
  executorId: string;
  executorName: string;
  kind: string;
  eligible: boolean;
  blockers: string[];
  requiredCapabilities: string[];
  authorizedCapabilities: string[];
  quality: number | null;
  estimatedCostUsd: number | null;
  observedCostUsd: number | null;
  spentTodayUsd: number;
  budgetUsdPerDay: number;
  concurrencyLimit: number;
  inFlight: number;
  online: boolean;
  circuitOpenUntil: string | null;
  score: number | null;
}

const norm = (value: string): string => value.trim().toLocaleLowerCase();
const unique = (values: string[]): string[] => [...new Set(values.map(norm).filter(Boolean))];
const round = (value: number, digits = 2): number => Number(value.toFixed(digits));

export function circuitBreaker(
  assignments: Assignment[],
  executorId: string,
  threshold: number,
  cooldownMinutes: number,
  now = Date.now(),
): { open: boolean; streak: number; openUntil: string | null } {
  if (threshold <= 0) return { open: false, streak: 0, openUntil: null };
  const decided = assignments
    .filter(
      (item) =>
        item.executorId === executorId &&
        (item.status === "accepted" || item.status === "failed" || item.status === "expired"),
    )
    .slice()
    .sort((left, right) => left.updatedAt.localeCompare(right.updatedAt));
  let streak = 0;
  let lastFailureAt = 0;
  for (const item of decided) {
    if (item.status === "accepted") {
      streak = 0;
      continue;
    }
    streak += 1;
    lastFailureAt = Date.parse(item.updatedAt);
  }
  const until = lastFailureAt + Math.max(1, cooldownMinutes) * 60_000;
  const open = streak >= threshold && Number.isFinite(until) && now < until;
  return {
    open,
    streak,
    openUntil: open ? new Date(until).toISOString() : null,
  };
}

export function routeCandidates(subjects: RoutingSubject[], requiredRaw: string[]): RouteCandidate[] {
  const required = unique(requiredRaw);
  const rows = subjects.map((subject) => {
    const { executor, stats } = subject;
    const authorized = unique(executor.policy.taskTypes);
    const declared = unique(executor.capabilities);
    const effective = authorized.filter((item) => declared.includes(item));
    const blockers: string[] = [];
    if (required.length === 0) blockers.push("请填写任务类型或要求能力");
    if (executor.status !== "active") blockers.push("执行器未授权");
    if (!subject.online) blockers.push("执行器离线");
    for (const capability of required) {
      if (!effective.includes(capability)) {
        blockers.push(`未获授权或未声明能力 ${capability}`);
      }
    }
    const concurrencyLimit = Math.max(1, subject.concurrencyLimit);
    if (subject.inFlight >= concurrencyLimit) blockers.push("并发名额已满");
    if (
      executor.policy.budgetUsdPerDay > 0 &&
      subject.spentTodayUsd >= executor.policy.budgetUsdPerDay
    ) {
      blockers.push("今日预算已用完");
    }
    if (subject.circuitOpenUntil && Date.parse(subject.circuitOpenUntil) > Date.now()) {
      blockers.push(`熔断冷却至 ${subject.circuitOpenUntil}`);
    }
    const reported = stats.reportedCostLines;
    const observed =
      reported > 0 && stats.totalCostUsd > 0
        ? round(stats.totalCostUsd / reported, 4)
        : reported > 0
          ? 0
          : null;
    const cost = executor.policy.estimatedCostUsd ?? observed;
    return {
      subject,
      authorized,
      effective,
      blockers,
      cost,
      observed,
      concurrencyLimit,
    };
  });
  const eligibleCosts = rows
    .filter((row) => row.blockers.length === 0 && row.cost !== null)
    .map((row) => row.cost as number);
  const minCost = eligibleCosts.length > 0 ? Math.min(...eligibleCosts) : 0;
  const maxCost = eligibleCosts.length > 0 ? Math.max(...eligibleCosts) : 0;
  return rows
    .map(({ subject, authorized, effective, blockers, cost, observed, concurrencyLimit }) => {
      const candidate: RouteCandidate = {
        executorId: subject.executor.id,
        executorName: subject.executor.name,
        kind: subject.executor.kind,
        eligible: blockers.length === 0,
        blockers,
        requiredCapabilities: required,
        authorizedCapabilities: effective,
        quality: subject.stats.quality,
        estimatedCostUsd: subject.executor.policy.estimatedCostUsd,
        observedCostUsd: observed,
        spentTodayUsd: round(subject.spentTodayUsd, 4),
        budgetUsdPerDay: subject.executor.policy.budgetUsdPerDay,
        concurrencyLimit,
        inFlight: subject.inFlight,
        online: subject.online,
        circuitOpenUntil: subject.circuitOpenUntil,
        score: null,
      };
      if (blockers.length > 0) return candidate;
      const quality = subject.stats.quality ?? 60;
      const capacity = Math.max(
        0,
        1 - subject.inFlight / Math.max(1, candidate.concurrencyLimit),
      );
      const sample = Math.min(1, subject.stats.decided / 5);
      let costScore = 10;
      if (eligibleCosts.length > 0 && cost !== null) {
        costScore =
          maxCost === minCost ? 20 : 20 * ((maxCost - cost) / Math.max(0.0001, maxCost - minCost));
      }
      candidate.score = round(quality * 0.55 + capacity * 15 + sample * 10 + costScore, 1);
      return candidate;
    })
    .sort((left, right) => {
      if (left.eligible !== right.eligible) return left.eligible ? -1 : 1;
      if ((right.score ?? -1) !== (left.score ?? -1)) return (right.score ?? -1) - (left.score ?? -1);
      const leftCost = left.estimatedCostUsd ?? left.observedCostUsd ?? Number.POSITIVE_INFINITY;
      const rightCost = right.estimatedCostUsd ?? right.observedCostUsd ?? Number.POSITIVE_INFINITY;
      if (leftCost !== rightCost) return leftCost - rightCost;
      return left.executorId.localeCompare(right.executorId);
    });
}
