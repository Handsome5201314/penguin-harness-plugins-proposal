/** The document Agent Gateway keeps in `state.json`, and the shapes it speaks over HTTP. */

export type ExecutorKind =
  | "workbuddy"
  | "codex"
  | "claude-code"
  | "deepseek-harness"
  | "hermes"
  | "custom";

/** Displayed by the console and MCP server. Keep aligned with package.json. */
export const APP_VERSION = "3.14.0";

export const EXECUTOR_KINDS: readonly ExecutorKind[] = [
  "workbuddy",
  "codex",
  "claude-code",
  "deepseek-harness",
  "hermes",
  "custom",
];

export const EXECUTOR_KIND_LABELS: Record<ExecutorKind, string> = {
  workbuddy: "WorkBuddy",
  codex: "Codex",
  "claude-code": "Claude Code",
  "deepseek-harness": "DeepSeek Harness",
  hermes: "Hermes",
  custom: "其他",
};

/**
 * An ingress token is the bearer credential an entry runtime (WorkBuddy as the company's front
 * door) uses for the management MCP surface `/mcp`. Unlike an executor token it is not bound
 * to one executor's own queue — `read` sees the whole company's surface, `write` may also
 * accept, rework, assign and wake. Kept apart from `Executor` on purpose: the two never share
 * a credential or a scope.
 */
export type IngressScope = "read" | "write";

export const INGRESS_SCOPES: readonly IngressScope[] = ["read", "write"];

export interface IngressToken {
  id: string;
  name: string;
  scope: IngressScope;
  /** SHA-256 of the bearer token; the token itself is shown once and never stored. */
  tokenHash: string;
  tokenHint: string;
  createdAt: string;
  createdBy: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
}

/** What the console sees: never the hash. */
export interface IngressTokenView {
  id: string;
  name: string;
  scope: IngressScope;
  tokenHint: string;
  createdAt: string;
  createdBy: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
}

/** `pending`: enrolled, no credential presented yet. `revoked` is final until re-enrolled. */
export type ExecutorStatus = "pending" | "active" | "disabled" | "revoked";

/**
 * How an executor is asked to start a new session.
 *
 * - `event`: the gateway pushes `task.assigned` / `task.rework` the moment work appears; a
 *   launcher daemon holds `GET /v1/events` and starts a session at once.
 * - `manual`: nothing is pushed; a person presses「立即启动」in the console, which turns the
 *   assignment to `starting` and pushes one `task.launch`.
 * - `session-resume`: like `event`, and a rework continues the previous external session
 *   (the claim answer carries `resumeSessionId`).
 * - `schedule`: nothing is pushed; the daemon polls on its own interval (the pre-existing mode).
 */
export type RunMode = "event" | "manual" | "session-resume" | "schedule";

export const RUN_MODES: readonly RunMode[] = ["event", "manual", "session-resume", "schedule"];

export const RUN_MODE_LABELS: Record<RunMode, string> = {
  event: "事件触发",
  manual: "人工按需启动",
  "session-resume": "会话恢复",
  schedule: "定时拉取",
};

export const RUN_MODE_HINTS: Record<RunMode, string> = {
  event: "有任务就推送事件，执行器立刻起会话；空闲时只有一次长轮询连接。",
  manual: "任务不会自动开始，由人在任务中心点「立即启动」后才推送一次启动事件。",
  "session-resume": "同事件触发，且返工时让执行器续用上一次的外部会话，不再从零开始。",
  schedule: "不推送事件，执行器按自己的间隔轮询（兼容现有逐小时自动化与旧执行器）。",
};

export interface ExecutorRuntime {
  /** Which trigger the company uses for this executor's new work. */
  mode: RunMode;
  /** How long `GET /v1/events` may hold a request open, in seconds. */
  eventWaitSeconds: number;
  /** Poll interval a `schedule` executor is expected to keep, in seconds. */
  pullSeconds: number;
  /** Rework continues the previous external session instead of starting a new one. */
  resumeSession: boolean;
  /** How long a launch request waits for the executor's claim before it falls back. */
  launchAckSeconds: number;
  /** The runtime stops for a human OK before it may submit (approval gate). */
  approvalRequired: boolean;
}

/**
 * Company-issued routing and spending policy. A tool declares `capabilities` itself; only the
 * capabilities copied into `taskTypes` here make it eligible for automatic routing.
 */
export interface ExecutorPolicy {
  taskTypes: string[];
  /** 0 = no per-executor daily cap. */
  budgetUsdPerDay: number;
  /** 0 = use the gateway-wide maxConcurrentPerExecutor. */
  maxConcurrent: number;
  /** Company-estimated cost for one task; null means unknown, never silently treated as free. */
  estimatedCostUsd: number | null;
  /** 0 disables the failure breaker. */
  failureThreshold: number;
  cooldownMinutes: number;
}

export interface ExecutorScopes {
  /** The only directories this executor may read or write; the gateway refuses anything else. */
  dirs: string[];
  /** Tickets are always scoped to what is assigned to it; kept explicit so the UI can say it. */
  tickets: "assigned";
}

export interface Executor {
  id: string;
  name: string;
  kind: ExecutorKind;
  device: string;
  capabilities: string[];
  scopes: ExecutorScopes;
  /** Session-launch configuration: which trigger, how it polls, whether it waits for approval. */
  runtime: ExecutorRuntime;
  /** Company authorization, budget and circuit-breaker policy. */
  policy: ExecutorPolicy;
  status: ExecutorStatus;
  /** SHA-256 of the bearer token; the token itself is shown once and never stored. */
  tokenHash: string | null;
  tokenHint: string | null;
  tokenIssuedAt: string | null;
  createdAt: string;
  createdBy: string;
  lastHeartbeatAt: string | null;
  lastState: string | null;
  lastVersion: string | null;
  lastAddress: string | null;
  /** The last heartbeats, newest last: the little life rail in the console. */
  beats: string[];
  note: string;
}

export interface Enrollment {
  id: string;
  executorId: string;
  codeHash: string;
  hint: string;
  createdAt: string;
  expiresAt: string;
  usedAt: string | null;
}

/**
 * `starting` is a launch request waiting for the executor's claim; `awaiting_approval` is a
 * finished run waiting for a person, and it holds **no lease** — that is what resolves the
 * conflict between a 30-minute lease and a human who takes hours to answer.
 */
export type AssignmentStatus =
  | "waiting"
  | "blocked"
  | "pending"
  | "starting"
  | "claimed"
  | "in_progress"
  | "awaiting_approval"
  | "submitted"
  | "accepted"
  | "rework"
  | "failed"
  | "cancelled"
  | "expired";

export interface Usage {
  minutes: number;
  costUsd: number;
  tokens: number;
}

export interface AssignmentProgress {
  at: string;
  text: string;
  percent?: number;
}

export interface AssignmentArtifact {
  path: string;
  note?: string;
}

export interface AssignmentResult {
  summary: string;
  artifacts: AssignmentArtifact[];
  links: string[];
  usage: Usage;
  /**
   * Whether the executor actually reported this run's usage: any of the three numbers positive,
   * or an explicit `usage.reported: true` for a run that genuinely used nothing. A submission
   * without it still lands — the work is real — but its bill line says 未报用量, so a month can
   * never look free by omission.
   */
  usageReported: boolean;
  submittedAt: string;
}

/** A person's verdict on one bill line: nothing (null) is still open. */
export type ReviewStatus = "checked" | "disputed";

export interface AssignmentReview {
  status: ReviewStatus;
  at: string;
  by: string;
  note: string;
}

export type FeedbackDecision = "accept" | "rework" | "fail";

export interface Feedback {
  at: string;
  by: string;
  decision: FeedbackDecision;
  note: string;
}

/** One request that the executor start a session now, and what triggered it. */
export interface LaunchRequest {
  id: string;
  at: string;
  by: string;
  trigger: "event" | "manual" | "schedule" | "resume";
  /** The executor must claim before this instant, or the task falls back to `pending`. */
  ackBy: string;
  /** Previous external session to continue, when the executor runs in session-resume mode. */
  sessionId: string | null;
}

/** The human gate between "the executor is done" and "the result may be written". */
export interface ApprovalRecord {
  requestedAt: string;
  /** Why the runtime stopped: what it is about to submit and what it needs decided. */
  reason: string;
  /** A short preview of the result the executor is holding. */
  summary: string;
  /** The waiting window; no lease and no task timeout runs while awaiting approval. */
  deadlineAt: string;
  grantedAt: string | null;
  grantedBy: string | null;
  note: string;
  /** SHA-256 of the one-time approval token; the token itself is handed to the executor once. */
  tokenHash: string | null;
  tokenHint: string | null;
}

export interface Collaboration {
  key: string;
  goal: string;
  criteria: string;
  checkpoint: string;
  childId: string | null;
  target: string | null;
  reservedUntil: number;
  outcome: string | null;
  usage: { minutes: number; tokens: number; costUsd: number };
}

export interface RoutingDecision {
  requiredCapabilities: string[];
  score: number;
  summary: string;
  at: string;
}

export interface Assignment {
  helperId?: string;
  collaboration?: Collaboration;
  parentAssignmentId?: string;
  /** Finish-to-start ticket ids copied from the project plan when this assignment is made. */
  dependencies?: string[];
  routing?: RoutingDecision;
  id: string;
  /** The native PenguinHarness ticket this assignment is the external run of. */
  ticketId: string;
  executorId: string;
  title: string;
  priority: string;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  status: AssignmentStatus;
  /** Bumped on every state change; a claim and a result state the version they read. */
  version: number;
  attempt: number;
  leaseUntil: string | null;
  expiresAt: string | null;
  claimedAt: string | null;
  submittedAt: string | null;
  currentRunId: string | null;
  lastRunId: string | null;
  launch: LaunchRequest | null;
  approval: ApprovalRecord | null;
  /** The real session id of the executor's last run — the other half of `externalRunId`. */
  lastExternalSessionId: string | null;
  progress: AssignmentProgress[];
  result: AssignmentResult | null;
  /** A person's bill verdict on the result above; null while unread or after a rework. */
  review: AssignmentReview | null;
  feedback: Feedback[];
  failure: { at: string; reason: string } | null;
  note: string;
}

/** `starting`: claimed, session not yet reported. `awaiting_approval`: paused on a person. */
export type RunStatus = "starting" | "running" | "awaiting_approval" | "completed" | "failed";

export interface Run {
  id: string;
  assignmentId: string;
  executorId: string;
  startedAt: string;
  endedAt: string | null;
  status: RunStatus;
  usage: Usage;
  lastSeenAt: string;
  /** The executor's own session id (`--session-id`, thread id, …) bound to this run. */
  externalSessionId: string | null;
  externalSessionAt: string | null;
  /** Set when a rework continued an earlier session. */
  resumedFromSessionId: string | null;
  /** What started it: `event`, `manual`, `schedule` or `resume`. */
  trigger: string;
}

/** The outcome of one chat run an executor reports for the company's activity view. */
export type ActivityStatus = "succeeded" | "failed" | "timeout" | "aborted";

export const ACTIVITY_STATUSES: readonly ActivityStatus[] = ["succeeded", "failed", "timeout", "aborted"];

export const ACTIVITY_STATUS_LABELS: Record<ActivityStatus, string> = {
  succeeded: "完成",
  failed: "失败",
  timeout: "超时",
  aborted: "中断",
};

/** One tool the runtime used inside a chat run, with a short, human-readable detail. */
export interface ActivityToolCall {
  name: string;
  detail: string;
}

/**
 * A run that did not come from a ticket: a conversation the executor answered (a chat turn).
 * The company sees what the runtime did — tools, tokens, outcome — without a task to attach it
 * to, so this is kept apart from `Run` and never enters the task/bill arithmetic.
 */
export interface ActivityRun {
  /** The runtime's own id for this run; together with the executor it is idempotent. */
  id: string;
  executorId: string;
  /** Which conversation it belongs to (the bridge's derived session key). */
  sessionKey: string;
  startedAt: string;
  endedAt: string;
  status: ActivityStatus;
  /** The model the runtime says answered, as reported (may be empty). */
  model: string;
  usage: Usage;
  toolCalls: ActivityToolCall[];
  /** The full count when the runtime only sent the first few calls. */
  toolCallCount: number;
  /** Tool calls the runtime refused or that a permission policy denied. */
  permissionDenials: number;
  /** The answer's opening text, or the error — enough to recognize the turn. */
  summary: string;
  error: string | null;
  /**
   * Whether the runtime says this run deserves the CEO's attention (real work or a substantive
   * answer — not small talk). Set by the bridge; absent means "unknown" and never wakes the CEO.
   */
  meaningful?: boolean;
}

/** One line of a month's bill: one submitted run, with the usage its executor reported. */
export interface BillingLine {
  assignmentId: string;
  ticketId: string;
  title: string;
  executorId: string;
  executorName: string;
  submittedAt: string;
  status: AssignmentStatus;
  usage: Usage;
  usageReported: boolean;
  review: AssignmentReview | null;
}

export interface BillingTotals {
  lines: number;
  minutes: number;
  costUsd: number;
  tokens: number;
  /** Lines whose executor never reported usage — the ones a person has to chase. */
  unreported: number;
  checked: number;
  disputed: number;
}

export interface BillingGroup extends BillingTotals {
  executorId: string;
  executorName: string;
  rows: BillingLine[];
}

/** A month of self-reported usage, grouped by executor: what the company settles against. */
export interface BillingReport {
  /** `YYYY-MM`, matched against each line's `submittedAt`. */
  month: string;
  generatedAt: string;
  groups: BillingGroup[];
  totals: BillingTotals;
}

export type EventType =
  | "task.assigned"
  | "task.launch"
  | "task.rework"
  | "task.cancelled"
  | "task.released"
  | "task.lease_expired"
  | "task.launch_expired"
  | "task.approval_granted"
  | "task.approval_expired";

/** One entry of the executor's event feed (`GET /v1/events`), addressed to one executor. */
export interface GatewayEvent {
  seq: number;
  at: string;
  executorId: string;
  type: EventType;
  assignmentId: string;
  ticketId: string;
  version: number;
  status: AssignmentStatus | string;
  message: string;
}

export type AuditKind =
  | "auth"
  | "executor"
  | "assignment"
  | "ticket"
  | "settings"
  | "ceo"
  | "routing"
  | "business"
  | "daemon"
  | "api";

export interface AuditEntry {
  at: string;
  kind: AuditKind;
  actor: string;
  action: string;
  target: string;
  detail: string;
  ip: string;
}

export interface Settings {
  projectId: string;
  orgId: string;
  /** Where the organization lives on disk; empty = derive it from this workbench's data folder. */
  ticketRoot: string;
  heartbeatSeconds: number;
  offlineAfterSeconds: number;
  leaseMinutes: number;
  taskTimeoutMinutes: number;
  maxConcurrentPerExecutor: number;
  /** 0 = no cap. Applies to reported usage, never to the native cost records. */
  costCapUsdPerDay: number;
  /** The only roots an executor's own scopes may name. */
  workspaceRoots: string[];
  port: number;
  /** Which native employee a submission may wake; empty = the organization's CEO. */
  ceoAgentId: string;
  ceoNotifyEnabled: boolean;
  ceoNotifyThrottleMinutes: number;
  /** Paid CEO sessions a day that mere chat activity may open; 0 = none. */
  ceoActivityWakesPerDay: number;
  emergencyStop: boolean;
  /** Serve the read-only showcase page on its own loopback port, for a reverse proxy to publish. */
  showcasePublic: boolean;
  /** The way in from outside for the personal assistants (小豆, Dot). */
  personalPublic: boolean;
  /** The hospital game page. */
  ward03Public: boolean;
  octopPublic: boolean;
  /** The run mode a newly created executor starts with. */
  defaultRunMode: RunMode;
  /** How long a human has to answer an approval request (minutes). */
  approvalTimeoutMinutes: number;
  /** Default long-poll wait for `GET /v1/events`, in seconds. */
  eventWaitSeconds: number;
}

export interface CeoWake {
  at: string;
  reason: string;
  sessionId: string | null;
  assignmentId: string;
  /** For `reason: "activity"`: the activity run that woke the CEO (and the throttled ones). */
  activityId?: string;
  /** For `reason: "goal.planning"`: the business goal sent for decomposition. */
  goalId?: string;
}

export type BusinessGoalStatus = "open" | "planning" | "active" | "blocked" | "done" | "cancelled";

/**
 * A board-level goal handed to the native CEO. This record is an intake and accountability
 * anchor; projects, tickets, milestones and dependencies remain owned by their native systems.
 */
export interface BusinessGoal {
  id: string;
  title: string;
  objective: string;
  successMeasure: string;
  budgetLimit: number;
  currency: "CNY" | "USD";
  status: BusinessGoalStatus;
  projectId: string | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  lastPlanningAt: string | null;
  planningCount: number;
}

/** A measured or explicitly estimated business outcome; never inferred from activity volume. */
export interface BusinessOutcome {
  id: string;
  goalId: string;
  kind: "revenue" | "saving";
  amount: number;
  currency: "CNY" | "USD";
  evidence: string;
  status: "estimated" | "confirmed";
  occurredAt: string;
  recordedAt: string;
  recordedBy: string;
}

/** A human/CEO retrospective attached to a goal. */
export interface Retrospective {
  id: string;
  goalId: string;
  summary: string;
  successes: string[];
  problems: string[];
  nextActions: string[];
  at: string;
  by: string;
}

export interface GatewayDoc {
  version: 1;
  settings: Settings;
  executors: Executor[];
  enrollments: Enrollment[];
  assignments: Assignment[];
  runs: Run[];
  /** Chat runs reported by executors: what the company can see between tasks. */
  activity: ActivityRun[];
  events: GatewayEvent[];
  audit: AuditEntry[];
  ceoWakes: CeoWake[];
  /** Bearer tokens for the management MCP surface `/mcp`; separate from executor tokens. */
  ingressTokens: IngressToken[];
  /** Business intake, value evidence and retrospectives; native projects/tickets stay authoritative. */
  businessGoals: BusinessGoal[];
  businessOutcomes: BusinessOutcome[];
  retrospectives: Retrospective[];
  /** The event cursor; every emitted event takes the next number. */
  seq: number;
}

export const EMPTY_USAGE: Usage = { minutes: 0, costUsd: 0, tokens: 0 };

export const ASSIGNMENT_STATUS_LABELS: Record<AssignmentStatus, string> = {
  waiting: "等待协作",
  blocked: "等待前置",
  pending: "待领取",
  starting: "启动中",
  claimed: "已领取",
  in_progress: "执行中",
  awaiting_approval: "待人工审批",
  submitted: "待验收",
  accepted: "已验收",
  rework: "待返工",
  failed: "已失败",
  cancelled: "已取消",
  expired: "已超时",
};

/** A native ticket, as read from the organization's own files (read-only). */
export interface NativeTicket {
  ticketId: string;
  title: string;
  status: string;
  owner: string;
  priority: string;
  due: string | null;
  blocked: string | null;
  parent: string | null;
  goal: string;
  acceptance: string;
  progress: string[];
  result: string;
  file: string;
  updatedAt: string;
  /** The last column change in the ticket's own history: who made it and when. */
  movedBy: string | null;
  movedAt: string | null;
}

export interface ApiErrorBody {
  ok: false;
  error: { code: string; message: string; messageZh: string; hint?: string };
}
