/**
 * One shared record of what every entry (WorkBuddy, Codex, Claude, …) is working on.
 *
 * Two sources feed the same record. The entry's own daemon reports turns automatically: only
 * "a turn started / is alive / ended" plus a fixed category, never any text. The agent itself may
 * add one redacted line, the ticket it works on, artifacts, and what it needs from the owner.
 *
 * Native tickets stay the source of truth for work. This file never closes one: an entry can hand
 * a ticket in for review, final acceptance is always the owner's.
 */
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { atomicJson } from "./atomic.js";
import { GatewayError, containsSensitiveText, sha256 } from "./store.js";
import type { GatewayStore } from "./store.js";
import type { Executor, NativeTicket } from "./types.js";

/** Writes to the organization's own ticket API. Injected by the host; absent in a bare test. */
export type NativeWrite = <T>(path: string, method?: string, body?: object) => Promise<T>;

export const CATEGORIES = [
  "工单与智能体协作",
  "运维与服务检查",
  "产品开发与验收",
  "业务增长",
  "内容与设计",
  "经营分析",
  "其他公司业务",
] as const;

export interface WorkStep { at: string; text: string }
export interface WorkRecord {
  id: string;
  entry: string;
  /** Digest of the entry's own session id; the id itself never arrives here. */
  session: string | null;
  state: "working" | "idle" | "done";
  category: string;
  /** The agent's own one-line progress; empty while only automatic signals exist. */
  line: string;
  projectId: string | null;
  ticketId: string | null;
  need: { text: string; at: string } | null;
  answer: { text: string; at: string } | null;
  steps: WorkStep[];
  artifacts: string[];
  tokens: number;
  turns: number;
  /** When the last turn began; absent until an entry's daemon has announced one. */
  turnAt?: string;
  startedAt: string;
  updatedAt: string;
  /** The record this one continues, and the one that took it over. */
  from: string | null;
  takenBy: string | null;
}
interface WorkFile { version: 1; records: WorkRecord[]; acks: Record<string, { at: string; by: string }> }

const MAX_RECORDS = 400;
const MAX_STEPS = 40;
const KEEP_MS = 30 * 86_400_000;
/** A turn that has sent nothing for this long is shown as "no signal", never as still working. */
export const STALE_MS = 10 * 60_000;
const NEW_TICKETS_PER_DAY = 10;
const PRIVATE = /私聊|聊天记录|家庭群|微信原文|患者|病历|未成年|身份证|[a-z]:[\\/]|https?:|(?<!\d)1[3-9]\d{9}(?!\d)/i;

function bad(message: string, status = 400): never {
  throw new GatewayError(status, "work", message);
}
export function cleanLine(value: unknown, max: number, label = "进展"): string {
  const text = typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
  if (!text) bad(`缺少${label}。`);
  if (text.length > max) bad(`${label}请控制在 ${max} 字以内。`);
  if (containsSensitiveText(text) || PRIVATE.test(text)) bad(`${label}含有不宜上报的内容（凭据、隐私、路径或链接），请改写。`);
  return text;
}
const optional = (value: unknown): string => (typeof value === "string" ? value.trim() : "");

export interface WorkView extends Omit<WorkRecord, "session"> {
  entryName: string;
  entryKind: string;
  online: boolean;
  /** What to draw. `silent` = was working, but no signal for STALE_MS or the entry is offline. */
  shown: "working" | "waiting" | "silent" | "idle" | "done";
  ticketTitle: string | null;
  projectName: string | null;
}

export class WorkLog {
  private readonly file: string;
  private doc: WorkFile;

  constructor(private readonly store: GatewayStore, private readonly native?: NativeWrite) {
    this.file = path.join(store.dataDir, "work-v1.json");
    this.doc = existsSync(this.file)
      ? (JSON.parse(readFileSync(this.file, "utf8")) as WorkFile)
      : { version: 1, records: [], acks: {} };
  }

  private save(): void {
    const cutoff = Date.now() - KEEP_MS;
    this.doc.records = this.doc.records
      .filter((r) => r.need !== null || Date.parse(r.updatedAt) > cutoff)
      .slice(-MAX_RECORDS);
    for (const [key, ack] of Object.entries(this.doc.acks))
      if (Date.parse(ack.at) < cutoff) delete this.doc.acks[key];
    atomicJson(this.file, this.doc);
  }

  private create(entry: string, at: string, fields: Partial<WorkRecord>): WorkRecord {
    const record: WorkRecord = {
      id: "wk_" + randomBytes(6).toString("hex"), entry, session: null, state: "working",
      category: "其他公司业务", line: "", projectId: null, ticketId: null, need: null, answer: null,
      steps: [], artifacts: [], tokens: 0, turns: 0, startedAt: at, updatedAt: at, from: null, takenBy: null,
      ...fields,
    };
    this.doc.records.push(record);
    return record;
  }

  // ------------------------------------------------------------ automatic turn signals

  auto(executor: Executor, body: Record<string, unknown>): { id: string | null } {
    const session = optional(body.session);
    const phase = body.phase;
    if (!/^[a-f0-9]{40}$/.test(session)) bad("session 需为会话编号的摘要。");
    if (phase !== "start" && phase !== "beat" && phase !== "end") bad("phase 无效。");
    const category = (CATEGORIES as readonly string[]).includes(optional(body.category))
      ? optional(body.category) : null;
    // A daemon that was down catches up late, so the turn's own clock counts, never the future.
    const stamp = Date.parse(optional(body.at));
    const at = new Date(Math.min(Number.isFinite(stamp) ? stamp : Date.now(), Date.now())).toISOString();
    let record = this.doc.records.filter((r) => r.entry === executor.id && r.session === session).at(-1);
    if (phase === "start") {
      if (record?.state === "done") {
        // The same chat goes on after its work was handed in: that is new work.
        record.session = null;
        record = undefined;
      }
      record ??= this.create(executor.id, at, { session });
      record.state = "working";
      record.turns += 1;
      record.turnAt = at;
      if (category && !record.line) record.category = category;
    } else {
      if (!record || record.state === "done") return { id: record?.id ?? null };
      record.state = phase === "beat" ? "working" : "idle";
    }
    if (at > record.updatedAt) record.updatedAt = at;
    record.tokens += Math.max(0, Math.floor(Number(body.tokens) || 0));
    this.save();
    return { id: record.id };
  }

  // ------------------------------------------------------------ what the agent itself reports

  private own(executor: Executor, body: Record<string, unknown>): WorkRecord {
    const id = optional(body.id), session = optional(body.session);
    const mine = this.doc.records.filter((r) => r.entry === executor.id && r.state !== "done");
    const found = id ? mine.find((r) => r.id === id)
      : session ? mine.filter((r) => r.session === session).at(-1)
      : mine.filter((r) => r.line).length === 1 ? mine.find((r) => r.line) : undefined;
    return found ?? bad("没有对应的进行中工作，请先 start，或用 id 指定。", 404);
  }

  private async openTicket(id: string): Promise<NativeTicket> {
    const ticket = (await this.store.tickets(true)).tickets.find((t) => t.ticketId === id);
    if (!ticket) bad("没有这张工单。", 404);
    if (ticket.status === "done" || ticket.status === "rejected") bad("工单已关闭，不能继续登记。", 409);
    return ticket;
  }

  /** Best effort: the record is already saved, and the caller is told when the ticket was not. */
  private async note(executor: Executor, ticketId: string | null, text: string): Promise<"none" | "ok" | "failed"> {
    if (!ticketId || !this.native) return "none";
    try {
      await this.native(`/tickets/${encodeURIComponent(ticketId)}/progress`, "POST", { text: `[入口 ${executor.name}] ${text}` });
      return "ok";
    } catch {
      this.store.log("[agent-gateway] entry progress was not written to the native ticket");
      return "failed";
    }
  }

  async report(executor: Executor, body: Record<string, unknown>): Promise<Record<string, unknown>> {
    const action = body.action;
    if (action === "auto") return this.auto(executor, body);
    if (action === "start") return this.start(executor, body);
    if (action === "take") return this.take(executor, body);
    if (action !== "update" && action !== "need" && action !== "done") bad("不支持的 action。");
    const record = this.own(executor, body);
    const line = cleanLine(body.line, action === "need" ? 200 : 80, action === "need" ? "需要决定的事" : "进展");
    const artifacts = this.artifacts(body.artifacts);
    const now = new Date().toISOString();
    if (action === "need") record.need = { text: line, at: now };
    else {
      record.line = line;
      record.need = action === "done" ? null : record.need;
    }
    if (action === "update" && body.resolved === true) record.need = null;
    record.answer = action === "need" ? null : record.answer;
    record.state = action === "done" ? "done" : "working";
    record.artifacts = [...new Set([...record.artifacts, ...artifacts])].slice(-20);
    record.steps = [...record.steps, { at: now, text: (action === "need" ? "等你决定：" : action === "done" ? "完成：" : "") + line }].slice(-MAX_STEPS);
    record.updatedAt = now;
    this.save();
    let native: string = "none";
    if (action !== "update") native = await this.note(executor, record.ticketId, (action === "need" ? "等董事长决定：" : "已完成，待验收：") + line);
    if (action === "done" && record.ticketId && native === "ok") native = await this.handIn(record.ticketId);
    return { id: record.id, native };
  }

  /** Hands a ticket in for the owner's acceptance; an employee's ticket is left to that employee. */
  private async handIn(ticketId: string): Promise<string> {
    const ticket = (await this.store.tickets(true)).tickets.find((t) => t.ticketId === ticketId);
    if (!ticket || !ticket.owner.startsWith("user:") || !["proposed", "in_progress"].includes(ticket.status)) return "ok";
    try {
      await this.native!(`/tickets/${encodeURIComponent(ticketId)}/move`, "POST", { status: "review" });
      return "review";
    } catch {
      return "failed";
    }
  }

  private artifacts(raw: unknown): string[] {
    if (!Array.isArray(raw)) return [];
    const roots = this.store.doc.settings.workspaceRoots;
    return raw.slice(0, 20).map((item) => {
      const given = optional(item);
      for (const root of roots) {
        const relative = path.win32.relative(root, path.win32.resolve(root, given));
        if (given && !relative.startsWith("..") && !path.win32.isAbsolute(relative) && relative.length <= 200 && !containsSensitiveText(relative))
          return relative.replaceAll("\\", "/");
      }
      return bad("产物需位于公司工作区内。");
    });
  }

  private async place(body: Record<string, unknown>): Promise<{ ticketId: string | null; projectId: string | null }> {
    const ticketId = optional(body.ticketId) || null;
    if (ticketId) await this.openTicket(ticketId);
    const plan = await this.store.projectPlan();
    const projectId = optional(body.projectId) || plan.tasks.find((t) => t.ticketId === ticketId)?.projectId || null;
    if (optional(body.projectId) && !plan.projects.some((p) => p.id === projectId)) bad("没有这个项目。", 404);
    return { ticketId, projectId };
  }

  private async start(executor: Executor, body: Record<string, unknown>): Promise<Record<string, unknown>> {
    const line = cleanLine(body.line, 80);
    const place = await this.place(body);
    const wanted = body.newTicket;
    if (wanted && typeof wanted === "object" && !place.ticketId) place.ticketId = await this.newTicket(executor, wanted as Record<string, unknown>);
    const now = new Date().toISOString();
    const session = optional(body.session);
    // The daemon has usually announced this turn already; add to that record instead of a second one.
    const live = this.doc.records.filter((r) => r.entry === executor.id && r.state !== "done" && !r.line &&
      (session ? r.session === session : r.state === "working" && Date.now() - Date.parse(r.updatedAt) < STALE_MS));
    const record = live.length === 1 ? live[0]! : this.create(executor.id, now, { session: /^[a-f0-9]{40}$/.test(session) ? session : null });
    const category = optional(body.category);
    if ((CATEGORIES as readonly string[]).includes(category)) record.category = category;
    Object.assign(record, place, { line, state: "working", updatedAt: now });
    record.steps.push({ at: now, text: "开始：" + line });
    this.save();
    return { id: record.id, ...place, native: await this.note(executor, place.ticketId, "开始推进：" + line) };
  }

  private async newTicket(executor: Executor, wanted: Record<string, unknown>): Promise<string> {
    if (!this.native) bad("当前无法建单。", 503);
    const title = cleanLine(wanted.title, 80, "工单标题");
    const goal = cleanLine(wanted.goal, 600, "工单目标");
    const acceptanceCriteria = cleanLine(wanted.criteria, 400, "验收标准");
    const prefix = `entry-${executor.id.replace(/[^a-z0-9]/gi, "").toLowerCase()}-`;
    const { tickets } = await this.store.tickets(true);
    const same = tickets.find((t) => t.ticketId.includes(prefix) && t.title === title && !["done", "rejected"].includes(t.status));
    if (same) return same.ticketId;
    const today = new Date().toISOString().slice(0, 10);
    if (tickets.filter((t) => t.ticketId.includes(`${today}-${prefix}`)).length >= NEW_TICKETS_PER_DAY) bad("该入口今天新建的工单已达上限，请关联已有工单。", 429);
    const made = await this.native<{ ticketId?: string; ticket?: { ticketId?: string } }>("/tickets", "POST",
      { slug: prefix + randomBytes(3).toString("hex"), title, goal, acceptanceCriteria });
    const id = made.ticketId ?? made.ticket?.ticketId;
    if (!id) bad("建单结果待核对，请先查看工单列表。", 502);
    await this.native(`/tickets/${encodeURIComponent(id)}/move`, "POST", { status: "in_progress" }).catch(() =>
      this.store.log("[agent-gateway] entry ticket was created but not moved to in_progress"));
    return id;
  }

  /** Another entry picks the work up where it was left. */
  private async take(executor: Executor, body: Record<string, unknown>): Promise<Record<string, unknown>> {
    const old = this.doc.records.find((r) => r.id === optional(body.id));
    if (!old || old.state === "done" || !old.line) bad("这项工作不存在或已结束。", 404);
    if (old.entry === executor.id) return { id: old.id, line: old.line, steps: old.steps };
    if (old.state === "working" && Date.now() - Date.parse(old.updatedAt) < STALE_MS) bad("原入口仍在推进，请等它停下再接手。", 409);
    if (old.ticketId) await this.openTicket(old.ticketId);
    const now = new Date().toISOString();
    const next = this.create(executor.id, now, {
      category: old.category, line: old.line, projectId: old.projectId, ticketId: old.ticketId,
      need: old.need, answer: old.answer, artifacts: [...old.artifacts], from: old.id,
      steps: [...old.steps, { at: now, text: `由 ${executor.name} 接手` }].slice(-MAX_STEPS),
    });
    Object.assign(old, { state: "done", need: null, takenBy: next.id, updatedAt: now });
    this.save();
    await this.note(executor, next.ticketId, "接手推进：" + next.line);
    return { id: next.id, line: next.line, steps: next.steps, answer: next.answer, artifacts: next.artifacts, ticketId: next.ticketId, projectId: next.projectId };
  }

  // ------------------------------------------------------------ reading

  async views(): Promise<WorkView[]> {
    const [{ tickets }, plan] = await Promise.all([this.store.tickets(), this.store.projectPlan()]);
    return this.doc.records.map(({ session: _session, ...r }) => {
      const executor = this.store.findExecutor(r.entry);
      const online = executor ? this.store.isOnline(executor) : false;
      const silent = r.state === "working" && Date.now() - Date.parse(r.updatedAt) > STALE_MS;
      return {
        ...r, online, entryName: executor?.name ?? "(已删除)", entryKind: executor?.kind ?? "custom",
        shown: r.state === "done" ? "done" as const : silent ? "silent" as const : r.state === "working" ? "working" as const : r.need ? "waiting" as const : "idle" as const,
        ticketTitle: tickets.find((t) => t.ticketId === r.ticketId)?.title ?? null,
        projectName: plan.projects.find((p) => p.id === r.projectId)?.name ?? null,
      };
    }).sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1));
  }

  /** For an entry: its own work, and — for a leading entry — everything it could pick up. */
  async forEntry(executor: Executor, lead: boolean): Promise<Record<string, unknown>> {
    const open = (await this.views()).filter((r) => r.state !== "done" && r.line);
    const brief = (r: WorkView) => ({ id: r.id, entry: r.entryName, shown: r.shown, category: r.category, line: r.line,
      ticketId: r.ticketId, projectId: r.projectId, need: r.need?.text ?? null, answer: r.answer?.text ?? null, updatedAt: r.updatedAt, last: r.steps.slice(-3) });
    const plan = lead ? await this.store.projectPlan() : null;
    return {
      mine: open.filter((r) => r.entry === executor.id).map(brief),
      others: lead ? open.filter((r) => r.entry !== executor.id).map(brief) : [],
      projects: (plan?.projects ?? []).filter((p) => !["done", "completed", "cancelled", "archived"].includes(p.status)).map((p) => ({ id: p.id, name: p.name, status: p.status })),
      tickets: lead ? (await this.store.tickets()).tickets.filter((t) => ["proposed", "in_progress"].includes(t.status)).map((t) => ({ ticketId: t.ticketId, title: t.title, owner: t.owner, status: t.status })) : [],
      categories: CATEGORIES,
    };
  }

  // ------------------------------------------------------------ the owner's side

  answer(id: string, text: string, by: string): void {
    const record = this.doc.records.find((r) => r.id === id && r.need);
    if (!record) bad("这件事已经处理过了。", 409);
    const now = new Date().toISOString();
    record.answer = { text, at: now };
    record.need = null;
    record.steps = [...record.steps, { at: now, text: "你已答复：" + text }].slice(-MAX_STEPS);
    this.save();
    this.store.audit({ kind: "business", actor: by, action: "work.answered", target: id });
  }

  acked(key: string): boolean { return Object.hasOwn(this.doc.acks, key); }
  ack(keys: string[], by: string): void {
    const at = new Date().toISOString();
    for (const key of keys) this.doc.acks[key] = { at, by };
    this.save();
  }
  needs(): WorkRecord[] { return this.doc.records.filter((r) => r.need !== null); }
}

export const keyOf = (...parts: string[]): string => sha256(parts.join("\n")).slice(0, 24);
