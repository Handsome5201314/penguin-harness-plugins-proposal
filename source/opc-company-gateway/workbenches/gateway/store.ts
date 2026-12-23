/**
 * The gateway's own document — executors, enrollments, assignments, runs, audit — and every
 * rule that changes it.
 *
 * Two callers share one instance: the console (the workbench's own API, reachable by Project
 * members) and the loopback listener the external executors speak to. Every mutation runs under
 * one lock and is written once with `host.setState`, so a claim really is atomic even when two
 * executors arrive in the same millisecond.
 *
 * Native tickets are never written here. The store reads them (see `tickets.ts`) and keeps the
 * mapping; the organization's own API remains the only way a ticket changes.
 */
import { createHash, randomBytes } from "node:crypto";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import type {
  ActivityRun,
  ActivityStatus,
  ApprovalRecord,
  Assignment,
  AssignmentReview,
  BusinessGoal,
  BusinessOutcome,
  Collaboration,
  AssignmentStatus,
  AuditKind,
  BillingGroup,
  BillingLine,
  BillingReport,
  BillingTotals,
  EventType,
  Executor,
  ExecutorKind,
  ExecutorPolicy,
  ExecutorRuntime,
  ExecutorStatus,
  GatewayDoc,
  GatewayEvent,
  IngressScope,
  IngressToken,
  IngressTokenView,
  LaunchRequest,
  NativeTicket,
  ReviewStatus,
  Retrospective,
  RoutingDecision,
  Run,
  RunMode,
  RunStatus,
  Settings,
  Usage,
} from "./types.js";
import { ACTIVITY_STATUS_LABELS, ACTIVITY_STATUSES, EXECUTOR_KINDS, EMPTY_USAGE, INGRESS_SCOPES, RUN_MODES, RUN_MODE_LABELS } from "./types.js";
import { orgDirFor, projectDirFromDataDir, readTickets } from "./tickets.js";
import type { TicketReadResult } from "./tickets.js";
import { readProjectPlan } from "./project-plan.js";
import type { PlanTask, ProjectPlanSnapshot } from "./project-plan.js";
import { circuitBreaker, routeCandidates } from "./routing.js";
import type { RouteCandidate, RoutingSubject } from "./routing.js";

export interface HostLike {
  getState(): unknown;
  setState(doc: unknown): Promise<void>;
  dataPaths(level?: "agent" | "server" | "machine"): {
    dataDir: string;
    cacheDir: string;
    stateDir: string;
  };
  log(message: string): void;
  createSession(opts?: { agentId?: string }): Promise<{ sessionId: string }>;
  run(sessionId: string, items: Array<{ text: string }>): Promise<{ sessionId: string; queued: boolean }>;
}

export class GatewayError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    readonly messageZh: string,
    readonly hint?: string,
  ) {
    super(code);
  }
}

export const DEFAULT_SETTINGS: Settings = {
  projectId: "default_project",
  orgId: "co_ai_opc",
  ticketRoot: "",
  heartbeatSeconds: 60,
  offlineAfterSeconds: 180,
  leaseMinutes: 30,
  taskTimeoutMinutes: 120,
  maxConcurrentPerExecutor: 2,
  costCapUsdPerDay: 0,
  workspaceRoots: ["C:\\workspace"],
  port: 7369,
  ceoAgentId: "co_ai_opc_ceo",
  ceoNotifyEnabled: false,
  ceoNotifyThrottleMinutes: 30,
  ceoActivityWakesPerDay: 3,
  emergencyStop: false,
  showcasePublic: false,
  personalPublic: true,
  ward03Public: true,
  octopPublic: true,
  defaultRunMode: "event",
  approvalTimeoutMinutes: 1440,
  eventWaitSeconds: 25,
};

/**
 * Text that must never leave the gateway for an external helper or come back as a result.
 * Keep this pattern in sync with dev/tools/codex-gateway/worker.py.
 */
export const SENSITIVE_TEXT =
  /\b(?:agw|enr|igm|apr|staff)[_-][a-z0-9_-]{10,}|\bsk[_-][a-z0-9_-]{16,}|\b(?:ghp|gho|ghu|ghs|github_pat)_[a-z0-9_]{20,}|\bbearer\s+[a-z0-9._~+/=-]{10,}|-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----|(?:password|passwd|pwd|api[_-]?key|access[_-]?token|refresh[_-]?token|secret[_-]?key|密码|密钥|访问令牌)\s*(?::|=|：|是|为)\s*["']?[^\s"']{6,}|患者(?:姓名|信息|资料|病历|隐私|身份证|手机号)|未成年人(?:姓名|信息|资料|隐私|身份证|手机号|住址)|(?:私人聊天|私聊)原文/iu;

export function containsSensitiveText(value: string): boolean {
  return SENSITIVE_TEXT.test(value);
}

/** What an executor gets before anyone tunes it: event driven, no approval gate, 5-minute pull. */
export const DEFAULT_RUNTIME: ExecutorRuntime = {
  mode: "event",
  eventWaitSeconds: 25,
  pullSeconds: 300,
  resumeSession: true,
  launchAckSeconds: 180,
  approvalRequired: false,
};

export const DEFAULT_EXECUTOR_POLICY: ExecutorPolicy = {
  taskTypes: [],
  budgetUsdPerDay: 0,
  maxConcurrent: 0,
  estimatedCostUsd: null,
  failureThreshold: 0,
  cooldownMinutes: 30,
};

const ASSIGNMENT_LIVE: readonly AssignmentStatus[] = [
  "starting",
  "claimed",
  "in_progress",
];

const ASSIGNMENT_OPEN: readonly AssignmentStatus[] = [
  "waiting",
  "blocked",
  "pending",
  "starting",
  "claimed",
  "in_progress",
  "awaiting_approval",
  "submitted",
  "rework",
];

const CLAIMABLE: readonly AssignmentStatus[] = ["pending", "starting", "rework", "expired"];

const MAX_AUDIT = 800;
const MAX_RUNS = 600;
const MAX_EVENTS = 400;
const MAX_ACTIVITY = 2000;
const MAX_ACTIVITY_TOOLS = 40;
/** 唤醒 CEO 的消息里带多少字的运行动态摘要：足够读到关键内容，上限 2000 与上报字段一致。 */
const WAKE_ACTIVITY_SUMMARY_LIMIT = 2000;
const MAX_PROGRESS = 30;
const MAX_BEATS = 24;
const TICKET_CACHE_MS = 4_000;
const IDEMPOTENCY_MS = 10 * 60_000;
const APPROVAL_TOKEN_MS = 24 * 60 * 60_000;


export function nowIso(): string {
  return new Date().toISOString();
}

export function newId(prefix: string, bytes = 4): string {
  return `${prefix}_${randomBytes(bytes).toString("hex")}`;
}

export function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function asString(value: unknown, max = 4000): string {
  return typeof value === "string" ? value.slice(0, max) : "";
}

export function asNumber(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

export function asStringArray(value: unknown, maxItems = 24, maxLength = 200): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item): item is string => typeof item === "string")
    .map((item) => item.trim().slice(0, maxLength))
    .filter((item) => item.length > 0)
    .slice(0, maxItems);
}

function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
  const n = asNumber(value, fallback);
  return Math.min(max, Math.max(min, n));
}

function asRunMode(value: unknown, fallback: RunMode): RunMode {
  const raw = asString(value, 20);
  return (RUN_MODES as readonly string[]).includes(raw) ? (raw as RunMode) : fallback;
}

export function normalizeRuntime(raw: unknown, fallbackMode: RunMode = "event"): ExecutorRuntime {
  const item = isRecord(raw) ? raw : {};
  return {
    mode: asRunMode(item.mode, fallbackMode),
    eventWaitSeconds: clampNumber(item.eventWaitSeconds, 0, 55, DEFAULT_RUNTIME.eventWaitSeconds),
    pullSeconds: clampNumber(item.pullSeconds, 30, 3600, DEFAULT_RUNTIME.pullSeconds),
    resumeSession: item.resumeSession === undefined ? DEFAULT_RUNTIME.resumeSession : item.resumeSession === true,
    launchAckSeconds: clampNumber(item.launchAckSeconds, 30, 1800, DEFAULT_RUNTIME.launchAckSeconds),
    approvalRequired: item.approvalRequired === true,
  };
}

export function normalizeExecutorPolicy(raw: unknown): ExecutorPolicy {
  const item = isRecord(raw) ? raw : {};
  return {
    taskTypes: asStringArray(item.taskTypes, 16, 40),
    budgetUsdPerDay: clampNumber(item.budgetUsdPerDay, 0, 1_000_000, 0),
    maxConcurrent: Math.floor(clampNumber(item.maxConcurrent, 0, 100, 0)),
    estimatedCostUsd:
      item.estimatedCostUsd === null || item.estimatedCostUsd === undefined || item.estimatedCostUsd === ""
        ? null
        : clampNumber(item.estimatedCostUsd, 0, 1_000_000, 0),
    failureThreshold: Math.floor(clampNumber(item.failureThreshold, 0, 50, 0)),
    cooldownMinutes: clampNumber(item.cooldownMinutes, 1, 10_080, 30),
  };
}

function normalizeDoc(raw: unknown): GatewayDoc {
  const doc = isRecord(raw) ? raw : {};
  const settingsRaw = isRecord(doc.settings) ? doc.settings : {};
  const settings: Settings = {
    ...DEFAULT_SETTINGS,
    projectId: asString(settingsRaw.projectId, 60) || DEFAULT_SETTINGS.projectId,
    orgId: asString(settingsRaw.orgId, 60) || DEFAULT_SETTINGS.orgId,
    ticketRoot: asString(settingsRaw.ticketRoot, 500),
    heartbeatSeconds: clampNumber(settingsRaw.heartbeatSeconds, 15, 3600, 60),
    offlineAfterSeconds: clampNumber(settingsRaw.offlineAfterSeconds, 30, 86400, 180),
    leaseMinutes: clampNumber(settingsRaw.leaseMinutes, 1, 1440, 30),
    taskTimeoutMinutes: clampNumber(settingsRaw.taskTimeoutMinutes, 5, 43200, 120),
    maxConcurrentPerExecutor: clampNumber(settingsRaw.maxConcurrentPerExecutor, 1, 20, 2),
    costCapUsdPerDay: clampNumber(settingsRaw.costCapUsdPerDay, 0, 1000, 0),
    workspaceRoots: asStringArray(settingsRaw.workspaceRoots, 12, 400),
    port: clampNumber(settingsRaw.port, 1024, 65535, 7369),
    ceoAgentId: asString(settingsRaw.ceoAgentId, 60) || DEFAULT_SETTINGS.ceoAgentId,
    ceoNotifyEnabled: settingsRaw.ceoNotifyEnabled === true,
    ceoNotifyThrottleMinutes: clampNumber(settingsRaw.ceoNotifyThrottleMinutes, 1, 1440, 30),
    ceoActivityWakesPerDay: clampNumber(settingsRaw.ceoActivityWakesPerDay, 0, 48, 3),
    emergencyStop: settingsRaw.emergencyStop === true,
    showcasePublic: settingsRaw.showcasePublic === true,
    personalPublic: settingsRaw.personalPublic !== false,
    ward03Public: settingsRaw.ward03Public !== false,
    octopPublic: settingsRaw.octopPublic !== false,
    defaultRunMode: asRunMode(settingsRaw.defaultRunMode, "event"),
    approvalTimeoutMinutes: clampNumber(settingsRaw.approvalTimeoutMinutes, 5, 10080, 1440),
    eventWaitSeconds: clampNumber(settingsRaw.eventWaitSeconds, 0, 55, 25),
  };
  if (settings.workspaceRoots.length === 0) settings.workspaceRoots = [...DEFAULT_SETTINGS.workspaceRoots];

  const executors: Executor[] = Array.isArray(doc.executors)
    ? doc.executors.filter(isRecord).map((item) => ({
        id: asString(item.id, 40),
        name: asString(item.name, 60),
        kind: (EXECUTOR_KINDS as readonly string[]).includes(asString(item.kind))
          ? (item.kind as ExecutorKind)
          : "custom",
        device: asString(item.device, 80),
        capabilities: asStringArray(item.capabilities, 16, 40),
        scopes: {
          dirs: asStringArray(isRecord(item.scopes) ? item.scopes.dirs : [], 8, 400),
          tickets: "assigned",
        },
        runtime: normalizeRuntime(item.runtime, settings.defaultRunMode),
        policy: normalizeExecutorPolicy(item.policy),
        status: (["pending", "active", "disabled", "revoked"] as readonly string[]).includes(
          asString(item.status),
        )
          ? (item.status as ExecutorStatus)
          : "pending",
        tokenHash: typeof item.tokenHash === "string" ? item.tokenHash : null,
        tokenHint: typeof item.tokenHint === "string" ? item.tokenHint : null,
        tokenIssuedAt: typeof item.tokenIssuedAt === "string" ? item.tokenIssuedAt : null,
        createdAt: asString(item.createdAt, 40) || nowIso(),
        createdBy: asString(item.createdBy, 80) || "console",
        lastHeartbeatAt: typeof item.lastHeartbeatAt === "string" ? item.lastHeartbeatAt : null,
        lastState: typeof item.lastState === "string" ? item.lastState : null,
        lastVersion: typeof item.lastVersion === "string" ? item.lastVersion : null,
        lastAddress: typeof item.lastAddress === "string" ? item.lastAddress : null,
        beats: asStringArray(item.beats, MAX_BEATS, 40),
        note: asString(item.note, 500),
      }))
    : [];

  // Ingress tokens (the `/mcp` management surface): a separate credential family from
  // executors. A record without a hash can never authenticate, so it is dropped.
  const ingressTokens: IngressToken[] = Array.isArray(doc.ingressTokens)
    ? doc.ingressTokens
        .filter(isRecord)
        .map((item) => ({
          id: asString(item.id, 40),
          name: asString(item.name, 60),
          scope: (INGRESS_SCOPES as readonly string[]).includes(asString(item.scope))
            ? (item.scope as IngressScope)
            : ("read" as IngressScope),
          tokenHash: asString(item.tokenHash, 80),
          tokenHint: asString(item.tokenHint, 12),
          createdAt: asString(item.createdAt, 40) || nowIso(),
          createdBy: asString(item.createdBy, 80) || "console",
          lastUsedAt: typeof item.lastUsedAt === "string" ? item.lastUsedAt : null,
          revokedAt: typeof item.revokedAt === "string" ? item.revokedAt : null,
        }))
        .filter((item) => item.id.length > 0 && item.tokenHash.length > 0)
    : [];

  return {
    version: 1,
    settings,
    executors,
    enrollments: Array.isArray(doc.enrollments)
      ? doc.enrollments.filter(isRecord).map((item) => ({
          id: asString(item.id, 40),
          executorId: asString(item.executorId, 40),
          codeHash: asString(item.codeHash, 80),
          hint: asString(item.hint, 12),
          createdAt: asString(item.createdAt, 40) || nowIso(),
          expiresAt: asString(item.expiresAt, 40) || nowIso(),
          usedAt: typeof item.usedAt === "string" ? item.usedAt : null,
        }))
      : [],
    assignments: Array.isArray(doc.assignments)
      ? doc.assignments.filter(isRecord).map((item) => normalizeAssignment(item))
      : [],
    runs: Array.isArray(doc.runs) ? doc.runs.filter(isRecord).map((item) => normalizeRun(item)) : [],
    activity: Array.isArray(doc.activity)
      ? doc.activity.filter(isRecord).map((item) => normalizeActivity(item))
      : [],
    events: Array.isArray(doc.events)
      ? doc.events.filter(isRecord).map((item) => ({
          seq: Math.max(0, Math.floor(asNumber(item.seq, 0))),
          at: asString(item.at, 40) || nowIso(),
          executorId: asString(item.executorId, 40),
          type: (asString(item.type, 40) || "task.assigned") as EventType,
          assignmentId: asString(item.assignmentId, 40),
          ticketId: asString(item.ticketId, 120),
          version: Math.max(0, Math.floor(asNumber(item.version, 0))),
          status: asString(item.status, 30),
          message: asString(item.message, 300),
        }))
      : [],
    audit: Array.isArray(doc.audit)
      ? doc.audit.filter(isRecord).map((item) => ({
          at: asString(item.at, 40) || nowIso(),
          kind: (asString(item.kind) || "api") as AuditKind,
          actor: asString(item.actor, 80),
          action: asString(item.action, 60),
          target: asString(item.target, 120),
          detail: asString(item.detail, 400),
          ip: asString(item.ip, 60),
        }))
      : [],
    ceoWakes: Array.isArray(doc.ceoWakes)
      ? doc.ceoWakes.filter(isRecord).map((item) => ({
          at: asString(item.at, 40) || nowIso(),
          reason: asString(item.reason, 120),
          sessionId: typeof item.sessionId === "string" ? item.sessionId : null,
          assignmentId: asString(item.assignmentId, 40),
          ...(asString(item.activityId, 64) ? { activityId: asString(item.activityId, 64) } : {}),
          ...(asString(item.goalId, 40) ? { goalId: asString(item.goalId, 40) } : {}),
        }))
      : [],
    ingressTokens,
    businessGoals: Array.isArray(doc.businessGoals)
      ? doc.businessGoals.filter(isRecord).map(normalizeBusinessGoal)
      : [],
    businessOutcomes: Array.isArray(doc.businessOutcomes)
      ? doc.businessOutcomes.filter(isRecord).map(normalizeBusinessOutcome)
      : [],
    retrospectives: Array.isArray(doc.retrospectives)
      ? doc.retrospectives.filter(isRecord).map(normalizeRetrospective)
      : [],
    seq: asNumber(doc.seq, 0),
  };
}

function normalizeUsage(raw: unknown): Usage {
  const usage = isRecord(raw) ? raw : {};
  return {
    minutes: Math.max(0, asNumber(usage.minutes, 0)),
    costUsd: Math.max(0, asNumber(usage.costUsd, 0)),
    tokens: Math.max(0, asNumber(usage.tokens, 0)),
  };
}

/** A bill group's counters start empty; the group itself is the totals record. */
function emptyTotals(): BillingTotals {
  return { lines: 0, minutes: 0, costUsd: 0, tokens: 0, unreported: 0, checked: 0, disputed: 0 };
}

function roundUsd(value: number): number {
  return Math.round(value * 10000) / 10000;
}

/** Fold one line into a group's (or the month's) counters. */
function addLine(totals: BillingTotals, line: BillingLine): void {
  totals.lines += 1;
  totals.minutes += line.usage.minutes;
  totals.costUsd += line.usage.costUsd;
  totals.tokens += line.usage.tokens;
  if (!line.usageReported) totals.unreported += 1;
  if (line.review?.status === "checked") totals.checked += 1;
  if (line.review?.status === "disputed") totals.disputed += 1;
}

function normalizeLaunch(raw: unknown): LaunchRequest | null {
  if (!isRecord(raw)) return null;
  return {
    id: asString(raw.id, 40) || newId("lnc", 3),
    at: asString(raw.at, 40) || nowIso(),
    by: asString(raw.by, 80) || "console",
    trigger: (["event", "manual", "schedule", "resume"] as readonly string[]).includes(asString(raw.trigger))
      ? (raw.trigger as LaunchRequest["trigger"])
      : "event",
    ackBy: asString(raw.ackBy, 40) || nowIso(),
    sessionId: typeof raw.sessionId === "string" ? raw.sessionId : null,
  };
}

function normalizeApproval(raw: unknown): ApprovalRecord | null {
  if (!isRecord(raw)) return null;
  const grantedAt = typeof raw.grantedAt === "string" ? raw.grantedAt : null;
  return {
    requestedAt: asString(raw.requestedAt, 40) || nowIso(),
    reason: asString(raw.reason, 4000),
    summary: asString(raw.summary, 4000),
    deadlineAt: asString(raw.deadlineAt, 40) || nowIso(),
    grantedAt,
    grantedBy: typeof raw.grantedBy === "string" ? raw.grantedBy : null,
    note: asString(raw.note, 4000),
    tokenHash: typeof raw.tokenHash === "string" ? raw.tokenHash : null,
    tokenHint: typeof raw.tokenHint === "string" ? raw.tokenHint : null,
  };
}

function sameText(a:string,b:string):boolean {
  return a.trim().replace(/\r\n/g,"\n")===b.trim().replace(/\r\n/g,"\n");
}
function normalizeCollaboration(raw:unknown): Collaboration | undefined {
  if (!isRecord(raw) || !/^assist-[a-p]{12}$/.test(asString(raw.key))) return undefined;
  return {key:asString(raw.key), goal:asString(raw.goal,2000), criteria:asString(raw.criteria,1600),
    checkpoint:asString(raw.checkpoint,3000), childId:asString(raw.childId,40)||null,
    target:asString(raw.target,40)||null, reservedUntil:asNumber(raw.reservedUntil,0),
    outcome:asString(raw.outcome,6000)||null,usage:normalizeUsage(raw.usage)};
}

function normalizeRoutingDecision(raw: unknown): RoutingDecision | undefined {
  if (!isRecord(raw)) return undefined;
  return {
    requiredCapabilities: asStringArray(raw.requiredCapabilities, 16, 40),
    score: clampNumber(raw.score, 0, 100, 0),
    summary: asString(raw.summary, 500),
    at: asString(raw.at, 40) || nowIso(),
  };
}

function normalizeBusinessGoal(item: Record<string, unknown>): BusinessGoal {
  const statuses: readonly BusinessGoal["status"][] = [
    "open",
    "planning",
    "active",
    "blocked",
    "done",
    "cancelled",
  ];
  const status = asString(item.status) as BusinessGoal["status"];
  return {
    id: asString(item.id, 40),
    title: asString(item.title, 160),
    objective: asString(item.objective, 4000),
    successMeasure: asString(item.successMeasure, 2000),
    budgetLimit: clampNumber(item.budgetLimit, 0, 1_000_000_000, 0),
    currency: asString(item.currency) === "USD" ? "USD" : "CNY",
    status: statuses.includes(status) ? status : "open",
    projectId: asString(item.projectId, 40) || null,
    createdBy: asString(item.createdBy, 80) || "console",
    createdAt: asString(item.createdAt, 40) || nowIso(),
    updatedAt: asString(item.updatedAt, 40) || nowIso(),
    lastPlanningAt: asString(item.lastPlanningAt, 40) || null,
    planningCount: Math.max(0, Math.floor(asNumber(item.planningCount, 0))),
  };
}

function normalizeBusinessOutcome(item: Record<string, unknown>): BusinessOutcome {
  return {
    id: asString(item.id, 40),
    goalId: asString(item.goalId, 40),
    kind: asString(item.kind) === "saving" ? "saving" : "revenue",
    amount: clampNumber(item.amount, 0, 1_000_000_000_000, 0),
    currency: asString(item.currency) === "USD" ? "USD" : "CNY",
    evidence: asString(item.evidence, 1000),
    status: asString(item.status) === "confirmed" ? "confirmed" : "estimated",
    occurredAt: asString(item.occurredAt, 40) || nowIso(),
    recordedAt: asString(item.recordedAt, 40) || nowIso(),
    recordedBy: asString(item.recordedBy, 80) || "console",
  };
}

function normalizeRetrospective(item: Record<string, unknown>): Retrospective {
  return {
    id: asString(item.id, 40),
    goalId: asString(item.goalId, 40),
    summary: asString(item.summary, 4000),
    successes: asStringArray(item.successes, 20, 1000),
    problems: asStringArray(item.problems, 20, 1000),
    nextActions: asStringArray(item.nextActions, 20, 1000),
    at: asString(item.at, 40) || nowIso(),
    by: asString(item.by, 80) || "console",
  };
}

function normalizeAssignment(item: Record<string, unknown>): Assignment {
  const rawResult = isRecord(item.result) ? item.result : null;
  const rawUsage = rawResult === null ? null : normalizeUsage(rawResult.usage);
  const routing = normalizeRoutingDecision(item.routing);
  const result =
    rawResult === null || rawUsage === null
      ? null
      : {
          summary: asString(rawResult.summary, 20000),
          artifacts: Array.isArray(rawResult.artifacts)
            ? rawResult.artifacts.filter(isRecord).map((a) => ({
                path: asString(a.path, 600),
                note: asString(a.note, 300),
              }))
            : [],
          links: asStringArray(rawResult.links, 12, 600),
          usage: rawUsage,
          // Records written before the flag existed are read back from what they carry: a
          // submission whose numbers are all zero simply has no self-report to show.
          usageReported:
            rawResult.usageReported === true ||
            rawUsage.minutes > 0 ||
            rawUsage.costUsd > 0 ||
            rawUsage.tokens > 0,
          submittedAt: asString(rawResult.submittedAt, 40) || nowIso(),
        };
  return {
    id: asString(item.id, 40),
    ticketId: asString(item.ticketId, 120),
    executorId: asString(item.executorId, 40),
    title: asString(item.title, 300),
    priority: asString(item.priority, 4) || "P2",
    createdBy: asString(item.createdBy, 80) || "console",
    createdAt: asString(item.createdAt, 40) || nowIso(),
    updatedAt: asString(item.updatedAt, 40) || nowIso(),
    status: (asString(item.status) || "pending") as AssignmentStatus,
    helperId: asString(item.helperId, 40) || undefined,
    parentAssignmentId: asString(item.parentAssignmentId, 40) || undefined,
    collaboration: normalizeCollaboration(item.collaboration),
    ...(Array.isArray(item.dependencies)
      ? { dependencies: asStringArray(item.dependencies, 80, 120) }
      : {}),
    ...(routing ? { routing } : {}),
    version: Math.max(1, Math.floor(asNumber(item.version, 1))),
    attempt: Math.max(0, Math.floor(asNumber(item.attempt, 0))),
    leaseUntil: typeof item.leaseUntil === "string" ? item.leaseUntil : null,
    expiresAt: typeof item.expiresAt === "string" ? item.expiresAt : null,
    claimedAt: typeof item.claimedAt === "string" ? item.claimedAt : null,
    submittedAt: typeof item.submittedAt === "string" ? item.submittedAt : null,
    currentRunId: typeof item.currentRunId === "string" ? item.currentRunId : null,
    lastRunId: typeof item.lastRunId === "string" ? item.lastRunId : null,
    launch: normalizeLaunch(item.launch),
    approval: normalizeApproval(item.approval),
    lastExternalSessionId:
      typeof item.lastExternalSessionId === "string" ? item.lastExternalSessionId : null,
    progress: Array.isArray(item.progress)
      ? item.progress.filter(isRecord).map((p) => ({
          at: asString(p.at, 40) || nowIso(),
          text: asString(p.text, 4000),
          ...(typeof p.percent === "number" ? { percent: Math.min(100, Math.max(0, p.percent)) } : {}),
        }))
      : [],
    result,
    review: isRecord(item.review)
      ? {
          status: (asString(item.review.status) === "disputed" ? "disputed" : "checked") as
            | "checked"
            | "disputed",
          at: asString(item.review.at, 40) || nowIso(),
          by: asString(item.review.by, 80) || "console",
          note: asString(item.review.note, 2000),
        }
      : null,
    feedback: Array.isArray(item.feedback)
      ? item.feedback.filter(isRecord).map((f) => ({
          at: asString(f.at, 40) || nowIso(),
          by: asString(f.by, 80),
          decision: (asString(f.decision) || "accept") as "accept" | "rework" | "fail",
          note: asString(f.note, 4000),
        }))
      : [],
    failure: isRecord(item.failure)
      ? {
          at: asString(item.failure.at, 40) || nowIso(),
          reason: asString(item.failure.reason, 2000),
        }
      : null,
    note: asString(item.note, 1000),
  };
}

function normalizeRun(item: Record<string, unknown>): Run {
  const status = asString(item.status) || "running";
  return {
    id: asString(item.id, 40),
    assignmentId: asString(item.assignmentId, 40),
    executorId: asString(item.executorId, 40),
    startedAt: asString(item.startedAt, 40) || nowIso(),
    endedAt: typeof item.endedAt === "string" ? item.endedAt : null,
    status: ((["starting", "running", "awaiting_approval", "completed", "failed"] as readonly string[]).includes(
      status,
    )
      ? status
      : "running") as RunStatus,
    usage: normalizeUsage(item.usage),
    lastSeenAt: asString(item.lastSeenAt, 40) || nowIso(),
    externalSessionId: typeof item.externalSessionId === "string" ? item.externalSessionId : null,
    externalSessionAt: typeof item.externalSessionAt === "string" ? item.externalSessionAt : null,
    resumedFromSessionId:
      typeof item.resumedFromSessionId === "string" ? item.resumedFromSessionId : null,
    trigger: asString(item.trigger, 20) || "schedule",
  };
}

function normalizeActivity(item: Record<string, unknown>): ActivityRun {
  const status = asString(item.status) || "succeeded";
  const toolCalls = Array.isArray(item.toolCalls)
    ? item.toolCalls
        .filter(isRecord)
        .map((call) => ({ name: asString(call.name, 80), detail: asString(call.detail, 200) }))
        .filter((call) => call.name.length > 0)
        .slice(0, MAX_ACTIVITY_TOOLS)
    : [];
  return {
    id: asString(item.id, 64),
    executorId: asString(item.executorId, 40),
    sessionKey: asString(item.sessionKey, 80),
    startedAt: asString(item.startedAt, 40) || nowIso(),
    endedAt: asString(item.endedAt, 40) || nowIso(),
    status: (ACTIVITY_STATUSES as readonly string[]).includes(status) ? (status as ActivityStatus) : "succeeded",
    model: asString(item.model, 80),
    usage: normalizeUsage(item.usage),
    toolCalls,
    toolCallCount: Math.max(toolCalls.length, Math.floor(asNumber(item.toolCallCount, toolCalls.length))),
    permissionDenials: Math.max(0, Math.floor(asNumber(item.permissionDenials, 0))),
    summary: asString(item.summary, 2000),
    error: typeof item.error === "string" && item.error.length > 0 ? asString(item.error, 2000) : null,
    ...(typeof item.meaningful === "boolean" ? { meaningful: item.meaningful } : {}),
  };
}

export interface ActivityInput {
  id: string;
  sessionKey: string;
  startedAt: string;
  endedAt: string;
  status: ActivityStatus;
  model: string;
  usage: Usage;
  toolCalls: Array<{ name: string; detail: string }>;
  toolCallCount: number;
  permissionDenials: number;
  summary: string;
  error: string | null;
  meaningful?: boolean;
}

export interface ExecutorStats {
  assigned: number;
  pending: number;
  starting: number;
  inFlight: number;
  awaitingApproval: number;
  submitted: number;
  accepted: number;
  failed: number;
  cancelled: number;
  expired: number;
  decided: number;
  successRate: number | null;
  reworkCount: number;
  quality: number | null;
  avgMinutes: number | null;
  totalCostUsd: number;
  totalTokens: number;
  reportedCostLines: number;
  lastActivityAt: string | null;
}

export interface RegisterInput {
  code: string;
  device: string;
  capabilities: string[];
  version: string;
}

export class GatewayStore {
  company?:import("./company.js").Company;
  work?:import("./work.js").WorkLog;
  plans?:import("./plans.js").ProjectPlans;
  inbox?:import("./inbox.js").Inbox;
  office?:import("./office.js").Office;
  mac?:import("./mac-link.js").MacLink;
  tunnels?:import("./tunnels.js").Tunnels;
  channels?:import("./channels.js").ModelChannels;
 sandbox?:import("./sandbox.js").SandboxPlatform;
  site?:import("./site.js").PersonalSite;
  collab?:import("./collab.js").Collab;
  readonly doc: GatewayDoc;
  readonly dataDir: string;
  readonly artifactsDir: string;
  private tail: Promise<unknown> = Promise.resolve();
  private ticketsCache: { at: number; result: TicketReadResult } | null = null;
  private idempotency = new Map<string, { at: number; status: number; body: unknown }>();
  /** Long-poll waiters: every emitted event wakes them, and each re-reads the queue itself. */
  private waiters = new Set<() => void>();
  /**
   * The plain text of an issued approval token, kept in memory only. The document holds just its
   * hash, so a restart forgets the token — a person can grant again, nothing is lost.
   */
  private approvalTokens = new Map<string, { token: string; version: number; at: number }>();

  constructor(private readonly host: HostLike) {
    this.doc = normalizeDoc(host.getState());
    this.dataDir = host.dataPaths("agent").dataDir;
    this.artifactsDir = path.join(this.dataDir, "artifacts");
  }

  /** Server logs, tagged so a gateway line is recognisable in the harness log. */
  log(message: string): void {
    this.host.log(message);
  }

  async init(): Promise<void> {
    await mkdir(this.artifactsDir, { recursive: true }).catch((err: unknown) => {
      this.host.log(`[agent-gateway] cannot create ${this.artifactsDir}: ${String(err)}`);
    });
  }

  /** Serialises every read-modify-write of the document. */
  withLock<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.tail.then(fn, fn);
    this.tail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  async commit(): Promise<void> {
    this.trim();
    await this.host.setState(this.doc);
  }

  private trim(): void {
    if (this.doc.audit.length > MAX_AUDIT) this.doc.audit.splice(0, this.doc.audit.length - MAX_AUDIT);
    if (this.doc.runs.length > MAX_RUNS) this.doc.runs.splice(0, this.doc.runs.length - MAX_RUNS);
    if (this.doc.activity.length > MAX_ACTIVITY) {
      this.doc.activity.splice(0, this.doc.activity.length - MAX_ACTIVITY);
    }
    if (this.doc.events.length > MAX_EVENTS) {
      this.doc.events.splice(0, this.doc.events.length - MAX_EVENTS);
    }
    const cutoff = Date.now() - 24 * 60 * 60 * 1000;
    this.doc.enrollments = this.doc.enrollments.filter(
      (item) => item.usedAt !== null || Date.parse(item.expiresAt) > cutoff,
    );
  }

  // ----------------------------------------------------------------- events

  /** Appends one event for one executor and wakes every long-poll waiter. Caller commits. */
  emit(event: {
    executorId: string;
    type: EventType;
    assignment: Assignment;
    message: string;
  }): GatewayEvent {
    this.doc.seq += 1;
    const entry: GatewayEvent = {
      seq: this.doc.seq,
      at: nowIso(),
      executorId: event.executorId,
      type: event.type,
      assignmentId: event.assignment.id,
      ticketId: event.assignment.ticketId,
      version: event.assignment.version,
      status: event.assignment.status,
      message: event.message,
    };
    this.doc.events.push(entry);
    if (this.doc.events.length > MAX_EVENTS) {
      this.doc.events.splice(0, this.doc.events.length - MAX_EVENTS);
    }
    for (const wake of [...this.waiters]) wake();
    return entry;
  }

  eventCursor(): number {
    return this.doc.seq;
  }

  eventsSince(cursor: number, executorId: string | null): GatewayEvent[] {
    return this.doc.events.filter(
      (item) => item.seq > cursor && (executorId === null || item.executorId === executorId),
    );
  }

  /**
   * Holds the caller until an event beyond `cursor` exists for this executor, or `waitMs` runs
   * out. This is the long half of `GET /v1/events`: one idle connection, no polling loop, and
   * the answer is the same shape whether an event arrived or the wait expired.
   */
  async waitForEvents(
    cursor: number,
    executorId: string | null,
    waitMs: number,
  ): Promise<GatewayEvent[]> {
    const immediate = this.eventsSince(cursor, executorId);
    if (immediate.length > 0 || waitMs <= 0) return immediate;
    return new Promise<GatewayEvent[]>((resolve) => {
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | null = null;
      const finish = (): void => {
        if (settled) return;
        settled = true;
        if (timer !== null) clearTimeout(timer);
        this.waiters.delete(check);
        resolve(this.eventsSince(cursor, executorId));
      };
      const check = (): void => finish();
      this.waiters.add(check);
      timer = setTimeout(finish, Math.min(waitMs, 60_000));
      // An event may have landed between the read above and the subscription: look once more.
      if (this.eventsSince(cursor, executorId).length > 0) finish();
    });
  }

  /**
   * The workbench's own heartbeat: lease and task timeouts, launch acknowledgements, approval
   * windows and run reconciliation. Runs on load, on a timer, and before every heartbeat or
   * long-poll, so recovery does not depend on an executor remembering to call.
   */
  async tick(
    actor = "gateway",
  ): Promise<{
    changed: boolean;
    swept: boolean;
    reconciled: number;
    dependenciesReleased: number;
  }> {
    return this.withLock(async () => {
      const swept = this.sweep();
      const reconciled = this.reconcileRuns();
      const dependenciesReleased = await this.releaseDependencyReady(await this.projectPlan());
      const changed = swept || reconciled > 0 || dependenciesReleased > 0;
      if (changed) await this.commit();
      if (reconciled > 0) {
        this.audit({
          kind: "assignment",
          actor,
          action: "runs.reconciled",
          target: "runs",
          detail: `${reconciled} 条执行记录与任务状态不一致，已按任务状态结束`,
        });
        await this.commit();
      }
      return { changed, swept, reconciled, dependenciesReleased };
    });
  }

  /** A run that no longer belongs to its assignment's current run is ended, not left running. */
  private reconcileRuns(): number {
    let count = 0;
    for (const run of this.doc.runs) {
      if (run.status === "completed" || run.status === "failed") continue;
      const assignment = this.doc.assignments.find((item) => item.id === run.assignmentId);
      const isCurrent = assignment !== undefined && assignment.currentRunId === run.id;
      if (isCurrent && !["starting", "claimed", "in_progress", "awaiting_approval"].includes(assignment.status)) {
        // e.g. a submitted assignment whose run was never closed.
        run.endedAt = nowIso();
        run.status = "failed";
        run.lastSeenAt = nowIso();
        count += 1;
        continue;
      }
      if (!isCurrent) {
        run.endedAt = run.endedAt ?? nowIso();
        run.status = "failed";
        count += 1;
      }
    }
    return count;
  }

  audit(entry: {
    kind: AuditKind;
    actor: string;
    action: string;
    target?: string;
    detail?: string;
    ip?: string;
  }): void {
    this.doc.audit.push({
      at: nowIso(),
      kind: entry.kind,
      actor: entry.actor,
      action: entry.action,
      target: entry.target ?? "",
      detail: entry.detail ?? "",
      ip: entry.ip ?? "",
    });
    if (this.doc.audit.length > MAX_AUDIT) this.doc.audit.splice(0, this.doc.audit.length - MAX_AUDIT);
  }

  // ---------------------------------------------------------------- tickets

  orgDir(): string | null {
    const override = this.doc.settings.ticketRoot.trim();
    if (override) return override;
    const projectDir = projectDirFromDataDir(this.dataDir);
    if (!projectDir) return null;
    return orgDirFor(projectDir, this.doc.settings.orgId);
  }

  async tickets(force = false): Promise<TicketReadResult> {
    const cached = this.ticketsCache;
    if (!force && cached && Date.now() - cached.at < TICKET_CACHE_MS) return cached.result;
    const result = await readTickets(this.orgDir());
    this.ticketsCache = { at: Date.now(), result };
    return result;
  }

  async ticket(ticketId: string): Promise<NativeTicket | null> {
    const { tickets } = await this.tickets();
    return tickets.find((item) => item.ticketId === ticketId) ?? null;
  }

  projectPlan(): Promise<ProjectPlanSnapshot> {
    return readProjectPlan(this.dataDir);
  }

  /**
   * Releases work whose Finish-to-Start prerequisites are complete. Dependencies come from the
   * project center's plan; completion comes from the native tickets. Neither is duplicated here.
   */
  private hasHistory(row: Assignment): boolean {
    return Boolean(row.claimedAt && row.submittedAt &&
      Date.parse(row.claimedAt) <= Date.parse(row.submittedAt));
  }

  private prerequisites(plan: ProjectPlanSnapshot, row: Pick<Assignment, "ticketId" | "dependencies" | "parentAssignmentId">,
    tickets: NativeTicket[]): string[] | null {
    if (row.parentAssignmentId) return [];
    const entries = plan.tasks.filter(t => t.ticketId === row.ticketId);
    if (plan.error || entries.length > 1 || (!entries.length && row.dependencies?.length)) return null;
    const deps = entries[0]?.dependencies ?? [];
    if (deps.some(id => {
      const matches = tickets.filter(t => t.ticketId === id);
      return id === row.ticketId || matches.length !== 1 || matches[0].status !== "done";
    })) return null;
    return deps;
  }

  private async releaseDependencyReady(plan: ProjectPlanSnapshot): Promise<number> {
    if (!plan.available || this.doc.settings.emergencyStop || this.costCapReached() ||
        !this.doc.assignments.some(a => a.status === "blocked")) return 0;
    const native = await this.tickets(true);
    let released = 0;
    for (const assignment of this.doc.assignments) {
      if (assignment.status !== "blocked") continue;
      const current = this.prerequisites(plan, assignment, native.tickets);
      const own = native.tickets.filter(t => t.ticketId === assignment.ticketId);
      if (!current || own.length !== 1 || ["done","cancelled","rejected"].includes(own[0].status)) continue;
      assignment.dependencies = current;
      const executor = this.findExecutor(assignment.executorId);
      if (!executor || executor.status !== "active") continue;
      const mode = executor.runtime.mode;
      const autoLaunch = mode === "event" || mode === "session-resume";
      const now = nowIso();
      assignment.status = autoLaunch ? "starting" : "pending";
      assignment.version += 1;
      assignment.updatedAt = now;
      assignment.expiresAt = new Date(
        Date.now() + this.doc.settings.taskTimeoutMinutes * 60_000,
      ).toISOString();
      if (autoLaunch) {
        assignment.launch = {
          id: newId("lnc", 3),
          at: now,
          by: "gateway:dependencies",
          trigger: "event",
          ackBy: new Date(Date.now() + executor.runtime.launchAckSeconds * 1000).toISOString(),
          sessionId: null,
        };
        this.emit({
          executorId: executor.id,
          type: "task.assigned",
          assignment,
          message: `前置工单已完成，自动唤醒：${assignment.ticketId}`,
        });
      }
      this.audit({
        kind: "routing",
        actor: "gateway",
        action: "assignment.dependencies_ready",
        target: assignment.id,
        detail: `${assignment.ticketId} 的前置 ${current.join("、") || "（计划已移除）"} 已完成`,
      });
      released += 1;
    }
    return released;
  }

  // -------------------------------------------------------------- executors

  findExecutor(id: string): Executor | undefined {
    return this.doc.executors.find((item) => item.id === id);
  }

  requireExecutor(id: string): Executor {
    const executor = this.findExecutor(id);
    if (!executor) throw new GatewayError(404, "executor_not_found", "没有这个执行器。");
    return executor;
  }

  /** True when the executor has checked in inside the offline window. */
  isOnline(executor: Executor): boolean {
    if (!executor.lastHeartbeatAt) return false;
    const age = Date.now() - Date.parse(executor.lastHeartbeatAt);
    return Number.isFinite(age) && age < this.doc.settings.offlineAfterSeconds * 1000;
  }

  executorStats(executorId: string): ExecutorStats {
    const list = this.doc.assignments.filter((item) => item.executorId === executorId);
    const count = (status: AssignmentStatus): number => list.filter((a) => a.status === status).length;
    const accepted = count("accepted");
    const failed = count("failed") + count("expired");
    // A decision is a finished judgement; a rework is still work in progress, so it costs
    // quality but does not count as a failure rate on its own.
    const decided = accepted + failed;
    const reworkCount = list.reduce(
      (sum, a) => sum + a.feedback.filter((f) => f.decision === "rework").length,
      0,
    );
    const runs = this.doc.runs.filter((r) => r.executorId === executorId);
    const durations = runs
      .filter((r) => r.endedAt !== null && r.usage.minutes > 0)
      .map((r) => r.usage.minutes);
    const successRate = decided > 0 ? accepted / decided : null;
    const quality =
      successRate === null
        ? null
        : Math.max(0, Math.min(100, Math.round(successRate * 100 - reworkCount * 8)));
    const cost = list.reduce((sum, a) => sum + (a.result?.usage.costUsd ?? 0), 0);
    const tokens = list.reduce((sum, a) => sum + (a.result?.usage.tokens ?? 0), 0);
    const reportedCostLines = list.filter((item) => item.result?.usageReported === true).length;
    const stamps = list
      .map((a) => a.updatedAt)
      .concat(runs.map((r) => r.lastSeenAt))
      .sort();
    return {
      assigned: list.length,
      pending: count("pending") + count("rework"),
      starting: count("starting"),
      inFlight: count("claimed") + count("in_progress"),
      awaitingApproval: count("awaiting_approval"),
      submitted: count("submitted"),
      accepted,
      failed,
      cancelled: count("cancelled"),
      expired: count("expired"),
      decided,
      successRate,
      reworkCount,
      quality,
      avgMinutes:
        durations.length > 0
          ? Math.round((durations.reduce((a, b) => a + b, 0) / durations.length) * 10) / 10
          : null,
      totalCostUsd: Math.round(cost * 10000) / 10000,
      totalTokens: tokens,
      reportedCostLines,
      lastActivityAt: stamps.length > 0 ? (stamps[stamps.length - 1] as string) : null,
    };
  }

  private validateDirs(dirs: string[]): string[] {
    const roots = this.doc.settings.workspaceRoots.map((root) => path.resolve(root).toLowerCase());
    const out: string[] = [];
    for (const dir of dirs) {
      const resolved = path.resolve(dir);
      const lower = resolved.toLowerCase();
      const inside = roots.some((root) => lower === root || lower.startsWith(`${root}${path.sep}`));
      if (!inside) {
        throw new GatewayError(
          400,
          "dir_out_of_scope",
          `目录不在授权根目录内：${dir}`,
          `允许的根目录：${this.doc.settings.workspaceRoots.join("、")}`,
        );
      }
      out.push(resolved);
    }
    return out;
  }

  async createExecutor(
    input: {
      name: string;
      kind: string;
      device: string;
      capabilities: string[];
      dirs: string[];
      note: string;
      mode?: string;
      runtime?: Record<string, unknown>;
      policy?: unknown;
      actor: string;
    },
    ip: string,
  ): Promise<{ executor: Executor; enrollmentCode: string; expiresAt: string }> {
    return this.withLock(async () => {
      const name = input.name.trim();
      if (name.length === 0) throw new GatewayError(400, "name_required", "执行器名称不能为空。");
      if (this.doc.executors.some((item) => item.name === name)) {
        throw new GatewayError(409, "name_taken", `执行器名称已被占用：${name}`);
      }
      const kind = (EXECUTOR_KINDS as readonly string[]).includes(input.kind)
        ? (input.kind as ExecutorKind)
        : "custom";
      const dirs = this.validateDirs(
        input.dirs.length > 0 ? input.dirs : [...this.doc.settings.workspaceRoots],
      );
      const runtime = normalizeRuntime(
        { ...(input.runtime ?? {}), ...(input.mode ? { mode: input.mode } : {}) },
        this.doc.settings.defaultRunMode,
      );
      const executor: Executor = {
        id: newId("exe", 3),
        name,
        kind,
        device: input.device.trim().slice(0, 80),
        capabilities: input.capabilities.slice(0, 16),
        scopes: { dirs, tickets: "assigned" },
        runtime,
        policy: normalizeExecutorPolicy(input.policy ?? DEFAULT_EXECUTOR_POLICY),
        status: "pending",
        tokenHash: null,
        tokenHint: null,
        tokenIssuedAt: null,
        createdAt: nowIso(),
        createdBy: input.actor,
        lastHeartbeatAt: null,
        lastState: null,
        lastVersion: null,
        lastAddress: null,
        beats: [],
        note: input.note.slice(0, 500),
      };
      this.doc.executors.push(executor);
      const enrollment = this.issueEnrollmentCode(executor.id);
      this.audit({
        kind: "executor",
        actor: input.actor,
        action: "executor.created",
        target: executor.id,
        detail: `${executor.name} · ${executor.kind}`,
        ip,
      });
      await this.commit();
      return { executor, enrollmentCode: enrollment.code, expiresAt: enrollment.expiresAt };
    });
  }

  /** A single-use code the executor trades for its own bearer token. */
  private issueEnrollmentCode(executorId: string): { code: string; expiresAt: string } {
    const code = `enr_${randomBytes(18).toString("hex")}`;
    const expiresAt = new Date(Date.now() + 30 * 60_000).toISOString();
    this.doc.enrollments = this.doc.enrollments.filter(
      (item) => item.executorId !== executorId || item.usedAt !== null,
    );
    this.doc.enrollments.push({
      id: newId("enl", 3),
      executorId,
      codeHash: sha256(code),
      hint: code.slice(-6),
      createdAt: nowIso(),
      expiresAt,
      usedAt: null,
    });
    return { code, expiresAt };
  }

  async reissueEnrollment(
    executorId: string,
    actor: string,
    ip: string,
  ): Promise<{ enrollmentCode: string; expiresAt: string }> {
    return this.withLock(async () => {
      const executor = this.requireExecutor(executorId);
      if (executor.status === "revoked") {
        throw new GatewayError(409, "revoked", "该执行器的授权已撤销，请新建一个执行器。");
      }
      executor.status = executor.status === "active" ? "active" : "pending";
      const issued = this.issueEnrollmentCode(executor.id);
      this.audit({
        kind: "executor",
        actor,
        action: "executor.enrollment_reissued",
        target: executor.id,
        detail: "重新签发一次性接入码，旧令牌在重新注册后失效",
        ip,
      });
      await this.commit();
      return { enrollmentCode: issued.code, expiresAt: issued.expiresAt };
    });
  }

  async updateExecutor(
    executorId: string,
    patch: {
      status?: string;
      name?: string;
      device?: string;
      capabilities?: string[];
      dirs?: string[];
      note?: string;
      runtime?: Record<string, unknown>;
      policy?: Record<string, unknown>;
    },
    actor: string,
    ip: string,
  ): Promise<Executor> {
    return this.withLock(async () => {
      const executor = this.requireExecutor(executorId);
      if (typeof patch.name === "string" && patch.name.trim().length > 0) {
        const name = patch.name.trim();
        if (this.doc.executors.some((item) => item.id !== executor.id && item.name === name)) {
          throw new GatewayError(409, "name_taken", `执行器名称已被占用：${name}`);
        }
        executor.name = name;
      }
      if (typeof patch.device === "string") executor.device = patch.device.slice(0, 80);
      if (Array.isArray(patch.capabilities)) executor.capabilities = patch.capabilities.slice(0, 16);
      if (Array.isArray(patch.dirs)) executor.scopes.dirs = this.validateDirs(patch.dirs);
      if (typeof patch.note === "string") executor.note = patch.note.slice(0, 500);
      if (patch.runtime !== undefined) {
        const next = normalizeRuntime(
          { ...executor.runtime, ...(isRecord(patch.runtime) ? patch.runtime : {}) },
          executor.runtime.mode,
        );
        executor.runtime = next;
        this.audit({
          kind: "executor",
          actor,
          action: "executor.runtime_updated",
          target: executor.id,
          detail: `${RUN_MODE_LABELS[next.mode]} · 拉取 ${next.pullSeconds}s · 续会话 ${next.resumeSession ? "是" : "否"} · 审批闸门 ${next.approvalRequired ? "开" : "关"}`,
          ip,
        });
      }
      if (patch.policy !== undefined) {
        executor.policy = normalizeExecutorPolicy({ ...executor.policy, ...patch.policy });
        this.audit({
          kind: "executor",
          actor,
          action: "executor.policy_updated",
          target: executor.id,
          detail: `授权任务 ${executor.policy.taskTypes.join("、") || "无"} · 日预算 ${executor.policy.budgetUsdPerDay || "不限"} · 并发 ${executor.policy.maxConcurrent || "全局"} · 熔断 ${executor.policy.failureThreshold || "关"}`,
          ip,
        });
      }
      if (typeof patch.status === "string") {
        const allowed: readonly string[] = ["active", "disabled", "revoked"];
        if (!allowed.includes(patch.status)) {
          throw new GatewayError(400, "bad_status", "状态只能是 active、disabled 或 revoked。");
        }
        executor.status = patch.status as ExecutorStatus;
        if (patch.status === "revoked") {
          executor.tokenHash = null;
          executor.tokenHint = null;
          this.doc.enrollments = this.doc.enrollments.filter(
            (item) => item.executorId !== executor.id,
          );
        }
        // A disabled or revoked executor cannot report anything any more: its live work goes
        // back to the queue instead of sitting in a lease that only runs out after 30 minutes.
        const released =
          patch.status === "active"
            ? 0
            : this.releaseLiveWork(executor, `执行器已${patch.status === "revoked" ? "撤销授权" : "停用"}，任务已放回待领取。`);
        this.audit({
          kind: "executor",
          actor,
          action: `executor.${patch.status}`,
          target: executor.id,
          detail:
            patch.status === "revoked"
              ? `令牌已作废，未完成的任务保留在任务中心${released > 0 ? `，${released} 个执行中任务已释放` : ""}`
              : `状态改为 ${patch.status}${released > 0 ? `，${released} 个执行中任务已释放` : ""}`,
          ip,
        });
      }
      await this.commit();
      return executor;
    });
  }

  /**
   * Ends the executor's live runs and returns their assignments to `pending`, so stopping an
   * executor is immediate instead of waiting for leases to lapse. Work that is already waiting
   * for a human (`awaiting_approval`) is left alone: the result exists, only approval is missing.
   */
  private releaseLiveWork(executor: Executor, reason: string): number {
    let released = 0;
    const now = nowIso();
    for (const assignment of this.doc.assignments) {
      if (assignment.executorId !== executor.id) continue;
      if (!["starting", "claimed", "in_progress"].includes(assignment.status)) continue;
      const run = this.doc.runs.find((item) => item.id === assignment.currentRunId);
      if (run) {
        run.endedAt = now;
        run.status = "failed";
        run.lastSeenAt = now;
      }
      assignment.currentRunId = null;
      assignment.leaseUntil = null;
      assignment.launch = null;
      assignment.status = "pending";
      assignment.version += 1;
      assignment.updatedAt = now;
      this.emit({
        executorId: executor.id,
        type: "task.released",
        assignment,
        message: reason,
      });
      released += 1;
    }
    return released;
  }

  executorConcurrencyLimit(executor: Executor): number {
    return executor.policy.maxConcurrent > 0
      ? executor.policy.maxConcurrent
      : this.doc.settings.maxConcurrentPerExecutor;
  }

  spentTodayForExecutor(executorId: string): number {
    const day = new Date().toISOString().slice(0, 10);
    return roundUsd(
      this.doc.runs
        .filter((run) => run.executorId === executorId && run.startedAt.startsWith(day))
        .reduce((sum, run) => sum + run.usage.costUsd, 0),
    );
  }

  routingSubjects(): RoutingSubject[] {
    return this.doc.executors.map((executor) => {
      const stats = this.executorStats(executor.id);
      const limit = this.executorConcurrencyLimit(executor);
      const circuit = circuitBreaker(
        this.doc.assignments,
        executor.id,
        executor.policy.failureThreshold,
        executor.policy.cooldownMinutes,
      );
      return {
        executor,
        stats,
        online: this.isOnline(executor),
        inFlight: this.doc.assignments.filter(
          (item) =>
            item.executorId === executor.id &&
            (item.status === "claimed" || item.status === "in_progress"),
        ).length,
        concurrencyLimit: limit,
        spentTodayUsd: this.spentTodayForExecutor(executor.id),
        circuitOpenUntil: circuit.openUntil,
      };
    });
  }

  routingPreview(requiredCapabilities: string[]): {
    requiredCapabilities: string[];
    candidates: RouteCandidate[];
    globalBlockers: string[];
  } {
    const globalBlockers: string[] = [];
    if (this.doc.settings.emergencyStop) globalBlockers.push("外部执行已紧急停用");
    if (this.costCapReached()) globalBlockers.push("全局每日成本上限已达到");
    return {
      requiredCapabilities,
      candidates: routeCandidates(this.routingSubjects(), requiredCapabilities),
      globalBlockers,
    };
  }

  private policyBlockReasons(executor: Executor): string[] {
    const reasons: string[] = [];
    if (
      executor.policy.budgetUsdPerDay > 0 &&
      this.spentTodayForExecutor(executor.id) >= executor.policy.budgetUsdPerDay
    ) {
      reasons.push("executor_budget");
    }
    const circuit = circuitBreaker(
      this.doc.assignments,
      executor.id,
      executor.policy.failureThreshold,
      executor.policy.cooldownMinutes,
    );
    if (circuit.open) reasons.push("circuit_open");
    return reasons;
  }

  private assertPolicyAdmission(executor: Executor): void {
    const blocked = this.policyBlockReasons(executor);
    if (blocked.includes("executor_budget")) {
      throw new GatewayError(
        409,
        "executor_budget",
        `${executor.name} 今日预算已用完。`,
        "等待次日额度，或在执行器策略里经批准调整预算。",
      );
    }
    if (blocked.includes("circuit_open")) {
      const state = circuitBreaker(
        this.doc.assignments,
        executor.id,
        executor.policy.failureThreshold,
        executor.policy.cooldownMinutes,
      );
      throw new GatewayError(
        409,
        "circuit_open",
        `${executor.name} 连续失败已触发熔断，冷却至 ${state.openUntil ?? "稍后"}。`,
        "先核对失败原因；冷却结束后再派任务。",
      );
    }
  }

  /** Resolves one signed-in scheduling action to the highest-ranked eligible executor. */
  async routeAssignment(
    input: {
      ticketId: string;
      requiredCapabilities: string[];
      note: string;
      actor: string;
    },
    ip: string,
  ): Promise<{ assignment: Assignment; candidate: RouteCandidate }> {
    const preview = this.routingPreview(input.requiredCapabilities);
    if (preview.globalBlockers.length > 0) {
      throw new GatewayError(409, "routing_paused", preview.globalBlockers.join("；"));
    }
    const candidate = preview.candidates.find((item) => item.eligible);
    if (!candidate) {
      const detail = preview.candidates
        .map((item) => `${item.executorName}：${item.blockers.join("、")}`)
        .join("；");
      throw new GatewayError(
        409,
        "no_route",
        `没有符合 ${input.requiredCapabilities.join("、")} 的可用执行器。`,
        detail.slice(0, 1000),
      );
    }
    const assignment = await this.createAssignment(
      {
        ...input,
        executorId: candidate.executorId,
        routing: {
          requiredCapabilities: input.requiredCapabilities,
          score: candidate.score ?? 0,
          summary: `按授权能力、在线状态、预算、并发和可解释成本选择；质量分 ${candidate.quality ?? "未知"}`,
          at: nowIso(),
        },
      },
      ip,
    );
    this.audit({
      kind: "routing",
      actor: input.actor,
      action: "assignment.routed",
      target: assignment.id,
      detail: `${input.ticketId} → ${candidate.executorName} · ${candidate.requiredCapabilities.join("、")} · 分数 ${candidate.score}`,
      ip,
    });
    await this.commit();
    return { assignment, candidate };
  }

  /** Removes an executor record entirely; the assignments it already ran stay in the log. */
  async removeExecutor(executorId: string, actor: string, ip: string): Promise<void> {
    return this.withLock(async () => {
      const index = this.doc.executors.findIndex((item) => item.id === executorId);
      if (index < 0) throw new GatewayError(404, "executor_not_found", "没有这个执行器。");
      const [removed] = this.doc.executors.splice(index, 1);
      this.doc.enrollments = this.doc.enrollments.filter((item) => item.executorId !== executorId);
      this.audit({
        kind: "executor",
        actor,
        action: "executor.removed",
        target: executorId,
        detail: removed ? `${removed.name} · ${removed.kind}` : executorId,
        ip,
      });
      await this.commit();
    });
  }

  /** Replaces the document with an exported backup (validated, never partially applied). */
  async restore(raw: unknown, actor: string, ip: string): Promise<void> {
    return this.withLock(async () => {
      if (!isRecord(raw)) throw new GatewayError(400, "bad_backup", "备份内容不是对象。");
      const next = normalizeDoc(raw);
      this.doc.settings = next.settings;
      this.doc.executors = next.executors;
      this.doc.enrollments = next.enrollments;
      this.doc.assignments = next.assignments;
      this.doc.runs = next.runs;
      this.doc.activity = next.activity;
      this.doc.events = next.events;
      this.doc.audit = next.audit;
      this.doc.ceoWakes = next.ceoWakes;
      this.doc.ingressTokens = next.ingressTokens;
      this.doc.businessGoals = next.businessGoals;
      this.doc.businessOutcomes = next.businessOutcomes;
      this.doc.retrospectives = next.retrospectives;
      this.doc.seq = next.seq;
      this.audit({
        kind: "settings",
        actor,
        action: "doc.restored",
        target: "state",
        detail: `${next.executors.length} 个执行器 · ${next.assignments.length} 个任务`,
        ip,
      });
      this.ticketsCache = null;
      await this.commit();
    });
  }

  /** Finds the executor a bearer token belongs to. Constant-time on the hash. */
  authenticateToken(token: string): Executor {
    const hash = sha256(token);
    const candidate = this.doc.executors.find((item) => item.tokenHash === hash);
    if (!candidate) throw new GatewayError(401, "invalid_token", "令牌无效。");
    if (candidate.status === "revoked") {
      throw new GatewayError(401, "revoked", "该执行器的授权已撤销。");
    }
    if (candidate.status === "disabled") {
      throw new GatewayError(403, "disabled", "该执行器已被停用，请联系公司管理员。");
    }
    if (candidate.status !== "active") throw new GatewayError(403, "not_active", "该执行器尚未激活。");
    return candidate;
  }

  // ------------------------------------------------------------ ingress tokens

  /**
   * Issues a bearer token for the management MCP surface `/mcp` — the company's front door
   * credential, kept apart from executor tokens. The plain text is returned once and hashed
   * at rest; `read` sees the company's records, `write` may also change work.
   */
  async createIngressToken(
    input: { name: string; scope: string; actor: string },
    ip: string,
  ): Promise<{ token: string; ingressToken: IngressToken }> {
    return this.withLock(async () => {
      const name = input.name.trim();
      if (name.length === 0) throw new GatewayError(400, "name_required", "入口令牌名称不能为空。");
      if (name.length > 60) throw new GatewayError(400, "name_too_long", "入口令牌名称不能超过 60 个字符。");
      if (!(INGRESS_SCOPES as readonly string[]).includes(input.scope)) {
        throw new GatewayError(400, "invalid_scope", "入口令牌档位只能是 read 或 write。");
      }
      if (this.doc.ingressTokens.some((item) => item.name === name)) {
        throw new GatewayError(409, "name_taken", `入口令牌名称已被占用：${name}`);
      }
      const scope = input.scope as IngressScope;
      const token = `igm_${randomBytes(24).toString("hex")}`;
      const ingressToken: IngressToken = {
        id: newId("igt", 3),
        name,
        scope,
        tokenHash: sha256(token),
        tokenHint: token.slice(-6),
        createdAt: nowIso(),
        createdBy: input.actor,
        lastUsedAt: null,
        revokedAt: null,
      };
      this.doc.ingressTokens.push(ingressToken);
      this.audit({
        kind: "auth",
        actor: input.actor,
        action: "ingress_token.created",
        target: ingressToken.id,
        detail: `${name} · ${scope}`,
        ip,
      });
      await this.commit();
      return { token, ingressToken };
    });
  }

  /** Console view of ingress tokens, newest first; never the hash. */
  listIngressTokens(): IngressTokenView[] {
    return [...this.doc.ingressTokens]
      .sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0))
      .map((item) => ({
        id: item.id,
        name: item.name,
        scope: item.scope,
        tokenHint: item.tokenHint,
        createdAt: item.createdAt,
        createdBy: item.createdBy,
        lastUsedAt: item.lastUsedAt,
        revokedAt: item.revokedAt,
      }));
  }

  async revokeIngressToken(id: string, actor: string, ip: string): Promise<IngressToken> {
    return this.withLock(async () => {
      const token = this.doc.ingressTokens.find((item) => item.id === id);
      if (!token) throw new GatewayError(404, "ingress_token_not_found", "没有这个入口令牌。");
      if (token.revokedAt !== null) return token;
      token.revokedAt = nowIso();
      this.audit({
        kind: "auth",
        actor,
        action: "ingress_token.revoked",
        target: token.id,
        detail: token.name,
        ip,
      });
      await this.commit();
      return token;
    });
  }

  /** Resolves a bearer token of the `/mcp` surface; unknown or revoked → 401. */
  authenticateIngressToken(token: string): IngressToken {
    const hash = sha256(token);
    const candidate = this.doc.ingressTokens.find((item) => item.tokenHash === hash);
    if (!candidate || candidate.revokedAt !== null) {
      throw new GatewayError(401, "invalid_token", "入口令牌无效或已吊销。");
    }
    // lastUsedAt is a nicety for the console: refresh it at most once a minute, and never make
    // the MCP call wait on the document write.
    const now = Date.now();
    const last = candidate.lastUsedAt ? Date.parse(candidate.lastUsedAt) : 0;
    if (!Number.isFinite(last) || now - last > 60_000) {
      candidate.lastUsedAt = nowIso();
      void this.withLock(() => this.commit()).catch(() => undefined);
    }
    return candidate;
  }

  /** An external executor trades an enrollment code for its token. */
  async register(input: RegisterInput, ip: string): Promise<{
    executorId: string;
    name: string;
    token: string;
    tokenIssuedAt: string;
    settings: Record<string, unknown>;
  }> {
    return this.withLock(async () => {
      const codeHash = sha256(input.code.trim());
      const enrollment = this.doc.enrollments.find(
        (item) => item.codeHash === codeHash && item.usedAt === null,
      );
      if (!enrollment) {
        this.audit({ kind: "auth", actor: "unknown", action: "register.rejected", detail: "接入码无效", ip });
        throw new GatewayError(401, "invalid_enrollment", "接入码无效或已被使用。");
      }
      if (Date.parse(enrollment.expiresAt) < Date.now()) {
        throw new GatewayError(401, "enrollment_expired", "接入码已过期，请让管理员重新签发。");
      }
      const executor = this.requireExecutor(enrollment.executorId);
      if (executor.status === "revoked") {
        throw new GatewayError(403, "revoked", "该执行器的授权已撤销。");
      }
      const token = `agw_${randomBytes(24).toString("hex")}`;
      executor.tokenHash = sha256(token);
      executor.tokenHint = token.slice(-6);
      executor.tokenIssuedAt = nowIso();
      executor.status = "active";
      executor.device = input.device.slice(0, 80) || executor.device;
      if (input.capabilities.length > 0) executor.capabilities = input.capabilities;
      executor.lastVersion = input.version.slice(0, 40);
      executor.lastAddress = ip;
      executor.lastHeartbeatAt = nowIso();
      executor.beats = [nowIso()];
      enrollment.usedAt = nowIso();
      this.audit({
        kind: "auth",
        actor: executor.id,
        action: "executor.registered",
        target: executor.id,
        detail: `${executor.name} 已接入（${ip}）`,
        ip,
      });
      await this.commit();
      return {
        executorId: executor.id,
        name: executor.name,
        token,
        tokenIssuedAt: executor.tokenIssuedAt,
        settings: {
          heartbeatSeconds: this.doc.settings.heartbeatSeconds,
          leaseMinutes: this.doc.settings.leaseMinutes,
          offlineAfterSeconds: this.doc.settings.offlineAfterSeconds,
        },
      };
    });
  }

  async heartbeat(
    executor: Executor,
    input: { state: string; version: string; ip: string },
  ): Promise<{
    online: boolean;
    leases: Array<{ assignmentId: string; leaseUntil: string | null }>;
    approvals: Array<{ assignmentId: string; deadlineAt: string | null }>;
    nextEventCursor: number;
  }> {
    return this.withLock(async () => {
      const beat = nowIso();
      executor.lastHeartbeatAt = beat;
      executor.lastState = input.state.slice(0, 40) || "idle";
      executor.lastVersion = input.version.slice(0, 40) || executor.lastVersion;
      executor.lastAddress = input.ip;
      executor.beats = [...executor.beats, beat].slice(-MAX_BEATS);
      this.sweep();
      // A live heartbeat renews the leases this executor holds: an executor that is up but slow
      // keeps its work until the task timeout, while a dead one loses it after the lease.
      const renewedUntil = new Date(Date.now() + this.doc.settings.leaseMinutes * 60_000).toISOString();
      for (const item of this.doc.assignments) {
        if (
          item.executorId === executor.id &&
          (item.status === "claimed" || item.status === "in_progress")
        ) {
          item.leaseUntil = renewedUntil;
        }
      }
      const leases = this.doc.assignments
        .filter(
          (item) =>
            item.executorId === executor.id &&
            (item.status === "claimed" || item.status === "in_progress"),
        )
        .map((item) => ({ assignmentId: item.id, leaseUntil: item.leaseUntil }));
      const approvals = this.doc.assignments
        .filter((item) => item.executorId === executor.id && item.status === "awaiting_approval")
        .map((item) => ({ assignmentId: item.id, deadlineAt: item.approval?.deadlineAt ?? null }));
      await this.commit();
      return { online: true, leases, approvals, nextEventCursor: this.doc.seq };
    });
  }

  // ------------------------------------------------------------ assignments

  /** Untrusted executor can only park its own running assignment, never create another agent's work. */
  async requestHelp(executor: Executor, id: string, body: Record<string,unknown>, ip: string) {
    return this.withLock(async () => {
      const a = this.requireOwned(executor.id,id);
      this.sweep();
      const active = this.doc.runs.find(r => r.id === a.currentRunId && !r.endedAt);
      if (executor.kind !== "codex" || a.parentAssignmentId || a.collaboration)
        throw new GatewayError(409,"help_limit","本期只允许 Codex 主任务申请一次 WorkBuddy 协作。");
      if (!active || a.status !== "in_progress" || body.expectedVersion !== a.version || body.externalRunId !== active.id || a.approval)
        throw new GatewayError(409,"stale_run","请核对执行批次、版本和租约。");
      const goal=asString(body.goal,2000).trim(), criteria=asString(body.criteria,1600).trim(), checkpoint=asString(body.checkpoint,3000).trim();
      const helpText=[goal,criteria,checkpoint].join("\n");
      if (!goal || !criteria || !checkpoint || /(^|\n)##\s/.test(helpText) || containsSensitiveText(helpText))
        throw new GatewayError(400,"bad_help","需填写非敏感的目标、验收标准和进度，不能包含工单分节标题。");
      const ticket=(await this.tickets(true)).tickets.find(t => t.ticketId===a.ticketId);
      if (!ticket || ["done","rejected","cancelled"].includes(ticket.status))
        throw new GatewayError(409,"closed_parent","原工单不存在或已结束。");
      const now=nowIso();
      const c: Collaboration={key:"assist-"+randomBytes(6).toString("hex").replace(/./g,d=>String.fromCharCode(97+parseInt(d,16))),goal,criteria,checkpoint,childId:null,
        target:null,reservedUntil:0,outcome:null,usage:normalizeUsage(body.usage)};
      a.collaboration=c;
      a.status="waiting";
      a.updatedAt=now;
      a.currentRunId=null;
      a.launch=null;
      a.leaseUntil=null;
      a.expiresAt=null;
      a.version++;
      active.endedAt=active.lastSeenAt=now;
      active.status="completed";
      active.usage=c.usage;
      this.audit({kind:"assignment",action:"help.requested",actor:executor.id,target:id,detail:c.key,ip});
      await this.commit();
      return {assignmentId:id,status:a.status,version:a.version,requestId:c.key};
    });
  }

  /** Reserve one native creation across browser tabs. A retried operation reuses the original ticket by slug. */
  async prepareHelp(id:string, input:Record<string,unknown>, actor:string, ip:string) {
    return this.withLock(async () => {
      const a=this.doc.assignments.find(r=>r.id===id), c=a?.collaboration;
      if (!a || !c || a.status!=="waiting" || c.outcome || c.childId || input.expectedVersion!==a.version)
        throw new GatewayError(409,"not_waiting","此申请已处理或版本已更新。");
      if (this.doc.settings.emergencyStop || this.costCapReached()) throw new GatewayError(409,"paused","已停用外部执行或达到成本上限。");
      const e=this.requireExecutor(asString(input.executorId,40));
      if (e.kind!=="workbuddy" || e.status!=="active" || !this.isOnline(e) ||
          (input.auto===true && (!a.helperId || e.id!==a.helperId || !["event","session-resume"].includes(e.runtime.mode))))
        throw new GatewayError(409,"helper_unavailable","请核对 WorkBuddy 的在线状态和本单授权。");
      this.assertPolicyAdmission(e);
      const helperInFlight = this.doc.assignments.filter(
        (item) =>
          item.executorId === e.id &&
          (item.status === "claimed" || item.status === "in_progress"),
      ).length;
      if (helperInFlight >= this.executorConcurrencyLimit(e)) {
        throw new GatewayError(409, "helper_unavailable", "该 WorkBuddy 当前并发名额已满。");
      }
      if (c.reservedUntil>Date.now()) throw new GatewayError(409,"busy","已有窗口正在处理。中断后 90 秒可重试。");
      const read=await this.tickets(true);
      const parent=read.tickets.find(t=>t.ticketId===a.ticketId);
      if (read.error || !parent || ["done","rejected","cancelled"].includes(parent.status))
        throw new GatewayError(409,"parent_unavailable","原工单不可用或已结束。");
      const existing=read.tickets.filter(t=>t.parent===a.ticketId && t.ticketId.endsWith("-"+c.key));
      if (existing.length>1 || (existing[0] && (!sameText(existing[0].goal,c.goal) || !sameText(existing[0].acceptance,c.criteria))))
        throw new GatewayError(409,"child_conflict","检测到同名子单或内容发生变化，请人工核对。");
      c.target=e.id;
      c.reservedUntil=Date.now()+90000;
      this.audit({kind:"assignment",actor,action:"help.reserved",target:id,detail:c.key+" → "+e.id,ip});
      await this.commit();
      return {key:c.key, parent:a.ticketId, goal:c.goal, criteria:c.criteria, ticketId:existing[0]?.ticketId ?? null,
        status:existing[0]?.status ?? null, title:("协作核验 · "+a.title).slice(0,180)};
    });
  }

  private resumeAfterHelp(a:Assignment, outcome:string, actor:string, ip:string) {
    const c=a.collaboration;
    if (!c || a.status!=="waiting" || c.outcome) return;
    c.outcome=outcome.slice(0,6000);
    c.reservedUntil=0;
    a.updatedAt=nowIso();
    a.version++;
    a.status="pending";
    a.expiresAt=new Date(Date.now()+this.doc.settings.taskTimeoutMinutes*60000).toISOString();
    a.failure=null;
    this.emit({executorId:a.executorId,type:"task.launch",assignment:a,message:"协作已处理，请读取进度和协作结论后继续。"});
    this.audit({kind:"assignment",actor,action:"help.resumed",target:a.id,detail:c.key,ip});
  }

  async declineHelp(id:string, version:unknown, actor:string, ip:string) {
    return this.withLock(async()=>{
      const a=this.doc.assignments.find(r=>r.id===id), c=a?.collaboration;
      const child=this.doc.assignments.find(r=>r.id===c?.childId);
      if (!a || !c || a.status!=="waiting" || a.version!==version || c.reservedUntil>Date.now() ||
          (c.childId && (!child || !["failed","cancelled","expired"].includes(child.status))))
        throw new GatewayError(409,"child_active","请先核对子单状态，执行中或待验收的任务不能跳过。");
      this.resumeAfterHelp(a,"协作未完成。不要假设测试通过，请自行核对或报告阻塞。",actor,ip);
      await this.commit();
    });
  }

  async createAssignment(
    input: {
      ticketId: string;
      executorId: string;
      note: string;
      actor: string;
      helperId?: string;
      link?: { id: string; key: string };
      routing?: RoutingDecision;
    },
    ip: string,
  ): Promise<Assignment> {
    return this.withLock(async () => {
      const snapshot = await this.tickets(true);
      const ticket = snapshot.tickets.find(t => t.ticketId === input.ticketId);
      if (!ticket) {
        throw new GatewayError(
          404,
          "ticket_not_found",
          `原生工单不存在：${input.ticketId}`,
          "任务必须关联 PenguinHarness 原生 ticket_id。",
        );
      }
      const executor = this.requireExecutor(input.executorId);
      const plan = await this.projectPlan();
      if (input.helperId && (executor.kind !== "codex" || this.requireExecutor(input.helperId).kind !== "workbuddy"))
        throw new GatewayError(400, "bad_helper", "仅支持 Codex 向指定 WorkBuddy 发起一次协作。");
      const parent = input.link ? this.doc.assignments.find(a => a.id === input.link!.id) : undefined;
      const request = parent?.collaboration;
      if (input.link) {
        const original = snapshot.tickets.find(t => t.ticketId === parent?.ticketId);
        if (!parent || !request || parent.status !== "waiting" || request.childId || request.outcome ||
            request.key !== input.link.key || request.target !== executor.id || executor.kind !== "workbuddy" ||
            !original || ["done","rejected","cancelled"].includes(original.status) ||
            ticket.parent !== parent.ticketId || !ticket.ticketId.endsWith("-" + request.key) ||
            !sameText(ticket.goal, request.goal) || !sameText(ticket.acceptance, request.criteria) ||
            ["done","rejected","cancelled"].includes(ticket.status) || this.doc.settings.emergencyStop || this.costCapReached())
          throw new GatewayError(409, "wrong_child", "协作授权、预算或原生工单已变化，请重新核对。");
      } else if (this.doc.assignments.some(a => a.collaboration && ticket.ticketId.endsWith("-" + a.collaboration.key))) {
        throw new GatewayError(409, "reserved_child", "请通过任务中心的协作申请派发此子单。");
      }
      if (executor.status !== "active") {
        throw new GatewayError(409, "executor_not_active", "该执行器尚未激活或已被停用。");
      }
      if (this.doc.settings.emergencyStop) {
        throw new GatewayError(503, "emergency_stop", "公司已紧急停用外部执行。");
      }
      if (this.costCapReached()) {
        throw new GatewayError(409, "cost_cap", "今日执行成本已达上限，暂不发放新任务。");
      }
      this.assertPolicyAdmission(executor);
      if (input.routing) {
        const fresh = this.routingPreview(input.routing.requiredCapabilities).candidates.find(
          (item) => item.executorId === executor.id,
        );
        if (!fresh?.eligible) {
          throw new GatewayError(
            409,
            "routing_changed",
            "路由候选在派单前发生了变化，请重新试算。",
            fresh?.blockers.join("；"),
          );
        }
      }
      const existing = this.doc.assignments.find(
        (item) => item.ticketId === input.ticketId && ASSIGNMENT_OPEN.includes(item.status),
      );
      if (existing) {
        throw new GatewayError(
          409,
          "ticket_already_assigned",
          `该工单已有进行中的外部任务：${existing.id}`,
        );
      }
      const now = nowIso();
      const entries = plan.tasks.filter(t => t.ticketId === ticket.ticketId);
      if (!input.link && (plan.error || entries.length > 1))
        throw new GatewayError(409, "plan_invalid", "项目计划不可读或存在重复工单，请核对后重试。");
      const dependencies = input.link ? [] : entries[0]?.dependencies ?? [];
      const waitingFor = dependencies.filter(id => id === ticket.ticketId ||
        snapshot.tickets.filter(t => t.ticketId === id).length !== 1 ||
        snapshot.tickets.find(t => t.ticketId === id)?.status !== "done");
      const dependencyReady = waitingFor.length === 0;
      // Event-driven executors get a launch request at once: `starting` means "asked to start a
      // session, not claimed yet", and the event below is what a launcher daemon wakes on.
      const mode = executor.runtime.mode;
      const autoLaunch = dependencyReady && (mode === "event" || mode === "session-resume");
      const assignment: Assignment = {
        id: newId("asg", 3),
        ticketId: ticket.ticketId,
        executorId: executor.id,
        title: ticket.title,
        priority: ticket.priority,
        createdBy: input.actor,
        createdAt: now,
        updatedAt: now,
        status: !dependencyReady ? "blocked" : autoLaunch ? "starting" : "pending",
        version: 1,
        attempt: 0,
        leaseUntil: null,
        expiresAt: dependencyReady
          ? new Date(Date.now() + this.doc.settings.taskTimeoutMinutes * 60_000).toISOString()
          : null,
        claimedAt: null,
        submittedAt: null,
        currentRunId: null,
        lastRunId: null,
        launch: autoLaunch
          ? {
              id: newId("lnc", 3),
              at: now,
              by: input.actor,
              trigger: "event",
              ackBy: new Date(Date.now() + executor.runtime.launchAckSeconds * 1000).toISOString(),
              sessionId: null,
            }
          : null,
        approval: null,
        lastExternalSessionId: null,
        progress: [],
        result: null,
        review: null,
        feedback: [],
        failure: null,
        note: input.note.slice(0, 1000),
      };
      if (!input.link) assignment.dependencies = dependencies;
      if (input.routing) assignment.routing = input.routing;
      this.doc.assignments.push(assignment);
      if (input.helperId) assignment.helperId = input.helperId;
      if (parent && request) {
        assignment.parentAssignmentId = parent.id;
        request.childId = assignment.id;
        request.reservedUntil = 0;
        parent.updatedAt = now;
        parent.version++;
      }
      if (autoLaunch) {
        this.emit({
          executorId: executor.id,
          type: "task.assigned",
          assignment,
          message: `新任务：${ticket.ticketId} · ${ticket.title}`,
        });
      }
      this.audit({
        kind: "assignment",
        actor: input.actor,
        action: "assignment.created",
        target: assignment.id,
        detail: `${ticket.ticketId} → ${executor.name}（${RUN_MODE_LABELS[mode]}${!dependencyReady ? `，等待前置 ${waitingFor.join("、")}` : autoLaunch ? "，已推送启动事件" : ""}）`,
        ip,
      });
      await this.commit();
      return assignment;
    });
  }

  /**
   * The atomic claim: version check, concurrency limit, cost cap, lease, new run, session bind.
   *
   * Idempotent by design: repeating the claim with the `externalRunId` the first answer carried
   * returns that same run instead of 409, so a dropped response never costs a second attempt.
   */
  async claim(
    executor: Executor,
    assignmentId: string,
    expectedVersion: number | null,
    ip: string,
    options: {
      externalSessionId?: string | null;
      externalRunId?: string | null;
      trigger?: string | null;
    } = {},
  ): Promise<{ assignment: Assignment; run: Run; ticket: NativeTicket; idempotent: boolean }> {
    return this.withLock(async () => {
      this.sweep();
      const assignment = this.doc.assignments.find((item) => item.id === assignmentId);
      if (!assignment || assignment.executorId !== executor.id) {
        // Never reveal another executor's assignment.
        throw new GatewayError(404, "assignment_not_found", "没有这个任务，或它不属于你。");
      }
      const sessionId = (options.externalSessionId ?? "").trim().slice(0, 200) || null;
      const repeatedRunId = (options.externalRunId ?? "").trim().slice(0, 40) || null;

      if (
        repeatedRunId !== null &&
        repeatedRunId === assignment.currentRunId &&
        (assignment.status === "in_progress" || assignment.status === "claimed")
      ) {
        const run = this.doc.runs.find((item) => item.id === assignment.currentRunId);
        if (!run) throw new GatewayError(409, "no_run", "这次执行记录已结束，请重新领取。");
        const ticket = await this.ticket(assignment.ticketId);
        if (!ticket) {
          throw new GatewayError(404, "ticket_not_found", "关联的原生工单不存在，请让 CEO 处理。");
        }
        if (sessionId !== null && run.externalSessionId !== sessionId) {
          this.bindRunSession(assignment, run, sessionId);
          await this.commit();
        }
        return { assignment, run, ticket, idempotent: true };
      }

      if (expectedVersion !== null && assignment.version !== expectedVersion) {
        throw new GatewayError(
          409,
          "version_conflict",
          `任务版本已变化（当前 ${assignment.version}）。`,
          "重新拉取任务列表再领取。",
        );
      }
      if (!CLAIMABLE.includes(assignment.status)) {
        throw new GatewayError(
          409,
          "not_claimable",
          `任务当前状态是「${assignment.status}」，不能领取。`,
        );
      }
      if (this.doc.settings.emergencyStop) {
        throw new GatewayError(503, "emergency_stop", "公司已紧急停用外部执行。");
      }
      this.assertPolicyAdmission(executor);
      const activeCount = this.doc.assignments.filter(
        (item) =>
          item.executorId === executor.id &&
          (item.status === "claimed" || item.status === "in_progress"),
      ).length;
      const concurrencyLimit = this.executorConcurrencyLimit(executor);
      if (activeCount >= concurrencyLimit) {
        throw new GatewayError(
          409,
          "concurrency_limit",
          `同时执行的任务已达上限（${concurrencyLimit}）。`,
          "先提交或释放手上的任务。",
        );
      }
      if (this.costCapReached()) {
        throw new GatewayError(409, "cost_cap", "今日执行成本已达上限，暂不发放新任务。");
      }
      const fresh = await this.tickets(true);
      const matches = fresh.tickets.filter(t => t.ticketId === assignment.ticketId);
      const ticket = matches[0];
      if (!ticket || matches.length !== 1 || ["done","rejected","cancelled"].includes(ticket.status))
        throw new GatewayError(409, "ticket_unavailable", "原生工单不存在、重复或已关闭。");
      const current = this.prerequisites(await this.projectPlan(), assignment, fresh.tickets);
      if (!current) {
        assignment.status = "blocked";
        assignment.launch = null;
        assignment.expiresAt = null;
        assignment.version++;
        assignment.updatedAt = nowIso();
        this.audit({kind:"assignment", actor:executor.id, action:"assignment.dependencies_blocked",
          target:assignment.id, detail:"领取前复核未通过", ip});
        await this.commit();
        throw new GatewayError(409, "dependencies_blocked", "前置任务或项目计划已变化，等待重新核对。");
      }
      assignment.dependencies = current;
      const now = nowIso();
      const trigger =
        (options.trigger ?? "").trim() ||
        assignment.launch?.trigger ||
        (executor.runtime.mode === "schedule" ? "schedule" : "event");
      const run: Run = {
        id: newId("run", 5),
        assignmentId: assignment.id,
        executorId: executor.id,
        startedAt: now,
        endedAt: null,
        status: "starting",
        usage: { ...EMPTY_USAGE },
        lastSeenAt: now,
        externalSessionId: null,
        externalSessionAt: null,
        resumedFromSessionId: null,
        trigger,
      };
      this.doc.runs.push(run);
      assignment.status = "in_progress";
      assignment.version += 1;
      assignment.attempt += 1;
      assignment.claimedAt = now;
      assignment.updatedAt = now;
      assignment.launch = null;
      assignment.leaseUntil = new Date(
        Date.now() + this.doc.settings.leaseMinutes * 60_000,
      ).toISOString();
      assignment.currentRunId = run.id;
      assignment.lastRunId = run.id;
      // Start the execution window on claim, independent of time spent waiting.
      {
        assignment.expiresAt = new Date(
          Date.now() + this.doc.settings.taskTimeoutMinutes * 60_000,
        ).toISOString();
      }
      if (sessionId !== null) this.bindRunSession(assignment, run, sessionId);
      this.audit({
        kind: "assignment",
        actor: executor.id,
        action: "assignment.claimed",
        target: assignment.id,
        detail: `第 ${assignment.attempt} 次领取 · ${assignment.ticketId} · 触发 ${trigger}${run.externalSessionId ? ` · 会话 ${run.externalSessionId}` : ""}`,
        ip,
      });
      await this.commit();
      return { assignment, run, ticket, idempotent: false };
    });
  }

  /** Binds the executor's real session id to a run, and remembers it for a later rework. */
  private bindRunSession(assignment: Assignment, run: Run, sessionId: string): void {
    const previous = assignment.lastExternalSessionId;
    run.externalSessionId = sessionId.slice(0, 200);
    run.externalSessionAt = nowIso();
    run.resumedFromSessionId =
      previous !== null && previous === sessionId ? previous : run.resumedFromSessionId;
    assignment.lastExternalSessionId = run.externalSessionId;
  }

  /**
   * `POST /v1/tasks/:id/session` — the daemon tells the gateway which real session it started
   * (the CLI may name it after the claim), so `externalRunId` and the runtime's own session id
   * are linked both ways and a rework can resume it.
   */
  async bindSession(
    executor: Executor,
    assignmentId: string,
    input: { externalSessionId: string; note: string },
    ip: string,
  ): Promise<{ assignment: Assignment; run: Run }> {
    return this.withLock(async () => {
      const assignment = this.requireOwned(executor.id, assignmentId);
      if (!["claimed", "in_progress", "awaiting_approval"].includes(assignment.status)) {
        throw new GatewayError(
          409,
          "not_running",
          `任务当前状态是「${assignment.status}」，不能登记会话。`,
        );
      }
      const sessionId = input.externalSessionId.trim();
      if (sessionId.length === 0) {
        throw new GatewayError(400, "session_required", "缺少 externalSessionId。");
      }
      const run = this.doc.runs.find((item) => item.id === assignment.currentRunId);
      if (!run) throw new GatewayError(409, "no_run", "这个任务当前没有进行中的执行记录。");
      this.bindRunSession(assignment, run, sessionId);
      run.lastSeenAt = nowIso();
      if (run.status === "starting") run.status = "running";
      this.audit({
        kind: "assignment",
        actor: executor.id,
        action: "run.session_bound",
        target: assignment.id,
        detail: `${run.id} ↔ ${run.externalSessionId}${input.note ? ` · ${input.note.slice(0, 120)}` : ""}`,
        ip,
      });
      await this.commit();
      return { assignment, run };
    });
  }

  /**
   * Explicit lease renewal (`POST /v1/tasks/:id/lease`). Before this, a daemon had to send a
   * fake progress line to keep a long task, which polluted the timeline.
   */
  async renewLease(
    executor: Executor,
    assignmentId: string,
    ip: string,
  ): Promise<{ assignmentId: string; status: AssignmentStatus; leaseUntil: string }> {
    return this.withLock(async () => {
      const assignment = this.requireOwned(executor.id, assignmentId);
      if (assignment.status !== "claimed" && assignment.status !== "in_progress") {
        throw new GatewayError(
          409,
          "not_running",
          `任务当前状态是「${assignment.status}」，没有可续的租约。`,
        );
      }
      const leaseUntil = new Date(
        Date.now() + this.doc.settings.leaseMinutes * 60_000,
      ).toISOString();
      assignment.leaseUntil = leaseUntil;
      assignment.updatedAt = nowIso();
      const run = this.doc.runs.find((item) => item.id === assignment.currentRunId);
      if (run) {
        run.lastSeenAt = nowIso();
        if (run.status === "starting") run.status = "running";
      }
      this.audit({
        kind: "assignment",
        actor: executor.id,
        action: "assignment.lease_renewed",
        target: assignment.id,
        detail: `续租到 ${leaseUntil}`,
        ip,
      });
      await this.commit();
      return { assignmentId: assignment.id, status: assignment.status, leaseUntil };
    });
  }

  private touchRun(assignment: Assignment, usage?: Usage): void {
    const run = this.doc.runs.find((item) => item.id === assignment.currentRunId);
    if (!run) return;
    run.lastSeenAt = nowIso();
    if (run.status === "starting") run.status = "running";
    if (usage) run.usage = usage;
  }

  private requireOwned(executorId: string, assignmentId: string): Assignment {
    const assignment = this.doc.assignments.find((item) => item.id === assignmentId);
    if (!assignment || assignment.executorId !== executorId) {
      throw new GatewayError(404, "assignment_not_found", "没有这个任务，或它不属于你。");
    }
    return assignment;
  }

  async reportProgress(
    executor: Executor,
    assignmentId: string,
    input: { text: string; percent: number | null },
    ip: string,
  ): Promise<Assignment> {
    return this.withLock(async () => {
      const assignment = this.requireOwned(executor.id, assignmentId);
      if (assignment.status !== "in_progress" && assignment.status !== "claimed") {
        throw new GatewayError(409, "not_running", `任务当前状态是「${assignment.status}」，不能上报进度。`);
      }
      const text = input.text.trim();
      if (text.length === 0) throw new GatewayError(400, "text_required", "进度内容不能为空。");
      assignment.progress.push({
        at: nowIso(),
        text: text.slice(0, 4000),
        ...(input.percent !== null ? { percent: input.percent } : {}),
      });
      if (assignment.progress.length > MAX_PROGRESS) {
        assignment.progress.splice(0, assignment.progress.length - MAX_PROGRESS);
      }
      assignment.status = "in_progress";
      assignment.updatedAt = nowIso();
      assignment.leaseUntil = new Date(
        Date.now() + this.doc.settings.leaseMinutes * 60_000,
      ).toISOString();
      this.touchRun(assignment);
      this.audit({
        kind: "assignment",
        actor: executor.id,
        action: "assignment.progress",
        target: assignment.id,
        detail: text.slice(0, 160),
        ip,
      });
      await this.commit();
      return assignment;
    });
  }

  async submitResult(
    executor: Executor,
    assignmentId: string,
    input: {
      summary: string;
      artifacts: Array<{ path: string; note?: string }>;
      links: string[];
      usage: Usage;
      /** The executor said what this run used (or said outright that it used nothing). */
      usageReported: boolean;
      expectedVersion: number | null;
      approvalToken: string | null;
    },
    ip: string,
  ): Promise<Assignment> {
    return this.withLock(async () => {
      this.sweep();
      const assignment = this.requireOwned(executor.id, assignmentId);
      if (input.expectedVersion !== null && assignment.version !== input.expectedVersion) {
        // The result belongs to an older version of this task; write nothing.
        throw new GatewayError(
          409,
          "version_conflict",
          `任务版本已变化（当前 ${assignment.version}，提交时按 ${input.expectedVersion}）。`,
          "重新读取任务再提交；过期的成果不会被写入。",
        );
      }
      if (assignment.status !== "in_progress" && assignment.status !== "claimed") {
        throw new GatewayError(409, "not_running", `任务当前状态是「${assignment.status}」，不能提交成果。`);
      }
      if (executor.runtime.approvalRequired && !assignment.approval?.grantedAt) {
        throw new GatewayError(
          409,
          "approval_required",
          "这个执行器配置了人工确认闸门：先用 POST /v1/tasks/:id/approval 申请，等公司批准后再提交。",
          "批准后 GET /v1/tasks/:id/approval 会返回一次性 approvalToken。",
        );
      }
      const approvalToken = (input.approvalToken ?? "").trim();
      if (assignment.approval?.tokenHash) {
        if (approvalToken.length === 0) {
          throw new GatewayError(
            409,
            "approval_required",
            "这次成果等你方人工确认：缺少 approvalToken。",
            "GET /v1/tasks/:id/approval 取回一次性凭证后再提交。",
          );
        }
        if (sha256(approvalToken) !== assignment.approval.tokenHash) {
          throw new GatewayError(
            409,
            "approval_token_mismatch",
            "approvalToken 与这次审批不匹配（或已被使用）。",
            "重新取审批状态；必要时请公司重新批准。",
          );
        }
      }
      const summary = input.summary.trim();
      if (summary.length === 0) throw new GatewayError(400, "summary_required", "成果说明不能为空。");
      for (const artifact of input.artifacts) {
        this.validateArtifactPath(executor, assignment, artifact.path);
      }
      const now = nowIso();
      assignment.status = "submitted";
      assignment.version += 1;
      assignment.submittedAt = now;
      assignment.updatedAt = now;
      assignment.leaseUntil = null;
      if (assignment.approval) {
        assignment.approval.tokenHash = null;
        assignment.approval.tokenHint = null;
      }
      this.approvalTokens.delete(assignment.id);
      assignment.result = {
        summary: summary.slice(0, 20000),
        artifacts: input.artifacts.slice(0, 20),
        links: input.links.slice(0, 12),
        usage: assignment.collaboration ? {
          tokens:input.usage.tokens+assignment.collaboration.usage.tokens,
          minutes:input.usage.minutes+assignment.collaboration.usage.minutes,
          costUsd:input.usage.costUsd+assignment.collaboration.usage.costUsd,
        } : input.usage,
        usageReported: input.usageReported,
        submittedAt: now,
      };
      // A fresh result is a fresh bill line: the person's earlier verdict on the old result
      // says nothing about this one.
      assignment.review = null;
      const run = this.doc.runs.find((item) => item.id === assignment.currentRunId);
      if (run) {
        run.endedAt = now;
        run.status = "completed";
        run.usage = input.usage;
        run.lastSeenAt = now;
      }
      assignment.currentRunId = null;
      this.audit({
        kind: "assignment",
        actor: executor.id,
        action: "assignment.submitted",
        target: assignment.id,
        detail: `${assignment.ticketId} · ${summary.slice(0, 120)}`,
        ip,
      });
      await this.commit();
      return assignment;
    });
  }

  /**
   * Records one chat run an executor answered outside the task flow. Idempotent on
   * (executor, runId): a retried report never doubles the activity, and `created` is false on a
   * replay so a replay can never wake the CEO a second time. Kept apart from assignments
   * and the bill — this is the company's window into what a runtime did between tasks.
   */
  async recordActivity(
    executor: Executor,
    input: ActivityInput,
  ): Promise<{ record: ActivityRun; created: boolean }> {
    return this.withLock(async () => {
      const existing = this.doc.activity.find(
        (item) => item.executorId === executor.id && item.id === input.id,
      );
      if (existing) return { record: existing, created: false };
      const now = nowIso();
      const record: ActivityRun = {
        id: input.id,
        executorId: executor.id,
        sessionKey: input.sessionKey.slice(0, 80),
        startedAt: input.startedAt || now,
        endedAt: input.endedAt || now,
        status: input.status,
        model: input.model.slice(0, 80),
        usage: input.usage,
        toolCalls: input.toolCalls.slice(0, MAX_ACTIVITY_TOOLS),
        toolCallCount: Math.max(input.toolCalls.length, Math.floor(input.toolCallCount)),
        permissionDenials: Math.max(0, Math.floor(input.permissionDenials)),
        summary: input.summary.slice(0, 2000),
        error: input.error ? input.error.slice(0, 2000) : null,
        ...(typeof input.meaningful === "boolean" ? { meaningful: input.meaningful } : {}),
      };
      this.doc.activity.push(record);
      await this.commit();
      return { record, created: true };
    });
  }

  /** The newest chat runs, optionally for one executor — what the console shows. */
  activity(executorId: string | null = null, limit = 100): ActivityRun[] {
    const rows = executorId
      ? this.doc.activity.filter((item) => item.executorId === executorId)
      : this.doc.activity;
    return [...rows]
      .sort((a, b) => (a.endedAt < b.endedAt ? 1 : a.endedAt > b.endedAt ? -1 : 0))
      .slice(0, Math.max(1, Math.min(MAX_ACTIVITY, Math.floor(limit))));
  }

  /**
   * A month of self-reported usage, grouped by executor: one line per submitted run, carrying
   * the numbers its executor reported. Nothing here is model pricing — it is the statement a
   * person settles, so a line whose executor never reported stays at zero **and is counted as
   * 未报**, and a month can never look free by omission.
   */
  billing(month: string, executorId: string | null = null): BillingReport {
    const current = new Date().toISOString().slice(0, 7);
    const wanted = /^\d{4}-(0[1-9]|1[0-2])$/.test(month) ? month : current;
    const byExecutor = new Map<string, BillingGroup>();
    for (const assignment of this.doc.assignments) {
      const result = assignment.result;
      if (!result || result.submittedAt.slice(0, 7) !== wanted) continue;
      if (executorId !== null && assignment.executorId !== executorId) continue;
      const name = this.findExecutor(assignment.executorId)?.name ?? "(已删除)";
      const group = byExecutor.get(assignment.executorId) ?? {
        executorId: assignment.executorId,
        executorName: name,
        rows: [],
        ...emptyTotals(),
      };
      const line: BillingLine = {
        assignmentId: assignment.id,
        ticketId: assignment.ticketId,
        title: assignment.title,
        executorId: assignment.executorId,
        executorName: name,
        submittedAt: result.submittedAt,
        status: assignment.status,
        usage: result.usage,
        usageReported: result.usageReported,
        review: assignment.review,
      };
      group.rows.push(line);
      addLine(group, line);
      byExecutor.set(assignment.executorId, group);
    }
    const groups = [...byExecutor.values()].sort((a, b) =>
      a.executorName.localeCompare(b.executorName, "zh-CN"),
    );
    for (const group of groups) {
      group.rows.sort((a, b) => (a.submittedAt < b.submittedAt ? 1 : a.submittedAt > b.submittedAt ? -1 : 0));
      group.costUsd = roundUsd(group.costUsd);
    }
    const totals = emptyTotals();
    for (const group of groups) {
      totals.lines += group.lines;
      totals.minutes += group.minutes;
      totals.costUsd += group.costUsd;
      totals.tokens += group.tokens;
      totals.unreported += group.unreported;
      totals.checked += group.checked;
      totals.disputed += group.disputed;
    }
    totals.costUsd = roundUsd(totals.costUsd);
    return { month: wanted, generatedAt: nowIso(), groups, totals };
  }

  /**
   * A person's verdict on one bill line: 已核 when the self-report matches the invoice they were
   * sent, 有异议 when it does not, and back to open. Only a task with a result has a line to
   * judge; nothing here changes the run or its usage numbers — the verdict is a record of the
   * check, never a rewrite of what the executor reported.
   */
  async reviewAssignment(
    assignmentId: string,
    input: { status: ReviewStatus | "open"; note: string; actor: string },
    ip: string,
  ): Promise<Assignment> {
    return this.withLock(async () => {
      const assignment = this.doc.assignments.find((item) => item.id === assignmentId);
      if (!assignment) throw new GatewayError(404, "assignment_not_found", "没有这个任务。");
      if (!assignment.result) {
        throw new GatewayError(
          409,
          "no_result",
          "这个任务还没有提交成果，账单上没有它的一行，无核对。",
        );
      }
      const note = input.note.trim().slice(0, 2000);
      const now = nowIso();
      const review: AssignmentReview | null =
        input.status === "open" ? null : { status: input.status, at: now, by: input.actor, note };
      assignment.review = review;
      assignment.updatedAt = now;
      this.audit({
        kind: "assignment",
        actor: input.actor,
        action: "billing.review",
        target: assignment.id,
        detail: `${assignment.ticketId} · ${review === null ? "撤回核对" : review.status === "checked" ? "已核" : "有异议"}${note ? `：${note.slice(0, 120)}` : ""}`,
        ip,
      });
      await this.commit();
      return assignment;
    });
  }

  /**
   * The executor finished but stops for a person: `awaiting_approval` holds **no lease** and no
   * task timeout runs, so a 30-minute lease and a confirmation that takes hours no longer
   * conflict. The window `approvalTimeoutMinutes` only governs how long the wait may last.
   */
  async requestApproval(
    executor: Executor,
    assignmentId: string,
    input: { expectedVersion?: number; externalRunId?: string; reason: string; summary: string },
    ip: string,
  ): Promise<Assignment> {
    return this.withLock(async () => {
      const assignment = this.requireOwned(executor.id, assignmentId);
      if ((input.expectedVersion !== undefined && input.expectedVersion !== assignment.version) ||
          (input.externalRunId && input.externalRunId !== assignment.currentRunId))
        throw new GatewayError(409,"version_conflict","任务已变化，拒绝旧执行回传。");
      if (assignment.status !== "in_progress" && assignment.status !== "claimed") {
        throw new GatewayError(
          409,
          "not_running",
          `任务当前状态是「${assignment.status}」，不能申请人工确认。`,
        );
      }
      if (assignment.approval?.grantedAt && !assignment.approval.tokenHash) {
        // already granted and already used → nothing to wait for
        throw new GatewayError(409, "already_approved", "这次成果已经批准过了。");
      }
      const now = nowIso();
      const deadlineAt = new Date(
        Date.now() + this.doc.settings.approvalTimeoutMinutes * 60_000,
      ).toISOString();
      assignment.status = "awaiting_approval";
      assignment.version += 1;
      assignment.updatedAt = now;
      assignment.leaseUntil = null;
      assignment.approval = {
        requestedAt: now,
        reason: input.reason.trim().slice(0, 4000),
        summary: input.summary.trim().slice(0, 4000),
        deadlineAt,
        grantedAt: null,
        grantedBy: null,
        note: "",
        tokenHash: null,
        tokenHint: null,
      };
      const run = this.doc.runs.find((item) => item.id === assignment.currentRunId);
      if (run) {
        run.status = "awaiting_approval";
        run.lastSeenAt = now;
      }
      this.audit({
        kind: "assignment",
        actor: executor.id,
        action: "assignment.approval_requested",
        target: assignment.id,
        detail: `${assignment.ticketId} · 等待人工确认（到 ${deadlineAt}）· ${input.reason.slice(0, 160)}`,
        ip,
      });
      await this.commit();
      return assignment;
    });
  }

  /**
   * A person approves: a one-time token bound to this assignment and its current version is
   * issued, the lease and the task deadline start fresh, and the executor gets an event.
   */
  async grantApproval(
    assignmentId: string,
    input: { note: string; actor: string },
    ip: string,
  ): Promise<{ assignment: Assignment; approvalToken: string; expiresAt: string }> {
    return this.withLock(async () => {
      const assignment = this.doc.assignments.find((item) => item.id === assignmentId);
      if (!assignment) throw new GatewayError(404, "assignment_not_found", "没有这个任务。");
      const regrant = assignment.status === "in_progress" && assignment.approval !== null && assignment.result === null;
      if (assignment.status !== "awaiting_approval" && !regrant) {
        throw new GatewayError(
          409,
          "not_awaiting_approval",
          "只有「待人工审批」的任务可以批准（或批准后尚未提交的任务可以重新批准）。",
        );
      }
      const executor = this.requireExecutor(assignment.executorId);
      if (executor.status !== "active") {
        throw new GatewayError(
          409,
          "executor_not_active",
          "该执行器当前不是「已授权」，批准前先启用它。",
        );
      }
      const token = `apr_${randomBytes(18).toString("hex")}`;
      const now = nowIso();
      assignment.status = "in_progress";
      assignment.version += 1;
      assignment.updatedAt = now;
      assignment.leaseUntil = new Date(
        Date.now() + this.doc.settings.leaseMinutes * 60_000,
      ).toISOString();
      assignment.expiresAt = new Date(
        Date.now() + this.doc.settings.taskTimeoutMinutes * 60_000,
      ).toISOString();
      const record: ApprovalRecord = assignment.approval ?? {
        requestedAt: now,
        reason: "",
        summary: "",
        deadlineAt: now,
        grantedAt: null,
        grantedBy: null,
        note: "",
        tokenHash: null,
        tokenHint: null,
      };
      record.grantedAt = now;
      record.grantedBy = input.actor;
      record.note = input.note.slice(0, 4000);
      record.tokenHash = sha256(token);
      record.tokenHint = token.slice(-6);
      record.deadlineAt = assignment.expiresAt;
      assignment.approval = record;
      const run = this.doc.runs.find((item) => item.id === assignment.currentRunId);
      if (run) {
        run.status = "running";
        run.lastSeenAt = now;
      }
      this.approvalTokens.set(assignment.id, { token, version: assignment.version, at: Date.now() });
      this.emit({
        executorId: executor.id,
        type: "task.approval_granted",
        assignment,
        message: `公司已批准提交：${assignment.ticketId}（版本 ${assignment.version}）`,
      });
      this.audit({
        kind: "assignment",
        actor: input.actor,
        action: "assignment.approval_granted",
        target: assignment.id,
        detail: `${assignment.ticketId} · 版本 ${assignment.version}${input.note ? ` · ${input.note.slice(0, 120)}` : ""}`,
        ip,
      });
      await this.commit();
      return { assignment, approvalToken: token, expiresAt: assignment.expiresAt ?? now };
    });
  }

  /** What the executor sees while it waits: granted or not, and the token once granted. */
  approvalState(assignment: Assignment): {
    status: AssignmentStatus;
    requested: boolean;
    granted: boolean;
    deadlineAt: string | null;
    grantedAt: string | null;
    note: string;
    token: string | null;
  } {
    const held = this.approvalTokens.get(assignment.id);
    const fresh = held && Date.now() - held.at < APPROVAL_TOKEN_MS ? held.token : null;
    return {
      status: assignment.status,
      requested: assignment.approval !== null,
      granted: Boolean(assignment.approval?.grantedAt),
      deadlineAt: assignment.approval?.deadlineAt ?? null,
      grantedAt: assignment.approval?.grantedAt ?? null,
      note: assignment.approval?.note ?? "",
      token: assignment.approval?.tokenHash ? fresh : null,
    };
  }

  /**
   * Asks the executor to start a session now. A person does it with `trigger: "manual"`; the
   * gateway itself does it when a task is assigned to an event-driven executor. `starting` is
   * the visible answer: the task is out of the queue and waiting for a claim.
   */
  async requestLaunch(
    assignmentId: string,
    input: { trigger: LaunchRequest["trigger"]; by: string; note: string },
    ip: string,
  ): Promise<Assignment> {
    return this.withLock(async () => {
      const assignment = this.doc.assignments.find((item) => item.id === assignmentId);
      if (!assignment) throw new GatewayError(404, "assignment_not_found", "没有这个任务。");
      if (!CLAIMABLE.includes(assignment.status)) {
        throw new GatewayError(
          409,
          "not_launchable",
          `任务当前状态是「${assignment.status}」，不能启动新会话。`,
        );
      }
      if (this.doc.settings.emergencyStop) {
        throw new GatewayError(503, "emergency_stop", "公司已紧急停用外部执行。");
      }
      const executor = this.requireExecutor(assignment.executorId);
      if (executor.status !== "active") {
        throw new GatewayError(409, "executor_not_active", "该执行器尚未激活或已被停用。");
      }
      const now = nowIso();
      assignment.status = "starting";
      assignment.version += 1;
      assignment.updatedAt = now;
      assignment.launch = {
        id: newId("lnc", 3),
        at: now,
        by: input.by,
        trigger: input.trigger,
        ackBy: new Date(Date.now() + executor.runtime.launchAckSeconds * 1000).toISOString(),
        sessionId: executor.runtime.resumeSession ? assignment.lastExternalSessionId : null,
      };
      this.emit({
        executorId: executor.id,
        type: "task.launch",
        assignment,
        message: `${input.trigger === "manual" ? "人工要求立即启动" : "启动请求"}：${assignment.ticketId}`,
      });
      this.audit({
        kind: "assignment",
        actor: input.by,
        action: "assignment.launch_requested",
        target: assignment.id,
        detail: `${assignment.ticketId} · ${input.trigger}${input.note ? ` · ${input.note.slice(0, 120)}` : ""}`,
        ip,
      });
      await this.commit();
      return assignment;
    });
  }

  /** Returns a stuck assignment to the queue without waiting for a lease to run out. */
  async recoverAssignment(
    assignmentId: string,
    input: { reason: string; actor: string },
    ip: string,
  ): Promise<Assignment> {
    return this.withLock(async () => {
      const assignment = this.doc.assignments.find((item) => item.id === assignmentId);
      if (!assignment) throw new GatewayError(404, "assignment_not_found", "没有这个任务。");
      if (!["starting", "claimed", "in_progress", "awaiting_approval"].includes(assignment.status)) {
        throw new GatewayError(
          409,
          "not_recoverable",
          `任务当前状态是「${assignment.status}」，不需要恢复。`,
        );
      }
      const now = nowIso();
      const run = this.doc.runs.find((item) => item.id === assignment.currentRunId);
      if (run) {
        run.endedAt = now;
        run.status = "failed";
        run.lastSeenAt = now;
      }
      assignment.currentRunId = null;
      assignment.leaseUntil = null;
      assignment.launch = null;
      assignment.status = "pending";
      assignment.version += 1;
      assignment.updatedAt = now;
      assignment.failure = {
        at: now,
        reason: input.reason.trim().slice(0, 2000) || "人工回收：执行器没有继续推进。",
      };
      const executor = this.findExecutor(assignment.executorId);
      if (executor) {
        this.emit({
          executorId: executor.id,
          type: "task.released",
          assignment,
          message: "公司把任务放回待领取，可以重新启动。",
        });
      }
      this.audit({
        kind: "assignment",
        actor: input.actor,
        action: "assignment.recovered",
        target: assignment.id,
        detail: assignment.failure.reason,
        ip,
      });
      await this.commit();
      return assignment;
    });
  }

  private validateArtifactPath(executor: Executor, assignment: Assignment, raw: string): void {
    const file = path.resolve(raw);
    const artifactRoot = path.resolve(this.artifactsDir, executor.id, assignment.id).toLowerCase();
    const lower = file.toLowerCase();
    const insideArtifacts = lower === artifactRoot || lower.startsWith(`${artifactRoot}${path.sep}`);
    const insideScopes = executor.scopes.dirs.some((dir) => {
      const root = path.resolve(dir).toLowerCase();
      return lower === root || lower.startsWith(`${root}${path.sep}`);
    });
    if (!insideArtifacts && !insideScopes) {
      throw new GatewayError(
        400,
        "artifact_out_of_scope",
        `交付物路径不在授权目录内：${raw}`,
        "只能使用任务返回的 artifactDir 或本执行器授权目录。",
      );
    }
  }

  async reportFailure(
    executor: Executor,
    assignmentId: string,
    input: { expectedVersion?: number; externalRunId?: string; reason: string },
    ip: string,
  ): Promise<Assignment> {
    return this.withLock(async () => {
      const assignment = this.requireOwned(executor.id, assignmentId);
      if ((input.expectedVersion !== undefined && input.expectedVersion !== assignment.version) ||
          (input.externalRunId && input.externalRunId !== assignment.currentRunId))
        throw new GatewayError(409,"version_conflict","任务已变化，拒绝旧执行回传。");
      if (!["starting", "in_progress", "claimed", "rework"].includes(assignment.status)) {
        throw new GatewayError(409, "not_running", `任务当前状态是「${assignment.status}」，不能上报失败。`);
      }
      const reason = input.reason.trim();
      if (reason.length === 0) throw new GatewayError(400, "reason_required", "失败原因不能为空。");
      const now = nowIso();
      assignment.status = "failed";
      assignment.version += 1;
      assignment.updatedAt = now;
      assignment.leaseUntil = null;
      assignment.failure = { at: now, reason: reason.slice(0, 2000) };
      const run = this.doc.runs.find((item) => item.id === assignment.currentRunId);
      if (run) {
        run.endedAt = now;
        run.status = "failed";
        run.lastSeenAt = now;
      }
      assignment.currentRunId = null;
      this.audit({
        kind: "assignment",
        actor: executor.id,
        action: "assignment.failed",
        target: assignment.id,
        detail: reason.slice(0, 200),
        ip,
      });
      await this.commit();
      return assignment;
    });
  }

  /**
   * Derived consistency report between the gateway assignment and its native ticket result.
   * It never writes a ticket. `ready_for_gateway_accept` can be repaired through acceptAssignment;
   * `awaiting_native_write` must be completed by a signed-in page or CEO through the native API.
   */
  async acceptanceReport(): Promise<{
    generatedAt: string;
    counts: Record<string, number>;
    findings: Array<{
      assignmentId: string;
      ticketId: string;
      executorId: string;
      status: AssignmentStatus;
      code: string;
      label: string;
      repairable: boolean;
      nativeStatus: string | null;
    }>;
  }> {
    const native = await this.tickets(true);
    const byTicket = new Map(native.tickets.map((ticket) => [ticket.ticketId, ticket]));
    const clean = (value: string) => value.trim().replace(/\r\n/g, "\n");
    const findings: Array<{
      assignmentId: string;
      ticketId: string;
      executorId: string;
      status: AssignmentStatus;
      code: string;
      label: string;
      repairable: boolean;
      nativeStatus: string | null;
    }> = [];
    for (const assignment of this.doc.assignments) {
      if (!["submitted", "accepted"].includes(assignment.status) || !assignment.result) continue;
      const ticket = byTicket.get(assignment.ticketId) ?? null;
      const summary = clean(assignment.result.summary);
      const written = clean(ticket?.result ?? "");
      const matches = Boolean(summary && (written === summary || written.startsWith(`${summary}\n\n验收备注：`)));
      let code: string;
      let label: string;
      let repairable = false;
      if (!this.hasHistory(assignment) || native.tickets.filter(t => t.ticketId === assignment.ticketId).length > 1) {
        code = "history_incomplete";
        label = "执行记录不完整或原单重复，需人工核对";
      } else if (!ticket || ticket.status !== "done") {
        code = assignment.status === "accepted" ? "accepted_native_open" : "awaiting_native_write";
        label = assignment.status === "accepted" ? "网关已验收，原单未完成" : "待回写原生工单";
      } else if (!matches) {
        code = assignment.status === "accepted" ? "accepted_result_mismatch" : "native_result_mismatch";
        label = assignment.status === "accepted" ? "网关已验收，原单成果不一致" : "原单已完成，成果待核对";
      } else if (assignment.status === "submitted") {
        code = "ready_for_gateway_accept";
        label = "原单已完成，可同步网关验收";
        repairable = true;
      } else {
        code = "closed";
        label = "双边已闭环";
      }
      findings.push({
        assignmentId: assignment.id,
        ticketId: assignment.ticketId,
        executorId: assignment.executorId,
        status: assignment.status,
        code,
        label,
        repairable,
        nativeStatus: ticket?.status ?? null,
      });
    }
    const counts: Record<string, number> = {};
    for (const finding of findings) counts[finding.code] = (counts[finding.code] ?? 0) + 1;
    return { generatedAt: nowIso(), counts, findings };
  }

  /** Repairs only the gateway half when the native ticket is already done and matches. */
  async reconcileAcceptance(
    assignmentId: string,
    input: { note: string; actor: string },
    ip: string,
  ): Promise<{ repaired: boolean; assignment: Assignment }> {
    const assignment = this.doc.assignments.find((item) => item.id === assignmentId);
    if (!assignment) throw new GatewayError(404, "assignment_not_found", "没有这个任务。");
    if (assignment.status === "accepted") {
      const report = await this.acceptanceReport();
      const finding = report.findings.find((item) => item.assignmentId === assignmentId);
      if (finding?.code === "closed") return { repaired: false, assignment };
      throw new GatewayError(
        409,
        finding?.code ?? "acceptance_state_unknown",
        finding?.label ?? "任务验收状态无法核对。",
      );
    }
    if (assignment.status !== "submitted") {
      throw new GatewayError(409, "not_submitted", "只有待验收任务可以同步验收。");
    }
    const updated = await this.acceptAssignment(
      assignmentId,
      { note: input.note, actor: input.actor },
      ip,
    );
    return { repaired: true, assignment: updated };
  }

  async acceptAssignment(
    assignmentId: string,
    input: { note: string; actor: string; version?: number },
    ip: string,
  ): Promise<Assignment> {
    return this.withLock(async () => {
      const assignment = this.doc.assignments.find((item) => item.id === assignmentId);
      if (!assignment) throw new GatewayError(404, "assignment_not_found", "没有这个任务。");
      const repair=assignment.status==="accepted";
      if ((!repair && assignment.status!=="submitted") || !assignment.result || (input.version!==undefined && input.version!==assignment.version))
        throw new GatewayError(409,"not_submitted","交付状态或版本已改变，刷新后重试。");
      const tickets=(await this.tickets(true)).tickets;
      if (!this.hasHistory(assignment) || tickets.filter(t => t.ticketId === assignment.ticketId).length > 1)
        throw new GatewayError(409,"history_incomplete","领取、提交记录不完整或原单重复，请人工核对。");
      const native=tickets.find(t=>t.ticketId===assignment.ticketId);
      const summary=assignment.result.summary.trim().replace(/\r\n/g,"\n");
      const written=native?.result.trim().replace(/\r\n/g,"\n");
      if (native?.status!=="done" || !summary || !(written===summary || written?.startsWith(summary+"\n\n验收备注：")))
        throw new GatewayError(409,"native_write_required","请先通过原生工单接口回写本次成果并标记完成，再确认验收。");
      if (repair) return assignment;
      const parent=this.doc.assignments.find(a=>a.id===assignment.parentAssignmentId);
      if (assignment.parentAssignmentId && (!parent || parent.status!=="waiting" ||
          parent.collaboration?.childId!==assignment.id || native.parent!==parent.ticketId ||
          !tickets.some(t=>t.ticketId===parent.ticketId && !["done","rejected","cancelled"].includes(t.status))))
        throw new GatewayError(409,"parent_changed","协作主单已变化，无法继续。");
      if (parent) this.resumeAfterHelp(parent, "协作子单 "+native.ticketId+" 已验收。\n"+summary,input.actor,ip);
      assignment.status = "accepted";
      assignment.version += 1;
      assignment.updatedAt = nowIso();
      assignment.feedback.push({
        at: nowIso(),
        by: input.actor,
        decision: "accept",
        note: input.note.slice(0, 4000),
      });
      this.audit({
        kind: "assignment",
        actor: input.actor,
        action: "assignment.accepted",
        target: assignment.id,
        detail: `${assignment.ticketId} 验收通过`,
        ip,
      });
      await this.commit();
      return assignment;
    });
  }

  async reworkAssignment(
    assignmentId: string,
    input: { note: string; actor: string },
    ip: string,
  ): Promise<Assignment> {
    return this.withLock(async () => {
      const assignment = this.doc.assignments.find((item) => item.id === assignmentId);
      if (!assignment) throw new GatewayError(404, "assignment_not_found", "没有这个任务。");
      if (assignment.parentAssignmentId && assignment.status==="accepted")
        throw new GatewayError(409,"already_resumed","主任务已接收协作成果，请在主单发起返工。");
      if (!["submitted", "accepted"].includes(assignment.status)) {
        throw new GatewayError(409, "not_reviewable", "只有已提交或已验收的任务可以返工。");
      }
      const note = input.note.trim();
      if (note.length === 0) throw new GatewayError(400, "note_required", "返工必须写清要改什么。");
      const now = nowIso();
      assignment.status = "rework";
      assignment.version += 1;
      assignment.updatedAt = now;
      assignment.leaseUntil = null;
      assignment.result = null;
      assignment.review = null;
      assignment.submittedAt = null;
      assignment.approval = null;
      assignment.launch = null;
      assignment.expiresAt = new Date(
        Date.now() + this.doc.settings.taskTimeoutMinutes * 60_000,
      ).toISOString();
      assignment.feedback.push({ at: now, by: input.actor, decision: "rework", note: note.slice(0, 4000) });
      const executor = this.findExecutor(assignment.executorId);
      if (executor && (executor.runtime.mode === "event" || executor.runtime.mode === "session-resume")) {
        // An event-driven executor wakes on this; in session-resume mode it continues the
        // previous session instead of starting from zero.
        const resume = executor.runtime.resumeSession ? assignment.lastExternalSessionId : null;
        this.emit({
          executorId: executor.id,
          type: "task.rework",
          assignment,
          message: `返工：${assignment.ticketId}${resume ? `（续用会话 ${resume}）` : ""} · ${note.slice(0, 120)}`,
        });
      }
      this.audit({
        kind: "assignment",
        actor: input.actor,
        action: "assignment.rework",
        target: assignment.id,
        detail: note.slice(0, 200),
        ip,
      });
      await this.commit();
      return assignment;
    });
  }

  async cancelAssignment(
    assignmentId: string,
    input: { reason: string; actor: string },
    ip: string,
  ): Promise<Assignment> {
    return this.withLock(async () => {
      const assignment = this.doc.assignments.find((item) => item.id === assignmentId);
      if (!assignment) throw new GatewayError(404, "assignment_not_found", "没有这个任务。");
      if (["accepted", "cancelled"].includes(assignment.status)) {
        throw new GatewayError(409, "terminal", "已经结束的任务不能再取消。");
      }
      const now = nowIso();
      if (assignment.status==="waiting" && (this.doc.assignments.some(c=>c.id===assignment.collaboration?.childId && ASSIGNMENT_OPEN.includes(c.status)) || (assignment.collaboration?.reservedUntil??0)>Date.now()))
        throw new GatewayError(409,"active_child","请先结束协作子任务，再取消主任务。");
      assignment.status = "cancelled";
      assignment.version += 1;
      assignment.updatedAt = now;
      assignment.leaseUntil = null;
      assignment.launch = null;
      assignment.approval = null;
      this.approvalTokens.delete(assignment.id);
      const run = this.doc.runs.find((item) => item.id === assignment.currentRunId);
      if (run) {
        run.endedAt = now;
        run.status = "failed";
      }
      assignment.currentRunId = null;
      assignment.failure = { at: now, reason: input.reason.slice(0, 2000) || "已取消" };
      const owner = this.findExecutor(assignment.executorId);
      if (owner) {
        this.emit({
          executorId: owner.id,
          type: "task.cancelled",
          assignment,
          message: `公司取消了任务：${assignment.ticketId}`,
        });
      }
      this.audit({
        kind: "assignment",
        actor: input.actor,
        action: "assignment.cancelled",
        target: assignment.id,
        detail: input.reason.slice(0, 200),
        ip,
      });
      await this.commit();
      return assignment;
    });
  }

  /** Lease, launch, approval and task timeouts. Returns true when something changed. */
  sweep(): boolean {
    const now = Date.now();
    let changed = false;
    for (const assignment of this.doc.assignments) {
      // A launch request nobody answered: put the task back so a poller can still take it.
      if (assignment.status === "starting") {
        const ackBy = assignment.launch?.ackBy ?? null;
        if (ackBy === null || Date.parse(ackBy) > now) continue;
        const stamp = nowIso();
        assignment.status = "pending";
        assignment.version += 1;
        assignment.updatedAt = stamp;
        assignment.launch = null;
        assignment.failure = { at: stamp, reason: "启动请求未被确认，任务已回到待领取。" };
        this.emit({
          executorId: assignment.executorId,
          type: "task.launch_expired",
          assignment,
          message: assignment.failure.reason,
        });
        this.audit({
          kind: "assignment",
          actor: "gateway",
          action: "assignment.launch_expired",
          target: assignment.id,
          detail: assignment.failure.reason,
        });
        changed = true;
        continue;
      }
      // A human had the whole approval window and did not answer: recycle the work.
      if (assignment.status === "awaiting_approval") {
        const deadline = assignment.approval?.deadlineAt ?? null;
        if (deadline !== null && Date.parse(deadline) > now) continue;
        const stamp = nowIso();
        const run = this.doc.runs.find((item) => item.id === assignment.currentRunId);
        if (run) {
          run.endedAt = stamp;
          run.status = "failed";
          run.lastSeenAt = stamp;
        }
        assignment.currentRunId = null;
        assignment.leaseUntil = null;
        assignment.version += 1;
        assignment.updatedAt = stamp;
        assignment.status = "expired";
        assignment.failure = { at: stamp, reason: "人工确认超时，任务已回收，可重新领取。" };
        this.emit({
          executorId: assignment.executorId,
          type: "task.approval_expired",
          assignment,
          message: assignment.failure.reason,
        });
        this.audit({
          kind: "assignment",
          actor: "gateway",
          action: "assignment.approval_expired",
          target: assignment.id,
          detail: assignment.failure.reason,
        });
        changed = true;
        continue;
      }
      if (assignment.status !== "claimed" && assignment.status !== "in_progress") continue;
      const leaseExpired =
        assignment.leaseUntil !== null && Date.parse(assignment.leaseUntil) < now;
      const taskExpired = assignment.expiresAt !== null && Date.parse(assignment.expiresAt) < now;
      if (!leaseExpired && !taskExpired) continue;
      const run = this.doc.runs.find((item) => item.id === assignment.currentRunId);
      if (run) {
        run.endedAt = nowIso();
        run.status = "failed";
        run.lastSeenAt = nowIso();
      }
      assignment.currentRunId = null;
      assignment.leaseUntil = null;
      assignment.version += 1;
      assignment.updatedAt = nowIso();
      if (taskExpired) {
        assignment.status = "failed";
        assignment.failure = { at: nowIso(), reason: "任务超过最长执行时间，已判定失败。" };
      } else {
        assignment.status = "expired";
        assignment.failure = { at: nowIso(), reason: "租约过期：执行器未按要求续租。" };
      }
      this.emit({
        executorId: assignment.executorId,
        type: "task.lease_expired",
        assignment,
        message: assignment.failure.reason,
      });
      this.audit({
        kind: "assignment",
        actor: "gateway",
        action: taskExpired ? "assignment.timeout" : "assignment.lease_expired",
        target: assignment.id,
        detail: assignment.failure.reason,
      });
      changed = true;
    }
    return changed;
  }

  costCapReached(): boolean {
    const cap = this.doc.settings.costCapUsdPerDay;
    if (cap <= 0) return false;
    return this.todayUsage().costUsd >= cap;
  }

  todayUsage(): Usage {
    const day = new Date().toISOString().slice(0, 10);
    const total: Usage = { ...EMPTY_USAGE };
    for (const run of this.doc.runs) {
      if (!run.startedAt.startsWith(day)) continue;
      total.minutes += run.usage.minutes;
      total.costUsd += run.usage.costUsd;
      total.tokens += run.usage.tokens;
    }
    return total;
  }

  /** Idempotency for the external protocol: the same key never runs the same mutation twice. */
  async idempotent(key: string | null, fn: () => Promise<{ status: number; body: unknown }>): Promise<{
    status: number;
    body: unknown;
    replayed: boolean;
  }> {
    if (!key) {
      const result = await fn();
      return { ...result, replayed: false };
    }
    const hit = this.idempotency.get(key);
    if (hit && Date.now() - hit.at < IDEMPOTENCY_MS) {
      return { status: hit.status, body: hit.body, replayed: true };
    }
    const result = await fn();
    this.idempotency.set(key, { at: Date.now(), status: result.status, body: result.body });
    if (this.idempotency.size > 400) {
      const oldest = [...this.idempotency.entries()].sort((a, b) => a[1].at - b[1].at)[0];
      if (oldest) this.idempotency.delete(oldest[0]);
    }
    return { ...result, replayed: false };
  }

  artifactDirFor(executorId: string, assignmentId: string): string {
    return path.join(this.artifactsDir, executorId, assignmentId);
  }

  async ensureArtifactDir(executorId: string, assignmentId: string): Promise<string> {
    const dir = this.artifactDirFor(executorId, assignmentId);
    await mkdir(dir, { recursive: true });
    return dir;
  }

  // -------------------------------------------------------------------- CEO

  /** Wakes the native CEO about a submission, throttled and de-duplicated. */
  async wakeCeo(
    input: { assignmentId: string; reason: string; actor: string },
    ip: string,
  ): Promise<{ woken: boolean; sessionId: string | null; skipped: string | null }> {
    const already = this.doc.ceoWakes.find(
      (item) => item.assignmentId === input.assignmentId && item.reason === "submitted",
    );
    if (already && input.reason === "submitted") {
      return { woken: false, sessionId: null, skipped: "该成果已经通知过 CEO。" };
    }
    const throttled = this.ceoThrottle();
    if (throttled) return { woken: false, sessionId: null, skipped: throttled };
    const assignment = this.doc.assignments.find((item) => item.id === input.assignmentId);
    const text = assignment
      ? [
          "【Agent Gateway】外部执行器提交了成果，等待验收。",
          `工单：${assignment.ticketId} · ${assignment.title}`,
          `任务：${assignment.id}（第 ${assignment.attempt} 次领取）`,
          `请打开应用中心的「公司总控台」→「任务中心」查看成果并验收或返工。`,
          "这条消息只是一次通知：不要新建工单、不要在频道里广播；一切经营动作仍走原生工单。",
        ].join("\n")
      : "【Agent Gateway】有新的外部成果等待验收。";
    return this.wakeCeoWith(text, { reason: input.reason, assignmentId: input.assignmentId, actor: input.actor }, ip);
  }

  /**
   * Wakes the native CEO about one meaningful activity run (「A＋过滤条件」): an executor's
   * chat run that did real work or gave a substantive answer — never small talk, and only for
   * runs the executor marked `meaningful: true`. Same throttle as submissions; one run wakes
   * at most once (de-duplicated on the activity id).
   */
  async wakeCeoForActivity(
    activity: ActivityRun,
    actor: string,
    ip: string,
  ): Promise<{ woken: boolean; sessionId: string | null; skipped: string | null }> {
    const already = this.doc.ceoWakes.find(
      (item) => item.reason === "activity" && item.activityId === activity.id,
    );
    if (already) return { woken: false, sessionId: null, skipped: "这条运行动态已经通知过 CEO。" };
    const throttled = this.ceoThrottle() ?? this.ceoActivityCap();
    if (throttled) return { woken: false, sessionId: null, skipped: throttled };
    const executor = this.findExecutor(activity.executorId);
    const statusLabel = ACTIVITY_STATUS_LABELS[activity.status] ?? activity.status;
    const tokens = Math.round(activity.usage.tokens);
    // 唤醒消息里的摘要放宽到 2000 字并保留换行（被唤醒的 CEO 会话是受限沙箱，shell 不可用，
    // 关键内容要能直接从消息读到）。超过上限才截断，并提示到「运行动态」看全文。
    const clip = (value: string): string =>
      value.length > WAKE_ACTIVITY_SUMMARY_LIMIT
        ? `${value.slice(0, WAKE_ACTIVITY_SUMMARY_LIMIT)}…（已截断，全文见运行动态）`
        : value;
    const summary = clip(activity.summary.trim());
    const outcome = activity.error
      ? `结果摘要：${summary || "(无文本)"}\n失败原因：${clip(activity.error.trim())}`
      : `结果摘要：${summary || "(无文本)"}`;
    const text = [
      "【Agent Gateway】外部执行器刚完成一轮对话，有实际产出，向你汇报。",
      `执行器：${executor?.name ?? activity.executorId}（${activity.executorId}）`,
      `运行动态 ID：${activity.id}`,
      `模型：${activity.model || "未知"} · 结果：${statusLabel} · 工具调用 ${activity.toolCallCount} 次 · ${tokens} tokens`,
      outcome,
      `查看全文与明细：应用中心 → 公司总控台 → 运行动态（找到运行动态 ID 为 ${activity.id} 的这一条，点击展开）。`,
      "需要跟进就按原生流程处理。",
      "这条消息只是一次汇报：不要新建工单、不要在频道里广播；一切经营动作仍走原生工单。",
    ].join("\n");
    return this.wakeCeoWith(
      text,
      { reason: "activity", assignmentId: "", activityId: activity.id, actor },
      ip,
    );
  }

  /** The shared CEO-notify throttle: one wake per `ceoNotifyThrottleMinutes`, any reason. */
  private ceoThrottle(): string | null {
    const settings = this.doc.settings;
    const last = this.doc.ceoWakes[this.doc.ceoWakes.length - 1];
    if (!last) return null;
    const age = Date.now() - Date.parse(last.at);
    if (age < settings.ceoNotifyThrottleMinutes * 60_000) {
      return `距上次唤醒不足 ${settings.ceoNotifyThrottleMinutes} 分钟，已节流。`;
    }
    return null;
  }

  /** Every wake is a paid session, so chat activity gets a small daily allowance of its own. */
  private ceoActivityCap(): string | null {
    const cap = this.doc.settings.ceoActivityWakesPerDay;
    const since = Date.now() - 86_400_000;
    const used = this.doc.ceoWakes.filter((w) => w.reason === "activity" && Date.parse(w.at) > since).length;
    return used >= cap ? `24 小时内由运行动态唤醒已达 ${cap} 次上限。` : null;
  }

  /** Opens a CEO session, sends the notification and records the wake (audit + ceoWakes). */
  private async wakeCeoWith(
    text: string,
    meta: { reason: string; assignmentId: string; activityId?: string; actor: string },
    ip: string,
  ): Promise<{ woken: boolean; sessionId: string | null; skipped: string | null }> {
    const settings = this.doc.settings;
    try {
      const session = await this.host.createSession({ agentId: settings.ceoAgentId });
      const {sessionId} = await this.host.run(session.sessionId, [{ text }]);
      await this.withLock(async () => {
        this.doc.ceoWakes.push({
          at: nowIso(),
          reason: meta.reason,
          sessionId,
          assignmentId: meta.assignmentId,
          ...(meta.activityId ? { activityId: meta.activityId } : {}),
        });
        if (this.doc.ceoWakes.length > 50) this.doc.ceoWakes.splice(0, this.doc.ceoWakes.length - 50);
        this.audit({
          kind: "ceo",
          actor: meta.actor,
          action: "ceo.woken",
          target: settings.ceoAgentId,
          detail: `session ${sessionId}${meta.activityId ? ` · activity ${meta.activityId}` : ""}`,
          ip,
        });
        await this.commit();
      });
      return { woken: true, sessionId, skipped: null };
    } catch (err) {
      this.host.log(`[agent-gateway] wake CEO failed: ${String(err)}`);
      return { woken: false, sessionId: null, skipped: "唤醒 CEO 失败，请检查 CEO 是否在职。" };
    }
  }

  // --------------------------------------------------------------- business

  async businessOverview(): Promise<Record<string, unknown>> {
    const [plan, native] = await Promise.all([this.projectPlan(), this.tickets(true)]);
    const statusByTicket = new Map(native.tickets.map((ticket) => [ticket.ticketId, ticket.status]));
    const moneyTotals = (goalId: string, status: "confirmed" | "estimated") => {
      const totals: Record<string, { revenue: number; saving: number }> = {};
      for (const row of this.doc.businessOutcomes.filter((item) => item.goalId === goalId && item.status === status)) {
        const bucket = (totals[row.currency] ??= { revenue: 0, saving: 0 });
        bucket[row.kind] += row.amount;
      }
      for (const bucket of Object.values(totals)) {
        bucket.revenue = roundUsd(bucket.revenue);
        bucket.saving = roundUsd(bucket.saving);
      }
      return totals;
    };
    const goals = this.doc.businessGoals.map((goal) => {
      const project = goal.projectId
        ? plan.projects.find((item) => item.id === goal.projectId) ?? null
        : null;
      const projectTasks = goal.projectId
        ? plan.tasks.filter((item) => item.projectId === goal.projectId)
        : [];
      const tickets = projectTasks.map((task) => ({
        ticketId: task.ticketId,
        status: statusByTicket.get(task.ticketId) ?? "missing",
        milestoneId: task.milestoneId,
        dependencies: task.dependencies,
      }));
      const openDependencies = [
        ...new Set(
          tickets.flatMap((ticket) =>
            ticket.dependencies.filter(
              (dependency) => statusByTicket.get(dependency) !== "done",
            ),
          ),
        ),
      ];
      const ticketIds = new Set(tickets.map((ticket) => ticket.ticketId));
      const relevant = this.doc.assignments.filter((item) => ticketIds.has(item.ticketId));
      const gatewayCostUsd = roundUsd(
        relevant.reduce((sum, item) => sum + (item.result?.usage.costUsd ?? 0), 0),
      );
      const recordedCostUsd = roundUsd(
        plan.costs
          .filter((item) => item.projectId === goal.projectId && item.kind === "actual")
          .reduce((sum, item) => sum + item.amountUsd, 0),
      );
      const done = tickets.filter((ticket) => ticket.status === "done").length;
      const latestRetrospective =
        this.doc.retrospectives
          .filter((item) => item.goalId === goal.id)
          .sort((left, right) => right.at.localeCompare(left.at))[0] ?? null;
      return {
        ...goal,
        project,
        tickets,
        progress: {
          done,
          total: tickets.length,
          percent: tickets.length > 0 ? Math.round((done / tickets.length) * 100) : 0,
          openDependencies,
          deliveryClosed: tickets.length > 0 && done === tickets.length,
        },
        costs: {
          gatewayReportedUsd: gatewayCostUsd,
          projectRecordedActualUsd: recordedCostUsd,
          note: "两项来自不同账本，不直接相加；同一笔自报成本可能已同步到项目中心。",
        },
        outcomes: moneyTotals(goal.id, "confirmed"),
        estimatedOutcomes: moneyTotals(goal.id, "estimated"),
        outcomeRows: this.doc.businessOutcomes
          .filter((item) => item.goalId === goal.id)
          .slice()
          .sort((left, right) => right.occurredAt.localeCompare(left.occurredAt)),
        retrospective: latestRetrospective,
        retrospectives: this.doc.retrospectives
          .filter((item) => item.goalId === goal.id)
          .slice()
          .sort((left, right) => right.at.localeCompare(left.at)),
      };
    });
    return {
      generatedAt: nowIso(),
      goals,
      plan: {
        available: plan.available,
        error: plan.error,
        revision: plan.revision,
        updatedAt: plan.updatedAt,
        projects: plan.projects.map((project) => {
          const tasks = plan.tasks.filter((task) => task.projectId === project.id);
          return {
            ...project,
            ticketCount: tasks.length,
            doneCount: tasks.filter((task) => statusByTicket.get(task.ticketId) === "done").length,
          };
        }),
        milestones: plan.milestones,
      },
    };
  }

  async createBusinessGoal(
    input: {
      title: string;
      objective: string;
      successMeasure: string;
      budgetLimit: number;
      currency: string;
      projectId: string | null;
      actor: string;
    },
    ip: string,
  ): Promise<BusinessGoal> {
    return this.withLock(async () => {
      const title = input.title.trim().slice(0, 160);
      const objective = input.objective.trim().slice(0, 4000);
      const successMeasure = input.successMeasure.trim().slice(0, 2000);
      if (!title || !objective || !successMeasure) {
        throw new GatewayError(400, "goal_fields_required", "目标标题、经营目标和验收口径均需填写。");
      }
      if (input.projectId) {
        const plan = await this.projectPlan();
        if (!plan.projects.some((item) => item.id === input.projectId)) {
          throw new GatewayError(404, "project_not_found", "项目中心没有这个项目。");
        }
      }
      const now = nowIso();
      const goal: BusinessGoal = {
        id: newId("goal", 4),
        title,
        objective,
        successMeasure,
        budgetLimit: Math.max(0, asNumber(input.budgetLimit, 0)),
        currency: input.currency === "USD" ? "USD" : "CNY",
        status: "open",
        projectId: input.projectId,
        createdBy: input.actor,
        createdAt: now,
        updatedAt: now,
        lastPlanningAt: null,
        planningCount: 0,
      };
      this.doc.businessGoals.push(goal);
      this.audit({
        kind: "business",
        actor: input.actor,
        action: "business.goal_created",
        target: goal.id,
        detail: goal.title,
        ip,
      });
      await this.commit();
      return goal;
    });
  }

  async updateBusinessGoal(
    goalId: string,
    patch: { status?: string; projectId?: string | null },
    actor: string,
    ip: string,
  ): Promise<BusinessGoal> {
    return this.withLock(async () => {
      const goal = this.doc.businessGoals.find((item) => item.id === goalId);
      if (!goal) throw new GatewayError(404, "goal_not_found", "没有这个经营目标。");
      if (patch.status !== undefined) {
        const allowed: readonly BusinessGoal["status"][] = [
          "open",
          "planning",
          "active",
          "blocked",
          "done",
          "cancelled",
        ];
        if (!allowed.includes(patch.status as BusinessGoal["status"])) {
          throw new GatewayError(400, "bad_goal_status", "经营目标状态无效。");
        }

      }
      if (patch.projectId !== undefined) {
        if (patch.projectId) {
          const plan = await this.projectPlan();
          if (!plan.projects.some((item) => item.id === patch.projectId)) {
            throw new GatewayError(404, "project_not_found", "项目中心没有这个项目。");
          }
        }
      }
      const projectId = patch.projectId === undefined ? goal.projectId : patch.projectId || null;
      if ((patch.status ?? goal.status) === "done") {
        const plan = await this.projectPlan();
        const tasks = plan.tasks.filter(t => t.projectId === projectId);
        const native = (await this.tickets(true)).tickets;
        if (!projectId || !plan.projects.some(p => p.id === projectId) || !tasks.length ||
            !this.doc.retrospectives.some(r => r.goalId === goalId && r.summary.trim()) ||
            tasks.some(task => {
              const rows = native.filter(t => t.ticketId === task.ticketId);
              if (rows.length !== 1 || rows[0].status !== "done" || !rows[0].result.trim() ||
                  !this.prerequisites(plan, task, native)) return true;
              const written = rows[0].result.trim().replace(/\r\n/g,"\n");
              return this.doc.assignments.some(a => {
                if (a.ticketId !== task.ticketId || ["cancelled","failed","expired"].includes(a.status)) return false;
                const summary = a.result?.summary.trim().replace(/\r\n/g,"\n");
                return a.status !== "accepted" || !this.hasHistory(a) || !summary ||
                  !(written === summary || written.startsWith(summary + "\n\n验收备注："));
              });
            })) throw new GatewayError(409, "goal_not_ready", "请先关联项目、完成全部原生交付与验收并登记复盘。");
      }
      goal.projectId = projectId;
      if (patch.status !== undefined) goal.status = patch.status as BusinessGoal["status"];
      goal.updatedAt = nowIso();
      this.audit({
        kind: "business",
        actor,
        action: "business.goal_updated",
        target: goal.id,
        detail: `状态 ${goal.status}${goal.projectId ? ` · 项目 ${goal.projectId}` : ""}`,
        ip,
      });
      await this.commit();
      return goal;
    });
  }

  /**
   * Explicitly hands a goal to the native CEO. This may start a model session; it is never run
   * by a timer or test. The CEO decomposes work with native company tools, not this gateway DB.
   */
  async requestGoalPlanning(
    goalId: string,
    actor: string,
    ip: string,
  ): Promise<{ goal: BusinessGoal; sessionId: string; queued: boolean }> {
    let previousStatus: BusinessGoal["status"] = "open";
    const goal = await this.withLock(async () => {
      const found = this.doc.businessGoals.find((item) => item.id === goalId);
      if (!found) throw new GatewayError(404, "goal_not_found", "没有这个经营目标。");
      if (
        found.lastPlanningAt &&
        Date.now() - Date.parse(found.lastPlanningAt) < 60_000
      ) {
        throw new GatewayError(409, "planning_recent", "这个目标刚刚已交给 CEO，请勿重复发送。");
      }
      previousStatus = found.status;
      found.status = "planning";
      found.lastPlanningAt = nowIso();
      found.planningCount += 1;
      found.updatedAt = nowIso();
      this.audit({
        kind: "business",
        actor,
        action: "business.goal_planning_requested",
        target: found.id,
        detail: `第 ${found.planningCount} 次交 CEO 拆解`,
        ip,
      });
      await this.commit();
      return found;
    });
    const text = [
      "【经营目标拆解】董事长把一个经营目标交给 CEO。",
      `目标编号：${goal.id}`,
      `目标：${goal.title}`,
      `经营结果：${goal.objective}`,
      `成功口径：${goal.successMeasure}`,
      `费用上限：${goal.budgetLimit || "未批准额外预算"} ${goal.currency}`,
      goal.projectId ? `关联项目中心项目：${goal.projectId}` : "项目中心项目：待创建并回填关联",
      "",
      "请使用 PenguinHarness 原生经营工具完成：",
      "1. 读取现有组织岗位、原生工单和项目中心；先复用已有岗位与工具，不按 AI 产品名新增员工。",
      "2. 把目标拆成有真实负责人、验收标准与前置依赖的原生工单，并在项目中心登记项目/里程碑/依赖。",
      "3. 需要外部执行时，仅使用已授权的公司总控台执行器；先核对能力、在线状态、预算与审批边界。",
      "4. 外发、发布、付款、账号和生产变更继续单独请董事长批准。",
      "5. 完成后把项目编号、工单编号、前置关系和未决风险写进原生经营记录，不要仅在对话里声称完成。",
    ].join("\n");
    try {
      const session = await this.host.createSession({ agentId: this.doc.settings.ceoAgentId });
      const run = await this.host.run(session.sessionId, [{ text }]);
      await this.withLock(async () => {
        this.doc.ceoWakes.push({
          at: nowIso(),
          reason: "goal.planning",
          sessionId: run.sessionId,
          assignmentId: "",
          goalId: goal.id,
        });
        if (this.doc.ceoWakes.length > 50) this.doc.ceoWakes.splice(0, this.doc.ceoWakes.length - 50);
        this.audit({
          kind: "ceo",
          actor,
          action: "ceo.goal_planning_started",
          target: goal.id,
          detail: `session ${run.sessionId}`,
          ip,
        });
        await this.commit();
      });
      return { goal, sessionId: run.sessionId, queued: run.queued };
    } catch {
      await this.withLock(async () => {
        goal.status = previousStatus;
        goal.updatedAt = nowIso();
        this.audit({
          kind: "business",
          actor: "gateway",
          action: "business.goal_planning_failed",
          target: goal.id,
          detail: "未能启动 CEO 会话",
        });
        await this.commit();
      });
      throw new GatewayError(502, "ceo_wake_failed", "未能启动 CEO 会话，目标已恢复原状态。");
    }
  }

  async recordBusinessOutcome(
    input: {
      goalId: string;
      kind: string;
      amount: number;
      currency: string;
      evidence: string;
      status: string;
      occurredAt: string;
      actor: string;
    },
    ip: string,
  ): Promise<BusinessOutcome> {
    return this.withLock(async () => {
      const goal = this.doc.businessGoals.find((item) => item.id === input.goalId);
      if (!goal) throw new GatewayError(404, "goal_not_found", "没有这个经营目标。");
      const evidence = input.evidence.trim().slice(0, 1000);
      if (!(input.amount > 0) || evidence.length < 3) {
        throw new GatewayError(400, "outcome_fields_required", "收入或节省金额必须大于 0，并填写可核验依据。");
      }
      if (containsSensitiveText(evidence)) {
        throw new GatewayError(400, "sensitive_outcome", "成果依据里不能写入凭据或敏感信息。");
      }
      const now = nowIso();
      const occurred = input.occurredAt && Number.isFinite(Date.parse(input.occurredAt))
        ? new Date(input.occurredAt).toISOString()
        : now;
      const outcome: BusinessOutcome = {
        id: newId("out", 4),
        goalId: goal.id,
        kind: input.kind === "saving" ? "saving" : "revenue",
        amount: Math.min(1_000_000_000_000, Math.max(0, input.amount)),
        currency: input.currency === "USD" ? "USD" : "CNY",
        evidence,
        status: input.status === "confirmed" ? "confirmed" : "estimated",
        occurredAt: occurred,
        recordedAt: now,
        recordedBy: input.actor,
      };
      this.doc.businessOutcomes.push(outcome);
      this.audit({
        kind: "business",
        actor: input.actor,
        action: "business.outcome_recorded",
        target: goal.id,
        detail: `${outcome.kind} ${outcome.amount} ${outcome.currency} · ${outcome.status}`,
        ip,
      });
      await this.commit();
      return outcome;
    });
  }

  async recordRetrospective(
    input: {
      goalId: string;
      summary: string;
      successes: string[];
      problems: string[];
      nextActions: string[];
      actor: string;
    },
    ip: string,
  ): Promise<Retrospective> {
    return this.withLock(async () => {
      const goal = this.doc.businessGoals.find((item) => item.id === input.goalId);
      if (!goal) throw new GatewayError(404, "goal_not_found", "没有这个经营目标。");
      const summary = input.summary.trim().slice(0, 4000);
      if (!summary) throw new GatewayError(400, "retrospective_required", "复盘总结不能为空。");
      const record: Retrospective = {
        id: newId("ret", 4),
        goalId: goal.id,
        summary,
        successes: input.successes.map((item) => item.trim()).filter(Boolean).slice(0, 20),
        problems: input.problems.map((item) => item.trim()).filter(Boolean).slice(0, 20),
        nextActions: input.nextActions.map((item) => item.trim()).filter(Boolean).slice(0, 20),
        at: nowIso(),
        by: input.actor,
      };
      this.doc.retrospectives.push(record);
      this.audit({
        kind: "business",
        actor: input.actor,
        action: "business.retrospective_recorded",
        target: goal.id,
        detail: `复盘 ${record.id}`,
        ip,
      });
      await this.commit();
      return record;
    });
  }

  // ---------------------------------------------------------------- settings

  async updateSettings(patch: Record<string, unknown>, actor: string, ip: string): Promise<Settings> {
    return this.withLock(async () => {
      const next: Settings = { ...this.doc.settings };
      if (typeof patch.orgId === "string" && patch.orgId.trim()) next.orgId = patch.orgId.trim().slice(0, 60);
      if (typeof patch.ticketRoot === "string") next.ticketRoot = patch.ticketRoot.trim().slice(0, 500);
      if (patch.heartbeatSeconds !== undefined) {
        next.heartbeatSeconds = clampNumber(patch.heartbeatSeconds, 15, 3600, next.heartbeatSeconds);
      }
      if (patch.offlineAfterSeconds !== undefined) {
        next.offlineAfterSeconds = clampNumber(
          patch.offlineAfterSeconds,
          30,
          86400,
          next.offlineAfterSeconds,
        );
      }
      if (patch.leaseMinutes !== undefined) {
        next.leaseMinutes = clampNumber(patch.leaseMinutes, 1, 1440, next.leaseMinutes);
      }
      if (patch.taskTimeoutMinutes !== undefined) {
        next.taskTimeoutMinutes = clampNumber(
          patch.taskTimeoutMinutes,
          5,
          43200,
          next.taskTimeoutMinutes,
        );
      }
      if (patch.maxConcurrentPerExecutor !== undefined) {
        next.maxConcurrentPerExecutor = clampNumber(
          patch.maxConcurrentPerExecutor,
          1,
          20,
          next.maxConcurrentPerExecutor,
        );
      }
      if (patch.costCapUsdPerDay !== undefined) {
        next.costCapUsdPerDay = clampNumber(patch.costCapUsdPerDay, 0, 1000, next.costCapUsdPerDay);
      }
      if (Array.isArray(patch.workspaceRoots)) {
        const roots = asStringArray(patch.workspaceRoots, 12, 400);
        if (roots.length === 0) {
          throw new GatewayError(400, "roots_required", "至少保留一个授权根目录。");
        }
        next.workspaceRoots = roots.map((root) => path.resolve(root));
      }
      if (patch.port !== undefined) next.port = clampNumber(patch.port, 1024, 65535, next.port);
      if (typeof patch.ceoAgentId === "string" && patch.ceoAgentId.trim()) {
        next.ceoAgentId = patch.ceoAgentId.trim().slice(0, 60);
      }
      if (patch.ceoNotifyEnabled !== undefined) next.ceoNotifyEnabled = patch.ceoNotifyEnabled === true;
      if (patch.ceoNotifyThrottleMinutes !== undefined) {
        next.ceoNotifyThrottleMinutes = clampNumber(
          patch.ceoNotifyThrottleMinutes,
          1,
          1440,
          next.ceoNotifyThrottleMinutes,
        );
      }
      if (patch.ceoActivityWakesPerDay !== undefined) {
        next.ceoActivityWakesPerDay = clampNumber(patch.ceoActivityWakesPerDay, 0, 48, next.ceoActivityWakesPerDay);
      }
      if (patch.emergencyStop !== undefined) next.emergencyStop = patch.emergencyStop === true;
      if (patch.showcasePublic !== undefined) next.showcasePublic = patch.showcasePublic === true;
      if (patch.personalPublic !== undefined) next.personalPublic = patch.personalPublic === true;
      if (patch.ward03Public !== undefined) next.ward03Public = patch.ward03Public === true;
      if (patch.octopPublic !== undefined) next.octopPublic = patch.octopPublic === true;
      if (patch.defaultRunMode !== undefined) {
        next.defaultRunMode = asRunMode(patch.defaultRunMode, next.defaultRunMode);
      }
      if (patch.approvalTimeoutMinutes !== undefined) {
        next.approvalTimeoutMinutes = clampNumber(
          patch.approvalTimeoutMinutes,
          5,
          10080,
          next.approvalTimeoutMinutes,
        );
      }
      if (patch.eventWaitSeconds !== undefined) {
        next.eventWaitSeconds = clampNumber(patch.eventWaitSeconds, 0, 55, next.eventWaitSeconds);
      }
      this.doc.settings = next;
      this.audit({
        kind: "settings",
        actor,
        action: "settings.updated",
        target: "settings",
        detail: Object.keys(patch)
          .filter((key) => key !== "actor")
          .join(","),
        ip,
      });
      await this.commit();
      return next;
    });
  }
}

