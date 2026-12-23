/** What the project hub (项目中心) holds for the owner. The file is that app's own and only read here. */
import { readFileSync, statSync } from "node:fs";

export interface PlanApproval { id: string; title: string; ask: string; project: string; by: string; at: string; ticketId: string; version: number }
export interface PlanView { approvals: PlanApproval[]; tickets: Set<string> }
type Row = Record<string, unknown>;

const OWNER = "user:admin";
const rows = (value: unknown): Row[] => (Array.isArray(value) ? value.filter((v): v is Row => typeof v === "object" && v !== null) : []);
const text = (value: unknown): string => (typeof value === "string" ? value : "");

export class ProjectPlans {
  private stamp = "";
  private last: PlanView = { approvals: [], tickets: new Set() };
  constructor(private readonly file: string) {}

  /** `approvals`: what the owner may sign there. `tickets`: whose blocker names the owner. Throws when the file cannot be read. */
  read(): PlanView {
    const at = statSync(this.file, { throwIfNoEntry: false });
    if (!at) return { approvals: [], tickets: new Set() };
    const stamp = `${at.mtimeMs}:${at.size}`;
    if (stamp === this.stamp) return this.last;
    const doc = JSON.parse(readFileSync(this.file, "utf8")) as Row;
    const names = new Map(rows(doc.projects).map((p) => [text(p.id), text(p.name)]));
    this.last = {
      // Nobody signs what they filed themselves, the owner included: those are settled by their ticket.
      approvals: rows(doc.approvals).filter((a) => a.status === "pending" && a.requestedBy !== OWNER).map((a) => ({
        id: text(a.id), title: text(a.title) || "项目审批", project: names.get(text(a.projectId)) ?? "", by: text(a.requestedBy), at: text(a.requestedAt),
        ask: [text(a.detail), typeof a.amountUsd === "number" && a.amountUsd > 0 ? `金额 ${a.amountUsd} 美元` : ""].filter(Boolean).join("\n"),
        ticketId: text(a.ticketId), version: Number(a.version) || 0,
      })),
      tickets: new Set(rows(doc.blockers).filter((b) => b.status === "open" && b.decisionOwner === OWNER).map((b) => text(b.ticketId)).filter(Boolean)),
    };
    this.stamp = stamp;
    return this.last;
  }
}
