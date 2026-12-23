/** Read-only view of the project center's plan. The project center remains its only writer. */
import { readFile } from "node:fs/promises";
import path from "node:path";

export interface PlanProject {
  id: string;
  code: string;
  name: string;
  goal: string;
  businessLine: string;
  status: string;
  health: string;
  owner: string;
  plannedEnd: string;
  budgetUsd: number;
}

export interface PlanTask {
  ticketId: string;
  projectId: string;
  milestoneId: string;
  dependencies: string[];
}

export interface PlanMilestone {
  id: string;
  projectId: string;
  name: string;
  dueAt: string;
  status: string;
}

export interface PlanCost {
  projectId: string;
  ticketId: string;
  source: string;
  kind: string;
  amountUsd: number;
  occurredAt: string;
}

export interface ProjectPlanSnapshot {
  available: boolean;
  error: string | null;
  file: string;
  projects: PlanProject[];
  tasks: PlanTask[];
  milestones: PlanMilestone[];
  costs: PlanCost[];
  revision: number;
  updatedAt: string;
}

function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function asNumber(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

export function projectPlanFile(dataDir: string): string {
  if(path.basename(dataDir)==="opc-gateway"&&path.basename(path.resolve(dataDir,"../../.."))==="system_agent")
    return path.resolve(dataDir,"../../../../default_agent/app/data/pmhub/pmhub.json");
  // Both are sibling workbench data directories: <agent>/app/data/{gateway,pmhub}/...
  return path.resolve(dataDir, "..", "pmhub", "pmhub.json");
}

export async function readProjectPlan(dataDir: string): Promise<ProjectPlanSnapshot> {
  const file = projectPlanFile(dataDir);
  let raw: string;
  try {
    raw = await readFile(file, "utf8");
  } catch (error) {
    const code = asRecord(error).code;
    return {
      available: false,
      error: code === "ENOENT" ? null : `读取项目中心计划失败：${String(code ?? "read_error")}`,
      file,
      projects: [],
      tasks: [],
      milestones: [],
      costs: [],
      revision: 0,
      updatedAt: "",
    };
  }
  try {
    const doc = asRecord(JSON.parse(raw));
    return {
      available: true,
      error: null,
      file,
      projects: (Array.isArray(doc.projects) ? doc.projects : []).map(asRecord).map((item) => ({
        id: asString(item.id),
        code: asString(item.code),
        name: asString(item.name),
        goal: asString(item.goal),
        businessLine: asString(item.businessLine),
        status: asString(item.status),
        health: asString(item.health),
        owner: asString(item.owner),
        plannedEnd: asString(item.plannedEnd),
        budgetUsd: Math.max(0, asNumber(item.budgetUsd)),
      })).filter((item) => item.id.length > 0),
      tasks: (Array.isArray(doc.tasks) ? doc.tasks : []).map(asRecord).map((item) => ({
        ticketId: asString(item.ticketId),
        projectId: asString(item.projectId),
        milestoneId: asString(item.milestoneId),
        dependencies: (Array.isArray(item.dependencies) ? item.dependencies : [])
          .filter((value): value is string => typeof value === "string" && value.trim().length > 0)
          .map((value) => value.trim()),
      })).filter((item) => item.ticketId.length > 0 && item.projectId.length > 0),
      milestones: (Array.isArray(doc.milestones) ? doc.milestones : []).map(asRecord).map((item) => ({
        id: asString(item.id),
        projectId: asString(item.projectId),
        name: asString(item.name),
        dueAt: asString(item.dueAt),
        status: asString(item.status),
      })).filter((item) => item.id.length > 0),
      costs: (Array.isArray(doc.costs) ? doc.costs : []).map(asRecord).map((item) => ({
        projectId: asString(item.projectId),
        ticketId: asString(item.ticketId),
        source: asString(item.source),
        kind: asString(item.kind),
        amountUsd: Math.max(0, asNumber(item.amountUsd)),
        occurredAt: asString(item.occurredAt),
      })).filter((item) => item.projectId.length > 0),
      revision: Math.max(0, Math.floor(asNumber(doc.revision))),
      updatedAt: asString(doc.updatedAt),
    };
  } catch {
    return {
      available: false,
      error: "项目中心的 pmhub.json 无法解析，依赖和经营汇总暂不可用。",
      file,
      projects: [],
      tasks: [],
      milestones: [],
      costs: [],
      revision: 0,
      updatedAt: "",
    };
  }
}
