/** What the console reads from its own handler. Mirrors the shapes in `types.ts` of the node side. */

export interface Settings {
  projectId: string;
  orgId: string;
  ticketRoot: string;
  heartbeatSeconds: number;
  offlineAfterSeconds: number;
  leaseMinutes: number;
  taskTimeoutMinutes: number;
  maxConcurrentPerExecutor: number;
  costCapUsdPerDay: number;
  workspaceRoots: string[];
  port: number;
  ceoAgentId: string;
  ceoNotifyEnabled: boolean;
  showcasePublic: boolean;
  personalPublic: boolean;
  ward03Public: boolean;
  octopPublic: boolean;
  ceoNotifyThrottleMinutes: number;
  ceoActivityWakesPerDay: number;
  emergencyStop: boolean;
  defaultRunMode: string;
  approvalTimeoutMinutes: number;
  eventWaitSeconds: number;
}

export interface ExecutorStats {
  assigned: number;
  pending: number;
  inFlight: number;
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

/** How this executor is asked to start a new session; mirrors `ExecutorRuntime` on the node side. */
export interface ExecutorRuntime {
  mode: string;
  eventWaitSeconds: number;
  pullSeconds: number;
  resumeSession: boolean;
  launchAckSeconds: number;
  approvalRequired: boolean;
}

export interface ExecutorPolicy {
  taskTypes: string[];
  budgetUsdPerDay: number;
  maxConcurrent: number;
  estimatedCostUsd: number | null;
  failureThreshold: number;
  cooldownMinutes: number;
}

export interface ExecutorView {
  id: string;
  name: string;
  kind: string;
  device: string;
  capabilities: string[];
  scopes: { dirs: string[]; tickets: string };
  runtime: ExecutorRuntime;
  policy: ExecutorPolicy;
  capacity: { inFlight: number; limit: number; spentTodayUsd: number };
  status: "pending" | "active" | "disabled" | "revoked";
  online: boolean;
  tokenHint: string | null;
  tokenIssuedAt: string | null;
  createdAt: string;
  createdBy: string;
  lastHeartbeatAt: string | null;
  lastState: string | null;
  lastVersion: string | null;
  lastAddress: string | null;
  beats: string[];
  note: string;
  stats: ExecutorStats;
  current: { assignmentId: string; ticketId: string; title: string; status: string } | null;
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

export interface Assignment {
  helperId?: string;
  collaboration?: Collaboration;
  parentAssignmentId?: string;
  dependencies?: string[];
  routing?: {
    requiredCapabilities: string[];
    score: number;
    summary: string;
    at: string;
  };
  id: string;
  ticketId: string;
  executorId: string;
  title: string;
  priority: string;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  status: string;
  version: number;
  attempt: number;
  leaseUntil: string | null;
  expiresAt: string | null;
  claimedAt: string | null;
  submittedAt: string | null;
  currentRunId: string | null;
  lastRunId: string | null;
  launch: {
    id: string;
    at: string;
    by: string;
    trigger: string;
    ackBy: string;
    sessionId: string | null;
  } | null;
  approval: {
    requestedAt: string;
    reason: string;
    summary: string;
    deadlineAt: string;
    grantedAt: string | null;
    grantedBy: string | null;
    note: string;
    tokenHint: string | null;
  } | null;
  lastExternalSessionId: string | null;
  progress: Array<{ at: string; text: string; percent?: number }>;
  result: {
    summary: string;
    artifacts: Array<{ path: string; note?: string }>;
    links: string[];
    usage: { minutes: number; costUsd: number; tokens: number };
    /** False when the executor submitted without saying what the run used — shown as 未报用量. */
    usageReported: boolean;
    submittedAt: string;
  } | null;
  /** A person's bill verdict on the result above; null while open or after a rework. */
  review: { status: "checked" | "disputed"; at: string; by: string; note: string } | null;
  feedback: Array<{ at: string; by: string; decision: string; note: string }>;
  failure: { at: string; reason: string } | null;
  note: string;
}

export interface AssignmentRow extends Assignment {
  executorName: string;
  executorOnline: boolean;
  /** The executor's run mode, so the row can say why a task is (not) starting by itself. */
  runtimeMode: string | null;
  /** The executor's own session id bound to the current (or last) external run. */
  externalSessionId: string | null;
  ticketStatus: string | null;
  ticketTitle: string | null;
  ticketFile: string | null;
  acceptance: string;
  goal: string;
}

/** One line of a month's bill: one submitted run and the usage its executor reported. */
export interface BillingLine {
  assignmentId: string;
  ticketId: string;
  title: string;
  executorId: string;
  executorName: string;
  submittedAt: string;
  status: string;
  usage: { minutes: number; costUsd: number; tokens: number };
  usageReported: boolean;
  review: { status: "checked" | "disputed"; at: string; by: string; note: string } | null;
}

export interface BillingTotals {
  lines: number;
  minutes: number;
  costUsd: number;
  tokens: number;
  unreported: number;
  checked: number;
  disputed: number;
}

export interface BillingGroup extends BillingTotals {
  executorId: string;
  executorName: string;
  rows: BillingLine[];
}

export interface BillingReport {
  month: string;
  generatedAt: string;
  groups: BillingGroup[];
  totals: BillingTotals;
}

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
  assignment: { assignmentId: string; executorId: string; status: string } | null;
}

export interface AuditEntry {
  at: string;
  kind: string;
  actor: string;
  action: string;
  target: string;
  detail: string;
  ip: string;
}

/** One ingress token (read / write scope) for the `/mcp` management surface; never the hash. */
export interface IngressTokenView {
  id: string;
  name: string;
  scope: "read" | "write";
  tokenHint: string;
  createdAt: string;
  createdBy: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
}

export interface StatusBody {
  app: { name: string; nameZh: string; version: string; protocol: string };
  gateway: {
    running: boolean;
    port: number | null;
    baseUrl: string | null;
    error: string | null;
    startedAt: string | null;
  };
  settings: Settings;
  orgDir: string | null;
  ticketsError: string | null;
  counts: {
    executors: number;
    active: number;
    online: number;
    pendingTasks: number;
    blockedTasks: number;
    starting: number;
    running: number;
    awaitingApproval: number;
    submitted: number;
    expired: number;
    accepted: number;
    failed: number;
  };
  /** The executor event feed's cursor and the newest few events (read-only). */
  events: {
    cursor: number;
    recent: Array<{
      seq: number;
      at: string;
      executorId: string;
      type: string;
      assignmentId: string;
      ticketId: string;
      version: number;
      status: string;
      message: string;
    }>;
  };
  /** Which runtime adapters the gateway knows, and whether each launch recipe was verified. */
  runtimes: Array<{
    kind: string;
    label: string;
    modes: string[];
    resume: boolean;
    verification: string;
  }>;
  today: { minutes: number; costUsd: number; tokens: number };
  tickets: { total: number; byStatus: Record<string, number> };
  audit: AuditEntry[];
  ceoWakes: Array<{ at: string; reason: string; sessionId: string | null; assignmentId: string }>;
  dataDir: string;
  tunnels: Array<{ id: "show" | "personal" | "ward03" | "octop"; address: string; state: "off" | "connecting" | "online" | "waiting"; since: string | null; note: string | null }>;
}

export interface Onboarding {
  kind: string;
  label: string;
  prompt: string;
  skillName: string;
  skill: string;
  examples: Array<{ label: string; language: string; code: string }>;
  notes: string[];
}

export interface SelfTestStep {
  step: string;
  ok: boolean;
  detail: string;
  ms: number;
  skipped?: boolean;
}

export interface SelfTestResult {
  ranAt: string;
  durationMs: number;
  ok: boolean;
  steps: SelfTestStep[];
}

/** One chat run an executor reported: the console's 运行动态 row. */
export interface ActivityRun {
  id: string;
  executorId: string;
  executorName: string;
  sessionKey: string;
  startedAt: string;
  endedAt: string;
  status: "succeeded" | "failed" | "timeout" | "aborted";
  model: string;
  usage: { minutes: number; costUsd: number; tokens: number };
  toolCalls: Array<{ name: string; detail: string }>;
  toolCallCount: number;
  permissionDenials: number;
  summary: string;
  error: string | null;
  /** Present when the runtime said whether this run is worth the CEO's attention. */
  meaningful?: boolean;
}

export interface ActivityBody {
  ok: true;
  activity: ActivityRun[];
  summary: { runs: number; today: number; tokens: number; tools: number; failed: number };
}
