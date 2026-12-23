/** Everything that waits for the owner, in one list: read from the systems that own it, never copied. */
import { GatewayError, containsSensitiveText } from "./store.js";
import type { GatewayStore } from "./store.js";
import type { MacApproval } from "./mac-link.js";
import type { Personal } from "./personal.js";
import type { PlanView } from "./plans.js";
import type { NativeTicket } from "./types.js";
import { keyOf } from "./work.js";
import type { NativeWrite, WorkLog } from "./work.js";

export type InboxKind = "decision" | "need" | "approve" | "accept" | "confirm" | "plan" | "review" | "recheck" | "trouble" | "operation" | "collab";
export interface InboxItem {
  /** Changes whenever the thing being asked changes, so an old answer can never hit a new question. */
  key: string;
  kind: InboxKind;
  title: string;
  ask: string;
  from: string;
  /** The same person as an id: `staff:…`, `expert:…` or `personal:…`; null when it is the owner. */
  who: string | null;
  at: string;
  tickets: { id: string; title: string }[];
  /** Id inside the owning system: a work record, an assignment or a collaboration request. */
  ref: string | null;
}

/** Whoever works from the Mac through the link. The link knows its token, not which chat is using it. */
export const MAC_ID = "mac:claude", MAC_NAME = "Claude Mac";

/** A blocker is the owner's only when it says so; other blockers stay with the ticket's owner. */
const OWNER = /董事长|帅帅|等你|需你|用户(?:确认|批准|授权|决定)|人工(?:确认|批准|审批|操作)/;
const WEEK = 7 * 86_400_000;
const ORDER: InboxKind[] = ["operation", "need", "decision", "approve", "plan", "confirm", "review", "accept", "collab", "trouble", "recheck"];

function refuse(message: string, status = 409): never {
  throw new GatewayError(status, "inbox", message);
}

export class Inbox {
  constructor(
    private readonly store: GatewayStore,
    private readonly work: WorkLog,
    private readonly personal?: Personal,
    private readonly native?: NativeWrite,
  ) {}

  /** `admin` adds what only the administrator may see and approve. `act` never asks for it, so no answer can reach those. */
  async list(force = false, admin = false): Promise<InboxItem[]> {
    const { tickets, error } = await this.store.tickets(force);
    if (error) refuse("工单目录暂时读不到，待办可能不完整。", 503);
    const now = Date.now(), items: InboxItem[] = [];
    const person = (id: string): string => id.startsWith("user:") ? "你" : this.store.company?.nameOf(id.slice(6)) ?? id.slice(6);
    const who = (id: string): string | null => id.startsWith("agent:") ? "staff:" + id.slice(6) : null;
    const one = (t: NativeTicket) => [{ id: t.ticketId, title: t.title }];

    for (const r of this.work.needs()) {
      const ticket = tickets.find((t) => t.ticketId === r.ticketId);
      items.push({ key: keyOf("need", r.id, r.need!.at), kind: "need", title: r.line || r.category, ask: r.need!.text,
        from: this.store.findExecutor(r.entry)?.name ?? r.entry, who: "expert:" + r.entry, at: r.need!.at, tickets: ticket ? one(ticket) : [], ref: r.id });
    }

    let plans: PlanView | undefined;
    try { plans = this.store.plans?.read(); } catch {
      items.push({ key: keyOf("plans", new Date(now).toISOString().slice(0, 10)), kind: "trouble", title: "项目中心的审批暂时读不到",
        ask: "项目中心的数据文件打不开，那边等你处理的事可能没有列出来。", from: "项目中心", who: null, at: new Date(now).toISOString(), tickets: [], ref: null });
    }

    // Tickets of one owner blocked by word-for-word the same question are one decision.
    const groups = new Map<string, NativeTicket[]>();
    for (const t of tickets)
      if (t.blocked && (OWNER.test(t.blocked) || plans?.tickets.has(t.ticketId)) && ["proposed", "in_progress", "review"].includes(t.status)) {
        const id = t.owner + "\n" + t.blocked;
        groups.set(id, [...(groups.get(id) ?? []), t]);
      }
    for (const [id, group] of groups) {
      const first = group[0]!;
      items.push({ key: keyOf("decision", id, ...group.map((t) => t.ticketId).sort()), kind: "decision",
        title: group.length > 1 ? `${group.length} 张工单等同一个决定` : first.title, ask: first.blocked!, from: person(first.owner), who: who(first.owner),
        at: group.map((t) => t.updatedAt).sort()[0]!, tickets: group.flatMap(one), ref: null });
    }

    for (const t of tickets) {
      if (t.status === "review" && !t.blocked)
        items.push({ key: keyOf("accept", t.ticketId, t.movedAt ?? ""), kind: "accept", title: t.title,
          ask: t.result || t.progress.at(-1) || "已移交验收，未填写成果说明。", from: person(t.owner), who: who(t.owner), at: t.movedAt ?? t.updatedAt, tickets: one(t), ref: null });
      // An employee can still close a ticket natively; the owner's final word is asked for here.
      if (t.status === "done" && t.movedBy?.startsWith("agent:") && t.movedAt && now - Date.parse(t.movedAt) < WEEK)
        items.push({ key: keyOf("recheck", t.ticketId, t.movedAt), kind: "recheck", title: t.title,
          ask: (t.movedBy === t.owner ? "负责人自己关的单，没有第二人核对。" : `由 ${person(t.movedBy)} 关单。`) + (t.result ? " " + t.result : " 未填写成果说明。"),
          from: person(t.movedBy), who: who(t.movedBy), at: t.movedAt, tickets: one(t), ref: null });
    }

    for (const a of this.store.doc.assignments) {
      const kind: InboxKind | null = a.status === "awaiting_approval" ? "approve" : a.status === "submitted" ? "accept"
        : (a.status === "failed" || a.status === "expired") && now - Date.parse(a.updatedAt) < WEEK ? "trouble" : null;
      if (!kind || (kind === "accept" && items.some((i) => i.kind === "accept" && i.tickets[0]?.id === a.ticketId))) continue;
      items.push({ key: keyOf(kind, a.id, String(a.version)), kind, title: a.title,
        ask: a.approval && kind === "approve" ? a.approval.reason : kind === "trouble" ? a.failure?.reason ?? "执行超时" : a.result?.summary ?? "",
        from: this.store.findExecutor(a.executorId)?.name ?? a.executorId, who: "expert:" + a.executorId, at: a.updatedAt, tickets: [{ id: a.ticketId, title: a.title }], ref: a.id });
    }

    for (const r of this.personal?.pendingForOwner((id) => tickets.some((t) => t.ticketId === id && ["done", "rejected"].includes(t.status))) ?? [])
      items.push({ key: keyOf("confirm", r.id, r.state), kind: "confirm", title: r.goal.split("\n").at(-1)!.slice(0, 80),
        ask: r.state === "new" ? `申请协作，验收标准：${r.criteria}` : r.state === "rework" ? "评审意见为返工，等你退回。" : "成果已回传，等你核对。",
        from: r.name, who: r.who, at: new Date(r.at).toISOString(), tickets: r.ticket ? [{ id: r.ticket, title: r.ticket }] : [], ref: r.id });

    // A blocker's own approval says the same as its ticket's decision above.
    const decided = new Set(items.filter((i) => i.kind === "decision").flatMap((i) => i.tickets.map((t) => t.id)));
    for (const a of plans?.approvals ?? [])
      if (!decided.has(a.ticketId))
        items.push({ key: keyOf("plan", a.id, String(a.version)), kind: "plan", title: a.title, ask: a.ask || "未填写说明。",
          from: [person(a.by), a.project].filter(Boolean).join(" · "), who: who(a.by), at: a.at, tickets: [], ref: a.id });

    // Work that came back from a collaboration project; it is taken or sent back on its own page.
    for (const r of this.store.collab?.waiting() ?? [])
      items.push({ key: keyOf("collab", r.key), kind: "collab", title: r.title, ask: "成果已在协作项目里通过。你收下后才会写进公司工单。", from: [r.who, r.project].filter(Boolean).join(" · "), who: null, at: r.at, tickets: [], ref: r.key });

    const site = this.store.site?.view(), waits = site?.waiting;
    if (site && waits && waits.messages + waits.updates > 0) {
      const what = [waits.messages ? `${waits.messages} 条留言` : "", waits.updates ? `${waits.updates} 条每日更新` : ""].filter(Boolean).join("、");
      items.push({ key: keyOf("review", String(waits.messages), String(waits.updates), waits.oldest ?? ""), kind: "review", title: `个人网站有 ${what}等你审核`,
        ask: "在网站后台通过后才会公开显示。", from: "个人 IP 网站", who: null, at: waits.oldest ?? site.checkedAt!, tickets: [], ref: null });
    }
    if (site?.downSince)
      items.push({ key: keyOf("site", site.downSince), kind: "trouble", title: site.site === "down" ? "个人网站打不开" : "个人网站的后台打不开",
        ask: "公司连续两次没有打开它，恢复后这条会自动消失。", from: "个人 IP 网站", who: null, at: site.downSince, tickets: [], ref: null });
    if (site?.backend === "open")
      items.push({ key: keyOf("site", "open"), kind: "trouble", title: "个人网站的后台没有要求登录", ask: "不登录也能读到后台内容，请马上检查。", from: "个人 IP 网站", who: null, at: site.checkedAt!, tickets: [], ref: null });

    for (const c of this.store.channels?.down() ?? [])
      items.push({ key: keyOf("channel", c.id, c.since), kind: "trouble", title: `${c.name}没有启动`,
        ask: `用到它的智能体会报错。原因：${c.reason}。打开应用「模型接入」可以看详情；启动后这条会自动消失。`, from: "模型接入", who: null, at: c.since, tickets: [], ref: null });

    const base = this.store.sandbox?.down();
    if (base)
      items.push({ key: keyOf("sandbox", base.since), kind: "trouble", title: "Octop 的沙箱没有启动",
        ask: `Octop 里大部分智能体要在沙箱里运行，现在用不了。原因：${base.reason}。公司会继续重试，恢复后这条会自动消失。`, from: "Octop 沙箱", who: null, at: base.since, tickets: [], ref: null });

    if (admin) {
      let waiting: MacApproval[] = [];
      try { waiting = this.store.mac?.read()?.approvals ?? []; } catch { /* the office says that these records cannot be read */ }
      for (const a of waiting)
        items.push({ key: "mac:" + a.id, kind: "operation", title: a.risk.split(/[（(]/)[0] || "公司电脑上的操作",
          ask: `${a.risk}\n具体操作：${a.summary}`, from: MAC_NAME, who: MAC_ID, at: a.at, tickets: [], ref: a.id });
    }

    return items.filter((i) => !this.work.acked(i.key))
      .map((i) => ({ ...i, // What is approved must be readable to its last word.
        ask: i.kind !== "operation" && i.ask.length > 600 ? i.ask.slice(0, 600) + "…" : i.ask }))
      .sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind) || (a.at < b.at ? 1 : -1));
  }

  private async post(ticketId: string, action: string, body: object): Promise<void> {
    if (!this.native) refuse("当前无法写入原生工单。", 503);
    await this.native(`/tickets/${encodeURIComponent(ticketId)}/${action}`, "POST", body);
  }

  /** Each ticket is written on its own; the answer says exactly which ones failed. */
  private async each(ids: string[], write: (id: string) => Promise<void>): Promise<{ done: string[]; failed: string[] }> {
    const done: string[] = [], failed: string[] = [];
    for (const id of ids) {
      try { await write(id); done.push(id); } catch { failed.push(id); }
    }
    return { done, failed };
  }

  async act(action: string, body: Record<string, unknown>): Promise<Record<string, unknown>> {
    const by = String(body.actor ?? "");
    // The console sets this from the signed-in person; an agent has no way to supply it.
    if (!by.startsWith("owner:")) refuse("仅限公司所有者。", 403);
    const text = typeof body.text === "string" ? body.text.trim() : "";
    if (text.length > 1000) refuse("请控制在 1000 字以内。", 400);
    if (containsSensitiveText(text)) refuse("内容含有凭据或隐私信息，请改写后再提交。", 400);
    const keys = Array.isArray(body.keys) ? body.keys.filter((k): k is string => typeof k === "string").slice(0, 50) : [];
    const now = await this.list(true);
    const items = keys.map((key) => now.find((i) => i.key === key) ?? refuse("内容已变化，请刷新后再处理。"));
    if (!items.length) refuse("没有选择事项。", 400);
    const only = (...kinds: InboxKind[]): void => {
      if (items.some((i) => !kinds.includes(i.kind))) refuse("所选事项不能这样处理。", 400);
    };
    const audit = (what: string, detail: string): void =>
      this.store.audit({ kind: "business", actor: by, action: "inbox." + action, target: what, detail });

    if (action === "answer") {
      only("need", "decision");
      if (!text) refuse("请填写你的决定。", 400);
      const failed: string[] = [];
      for (const item of items) {
        const result = await this.each(item.tickets.map((t) => t.id), async (id) => {
          await this.post(id, "progress", { text: "董事长答复：" + text });
          // Unblocking is what lets the ticket's owner go on in its next native sweep.
          if (item.kind === "decision" && body.resume === true) await this.post(id, "unblock", {});
        });
        failed.push(...result.failed);
        if (item.kind === "need") this.work.answer(item.ref!, text, by);
        else if (!result.failed.length && body.resume !== true) this.work.ack([item.key], by);
        audit(item.tickets.map((t) => t.id).join(" ") || item.ref!, body.resume === true ? "答复并解除阻塞" : "仅记录答复");
      }
      await this.store.commit();
      return { failed };
    }
    if (action === "accept") {
      only("accept", "recheck");
      if (items.some((i) => i.ref)) refuse("执行器提交的成果请到任务中心验收。", 400);
      const closing = items.filter((i) => i.kind === "accept");
      const { failed } = await this.each(closing.map((i) => i.tickets[0]!.id), (id) =>
        this.post(id, "move", { status: "done", reason: "董事长验收通过" + (text ? "：" + text : "") }));
      this.work.ack(items.filter((i) => i.kind === "recheck").map((i) => i.key), by);
      for (const i of items) if (!failed.includes(i.tickets[0]!.id)) audit(i.tickets[0]!.id, "验收通过");
      await this.store.commit();
      return { failed };
    }
    if (action === "rework") {
      only("accept", "recheck");
      if (!text) refuse("请写明需要返工的地方。", 400);
      if (items.some((i) => i.ref)) refuse("执行器提交的成果请到任务中心退回。", 400);
      const { failed } = await this.each(items.map((i) => i.tickets[0]!.id), async (id) => {
        await this.post(id, "progress", { text: "董事长要求返工：" + text });
        await this.post(id, "move", { status: "in_progress" });
      });
      for (const i of items) if (!failed.includes(i.tickets[0]!.id)) audit(i.tickets[0]!.id, "退回返工");
      await this.store.commit();
      return { failed };
    }
    if (action === "dismiss") {
      only("trouble", "decision", "recheck", "confirm", "review", "plan", "collab");
      if (items.some((i) => i.kind === "confirm" && !i.tickets.length)) refuse("新的协作申请请确认建单或退回。", 400);
      this.work.ack(items.map((i) => i.key), by);
      audit(items.map((i) => i.title).join(" / ").slice(0, 300), "暂不处理");
      await this.store.commit();
      return { failed: [] };
    }
    return refuse("不支持的操作。", 400);
  }
}
