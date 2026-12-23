/**
 * The document this workbench keeps, and the shapes it speaks over HTTP.
 *
 * The company already has a task store: native organization tickets. This app therefore never
 * stores a task's status or owner — it stores the *project plan* around tickets: which project a
 * ticket belongs to, which milestone, which other tickets it waits for, what it is expected to
 * cost, and the approvals, blockers and money a plan needs. Every id here is either an id this
 * document minted or the id of a record that lives in the organization, Agent Gateway or the
 * ops center.
 */

export type ProjectStatus = "planning" | "ready" | "active" | "paused" | "done" | "archived";
export const PROJECT_STATUSES: readonly ProjectStatus[] = [
  "planning",
  "ready",
  "active",
  "paused",
  "done",
  "archived",
];
export const PROJECT_STATUS_LABELS: Record<ProjectStatus, string> = {
  planning: "规划中",
  ready: "待启动",
  active: "进行中",
  paused: "暂停",
  done: "已完成",
  archived: "已归档",
};

export type Health = "on_track" | "at_risk" | "off_track" | "unknown";
export const HEALTH_LABELS: Record<Health, string> = {
  on_track: "正常",
  at_risk: "有风险",
  off_track: "严重偏离",
  unknown: "未评估",
};

export type Priority = "P0" | "P1" | "P2";
export const PRIORITIES: readonly Priority[] = ["P0", "P1", "P2"];

/** A business project. `id` is minted here and never reused. */
export interface Project {
  id: string;
  /** Human code shown in lists, e.g. `PRJ-IP`. Unique, editable. */
  code: string;
  name: string;
  description: string;
  /** Business line it belongs to: IP、培训、教育、医疗…… free text, offered as the known set. */
  businessLine: string;
  /** The responsible principal: `user:<id>` or `agent:<id>`; empty means the board. */
  owner: string;
  /** Everyone who may see and work on it: the same principal form. */
  members: string[];
  priority: Priority;
  status: ProjectStatus;
  health: Health;
  /** Plans are dates without a time: `YYYY-MM-DD`. */
  startDate: string;
  plannedEnd: string;
  actualEnd: string;
  /** Budget the board approved, in USD. 0 = none set, never "free". */
  budgetUsd: number;
  /** Budget asked for but not yet approved; the difference is what the approval is about. */
  requestedBudgetUsd: number;
  goal: string;
  deliverables: string[];
  repoUrl: string;
  createdAt: string;
  updatedAt: string;
  createdBy: string;
  updatedBy: string;
  /** Bumped on every write; a stale write is refused instead of overwriting. */
  version: number;
}

export type MilestoneStatus = "planned" | "reached" | "missed";
export const MILESTONE_STATUSES: readonly MilestoneStatus[] = ["planned", "reached", "missed"];
export const MILESTONE_STATUS_LABELS: Record<MilestoneStatus, string> = {
  planned: "计划中",
  reached: "已达成",
  missed: "已逾期",
};

export interface Milestone {
  id: string;
  projectId: string;
  name: string;
  description: string;
  /** `YYYY-MM-DD`. */
  dueAt: string;
  status: MilestoneStatus;
  createdAt: string;
  updatedAt: string;
  createdBy: string;
  updatedBy: string;
  version: number;
}

/**
 * The project-side plan of one native ticket. Status, owner, priority, due date and the blocked
 * flag are **not** here: they are the ticket's, read from the organization on every request.
 */
export interface TaskMeta {
  ticketId: string;
  projectId: string;
  /** Empty = the project's unplanned backlog. */
  milestoneId: string;
  /** Finish-to-Start predecessors: ticket ids that must be `done` first. */
  dependencies: string[];
  /** When the plan expects work on it to start (`YYYY-MM-DD`). The due date is the ticket's own. */
  plannedStart: string;
  /** Hours and money the project expects this ticket to take, before anyone runs it. */
  estimateHours: number;
  actualHours: number;
  estimateCostUsd: number;
  /** What the ticket is expected to deliver, in the plan's words. */
  deliverable: string;
  notes: string;
  createdAt: string;
  updatedAt: string;
  createdBy: string;
  updatedBy: string;
  version: number;
}

export type ApprovalKind = "execution" | "acceptance" | "budget" | "change";
export const APPROVAL_KINDS: readonly ApprovalKind[] = ["execution", "acceptance", "budget", "change"];
export const APPROVAL_KIND_LABELS: Record<ApprovalKind, string> = {
  execution: "执行前审批",
  acceptance: "成果验收",
  budget: "预算审批",
  change: "计划变更",
};
export type ApprovalStatus = "pending" | "approved" | "rejected" | "withdrawn";
export const APPROVAL_STATUS_LABELS: Record<ApprovalStatus, string> = {
  pending: "待审批",
  approved: "已批准",
  rejected: "已驳回",
  withdrawn: "已撤回",
};

export interface Approval {
  id: string;
  kind: ApprovalKind;
  projectId: string;
  /** The ticket it is about; empty for a project-level decision. */
  ticketId: string;
  title: string;
  detail: string;
  /** The money at stake, for a budget approval. 0 = none named. */
  amountUsd: number;
  requestedBy: string;
  requestedAt: string;
  status: ApprovalStatus;
  decidedBy: string;
  decidedAt: string;
  decisionNote: string;
  /** The Agent Gateway assignment this approval gates, when it gates one. */
  assignmentId: string;
  /** The blocker this approval was filed for. Absent on approvals filed before the link existed. */
  blockerId?: string;
  createdAt: string;
  updatedAt: string;
  version: number;
}

export type BlockerStatus = "open" | "resolved";
export interface BlockerRecord {
  at: string;
  by: string;
  text: string;
}
export interface Blocker {
  id: string;
  projectId: string;
  ticketId: string;
  reason: string;
  /** Whose answer unblocks it: the person or agent the project waits for. */
  owner: string;
  /** Who must decide, when the answer is a decision rather than work. */
  decisionOwner: string;
  nextAction: string;
  resolution: string;
  openedAt: string;
  closedAt: string;
  status: BlockerStatus;
  records: BlockerRecord[];
  /** Set once the project is past its planned end or the blocker is older than the threshold. */
  escalated: boolean;
  createdAt: string;
  updatedAt: string;
  createdBy: string;
  updatedBy: string;
  version: number;
}

export type CostSource = "manual" | "finance_api" | "gateway_reported";
export const COST_SOURCES: readonly CostSource[] = ["manual", "finance_api", "gateway_reported"];
export const COST_SOURCE_LABELS: Record<CostSource, string> = {
  manual: "人工录入",
  finance_api: "原生财务接口",
  gateway_reported: "执行器自报",
};
export type CostCategory =
  | "model"
  | "labor"
  | "outsourcing"
  | "cloud"
  | "subscription"
  | "other";
export const COST_CATEGORIES: readonly CostCategory[] = [
  "model",
  "labor",
  "outsourcing",
  "cloud",
  "subscription",
  "other",
];
export const COST_CATEGORY_LABELS: Record<CostCategory, string> = {
  model: "AI 模型 API",
  labor: "人工成本",
  outsourcing: "外包费用",
  cloud: "云服务器",
  subscription: "软件订阅",
  other: "其他",
};
/** Budget and estimate are money the company plans; actual is money it spent. */
export type CostKind = "actual" | "estimate" | "committed";
export const COST_KINDS: readonly CostKind[] = ["actual", "estimate", "committed"];
export const COST_KIND_LABELS: Record<CostKind, string> = {
  actual: "实际发生",
  estimate: "估算",
  committed: "待结算",
};

export interface CostEntry {
  id: string;
  projectId: string;
  ticketId: string;
  /** The executor's run id, when the money came from one run. */
  executionRunId: string;
  source: CostSource;
  category: CostCategory;
  kind: CostKind;
  amountUsd: number;
  currency: string;
  occurredAt: string;
  note: string;
  createdAt: string;
  createdBy: string;
  version: number;
}

export type ResourceKind = "server" | "ops_project" | "domain" | "monitor" | "service";
export const RESOURCE_KINDS: readonly ResourceKind[] = ["server", "ops_project", "domain", "monitor", "service"];
export const RESOURCE_KIND_LABELS: Record<ResourceKind, string> = {
  server: "服务器",
  ops_project: "部署项目",
  domain: "域名",
  monitor: "监控",
  service: "服务",
};

/** A pointer to a record the ops center owns. The app stores the reference, never a copy. */
export interface ResourceLink {
  id: string;
  projectId: string;
  kind: ResourceKind;
  /** The ops center's id: `srv-…`, `prj-…`, `px-…`, `mon-…`. */
  ref: string;
  label: string;
  createdAt: string;
  createdBy: string;
}

export type AuditKind = "project" | "task" | "approval" | "blocker" | "cost" | "link" | "settings";
export interface AuditEvent {
  at: string;
  kind: AuditKind;
  actor: string;
  action: string;
  target: string;
  detail: string;
}

/** A ticket as the organization keeps it, read read-only from its file. */
export interface NativeTicket {
  ticketId: string;
  title: string;
  status: string;
  owner: string;
  priority: string;
  due: string;
  blocked: string;
  blockedBy: string;
  parent: string;
  goal: string;
  acceptance: string;
  progress: string[];
  result: string;
  file: string;
  updatedAt: string;
}

export type Role = "ceo" | "owner" | "member" | "finance" | "agent" | "viewer";
export const ROLE_LABELS: Record<Role, string> = {
  ceo: "CEO / 超级管理员",
  owner: "项目负责人",
  member: "项目成员",
  finance: "财务",
  agent: "AI Agent / 执行器",
  viewer: "只读",
};

export interface Settings {
  /** The organization whose tickets are the task truth. */
  orgId: string;
  /** Project id in this PenguinHarness, used by the native and gateway URLs the page calls. */
  projectId: string;
  /** Hours after which an open blocker counts as escalated. */
  blockerEscalateHours: number;
  /** A project this far past its planned end with open work is at risk. */
  riskDaysBeforeEnd: number;
  /** Role per principal; the project owner and members are resolved from the project itself. */
  roles: Record<string, Role>;
  currency: string;
  /** The last finance snapshot a page pushed from the native API, if any. */
  finance: FinanceSnapshot | null;
  /** Set while the org directory could not be read, so the page can say why. */
  orgDir: string;
}

export interface FinanceSnapshot {
  period: string;
  fetchedAt: string;
  currency: string;
  total: number;
  tickets: Array<{ ticketId: string; cost: number; rolledUp: number }>;
  employees: Array<{
    agentId: string;
    name: string;
    title: string;
    budget: number | null;
    own: number;
    cumulative: number;
  }>;
}

export interface Doc {
  schemaVersion: number;
  /** Every migration applied, oldest first. */
  migrations: string[];
  settings: Settings;
  projects: Project[];
  milestones: Milestone[];
  tasks: TaskMeta[];
  approvals: Approval[];
  blockers: Blocker[];
  costs: CostEntry[];
  links: ResourceLink[];
  audit: AuditEvent[];
  /** Bumped on every commit; a page uses it to notice another window's write. */
  revision: number;
  updatedAt: string;
}

export interface ApiErrorBody {
  ok: false;
  error: { code: string; message: string; hint: string | null };
}

/* ------------------------------------------------------------------ the API contract */

/** One project, counted: what the dashboard and the project list read. */
export interface ProjectView {
  projectId: string;
  cost: {
    projectId: string;
    budgetUsd: number;
    requestedBudgetUsd: number;
    actualManualUsd: number;
    modelCostUsd: number;
    committedUsd: number;
    estimateUsd: number;
    actualUsd: number;
    utilization: number;
    forecastUsd: number;
  };
  counts: {
    total: number;
    open: number;
    done: number;
    blocked: number;
    review: number;
    overdue: number;
    unassigned: number;
  };
  progress: number;
  nextMilestone: { name: string; dueAt: string; days: number } | null;
  dueDate: string;
  overdueDays: number;
}

/** One native ticket with the plan around it. `column` is derived, never stored. */
export interface TicketView {
  ticket: NativeTicket;
  projectId: string;
  milestoneId: string;
  column: string;
  unmet: string[];
  dependencies: string[];
  overdueDays: number;
  ownerName: string;
  estimateHours: number;
  actualHours: number;
  estimateCostUsd: number;
  hasPlan: boolean;
}

export interface ChartEmployeeView {
  agentId: string;
  name: string;
  title: string;
  reportsTo: string;
  budget: number | null;
  workspace: string;
}

export interface Snapshot {
  ok: true;
  revision: number;
  updatedAt: string;
  schemaVersion: number;
  migrations: string[];
  settings: Settings;
  roles: Record<string, Role>;
  projects: Project[];
  milestones: Milestone[];
  plans: TaskMeta[];
  approvals: Approval[];
  blockers: Blocker[];
  costs: CostEntry[];
  links: ResourceLink[];
  native: { orgDir: string; error: string | null; readAt: string; tickets: NativeTicket[] };
  chart: ChartEmployeeView[];
  derived: { ticketViews: TicketView[]; projectViews: ProjectView[] };
  boardColumns: string[];
}
