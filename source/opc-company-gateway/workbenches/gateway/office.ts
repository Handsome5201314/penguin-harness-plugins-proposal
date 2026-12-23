/**
 * Who is where in the office, and why. The page only draws what is decided here.
 *
 * Every state needs evidence: a live work record, a running native session, an open question, a
 * blocked ticket or a fresh heartbeat. Without evidence a member is away. Nobody looks busy
 * because they are connected.
 */
import { STALE_MS } from "./work.js";
import type { NativeWrite, WorkView } from "./work.js";
import type { GatewayStore } from "./store.js";
import type { Personal } from "./personal.js";
import { MAC_ID, MAC_NAME } from "./inbox.js";
import type { InboxItem, InboxKind } from "./inbox.js";
import { MAC_LIVE_MS } from "./mac-link.js";
import type { MacActivity } from "./mac-link.js";
import type { NativeTicket } from "./types.js";

/**
 * working — evidence that something runs now;      waiting — stopped until the owner decides;
 * blocked — stuck on something that is not the owner; silent — was working, the signal was lost;
 * idle    — reachable with nothing running;        away    — offline, paused, unpaired or unreadable.
 */
export type OfficeState = "waiting" | "blocked" | "silent" | "working" | "idle" | "away";

export interface OfficePerson {
  /** `staff:…`, `expert:…` or `personal:…`, the same ids collaboration requests use; `mac:claude` works through the Mac link. */
  id: string;
  group: "staff" | "entry" | "personal";
  name: string;
  role: string;
  kind: string;
  state: OfficeState;
  /** One sentence: what they do, ask, are stuck on, or why they are away. */
  line: string;
  since: string | null;
  category: string | null;
  projectName: string | null;
  /** Keys of the inbox items this person stopped for, and of the ones that only need a look. */
  asks: string[];
  reviews: string[];
  /** Pieces of work finished today. */
  done: number;
  works: { id: string; line: string; shown: WorkView["shown"]; updatedAt: string }[];
  tickets: { id: string; title: string; status: string; blocked: boolean }[];
  openTickets: number;
  /** The native session to open; `live` when it is the one running now. */
  session: { id: string; live: boolean } | null;
  /** Kinds of operations done through the Mac link, newest first; never what was in them. */
  recent?: { at: string; text: string }[];
}
export interface OfficeView {
  at: string;
  stopped: boolean;
  /** Said out loud on the page, because a missing source must not look like a quiet office. */
  problems: string[];
  people: OfficePerson[];
  /** Who asked whom for something, and how many such requests are open: a new one is a hand-over. */
  handoffs: Handoff[];
}
export interface Handoff { from: string; to: string; n: number }

interface Session { agentId: string; sessionId: string; status: string }
interface Book { desks: Session[]; tickets: { ticketId: string; sessions: Session[] }[] }
interface Employee { agentId: string; name?: string; title?: string; reportsTo?: string | null; state?: string }

/** The kinds that stop somebody. Finished work waiting for a look stops nobody. */
const STOPS: InboxKind[] = ["operation", "need", "decision", "approve", "plan", "confirm"];
const OPEN = ["proposed", "in_progress", "review"];
/** Written the way the products write themselves, whatever the entry was registered as. */
const BRANDS: Record<string, string> = { workbuddy: "WorkBuddy", codex: "Codex", "claude-code": "Claude" };
const STAFF_CACHE_MS = 3000;
/** The portal page calls every minute while it is open. */
const PORTAL_MS = 180_000;
/** What it said it is doing counts this long, then it has to say so again. */
const SAID_MS = 20 * 60_000;

const short = (text: string, max = 90): string => {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > max ? line.slice(0, max) + "…" : line;
};

export class Office {
  private cache: { at: number; read: Promise<{ team: Employee[]; book: Book } | null> } | null = null;

  constructor(
    private readonly store: GatewayStore,
    private readonly personal?: Personal,
    private readonly native?: NativeWrite,
  ) {}

  /** Several open pages share one read of the organization. */
  private staff(): Promise<{ team: Employee[]; book: Book } | null> {
    if (!this.cache || Date.now() - this.cache.at > STAFF_CACHE_MS) this.cache = { at: Date.now(), read: this.readStaff() };
    return this.cache.read;
  }
  private async readStaff(): Promise<{ team: Employee[]; book: Book } | null> {
    if (!this.native) return null;
    try {
      const [chart, book] = await Promise.all([this.native<{ employees?: Employee[] }>("/chart"), this.native<Partial<Book>>("/sessions")]);
      if (!Array.isArray(chart.employees)) return null;
      return { team: chart.employees, book: { desks: book.desks ?? [], tickets: book.tickets ?? [] } };
    } catch {
      return null;
    }
  }

  async view(admin = false): Promise<OfficeView> {
    const problems: string[] = [];
    let inbox: InboxItem[] = [];
    const [staff, { tickets, error }, works] = await Promise.all([
      this.staff(), this.store.tickets(), this.store.work?.views() ?? Promise.resolve([] as WorkView[]),
      this.store.inbox?.list(false, admin).then((items) => { inbox = items; }, () => { problems.push("待办暂时读不到，可能有人在等你但没有显示。"); }),
    ]);
    if (error) problems.push("工单目录暂时读不到。");
    const open = tickets.filter((t) => OPEN.includes(t.status));
    const people: OfficePerson[] = [];
    const day = new Date();
    const today = (at: string | null | undefined): boolean => !!at && Date.parse(at) >= new Date(day.getFullYear(), day.getMonth(), day.getDate()).getTime();

    const add = (p: Pick<OfficePerson, "id" | "group" | "name" | "role" | "kind"> & {
      busy: { line: string; since: string | null; category?: string | null; projectName?: string | null } | null;
      lost?: WorkView; rest: { state: "idle" | "away"; line: string; since: string | null };
      own: NativeTicket[]; done?: number; works?: WorkView[]; session?: OfficePerson["session"]; paused?: boolean; recent?: OfficePerson["recent"];
    }): void => {
      const mine = inbox.filter((i) => i.who === p.id);
      const asks = mine.filter((i) => STOPS.includes(i.kind)), stuck = p.own.filter((t) => t.blocked);
      const first = asks[0];
      const [state, line, since]: [OfficeState, string, string | null] =
        p.busy ? ["working", p.busy.line, p.busy.since]
        : first ? ["waiting", first.ask || first.title, first.at]
        : p.paused ? [p.rest.state, p.rest.line, p.rest.since]
        : p.lost ? ["silent", p.lost.line || p.lost.category, p.lost.updatedAt]
        : stuck.length ? ["blocked", (stuck.length > 1 ? `${stuck.length} 张工单卡住：` : "") + stuck[0]!.blocked, stuck[0]!.updatedAt]
        : [p.rest.state, p.rest.line, p.rest.since];
      const shown = p.works ?? [];
      const lead = shown.find((w) => w.shown === "working") ?? shown[0];
      people.push({
        id: p.id, group: p.group, name: p.name, role: p.role, kind: p.kind, state, line: short(line), since,
        category: p.busy?.category ?? lead?.category ?? null, projectName: p.busy?.projectName ?? lead?.projectName ?? null,
        asks: asks.map((i) => i.key), reviews: mine.filter((i) => !STOPS.includes(i.kind)).map((i) => i.key), done: p.done ?? 0,
        works: shown.slice(0, 5).map((w) => ({ id: w.id, line: w.line || w.category, shown: w.shown, updatedAt: w.updatedAt })),
        tickets: [...p.own].sort((a, b) => Number(!!b.blocked) - Number(!!a.blocked) || (a.updatedAt < b.updatedAt ? 1 : -1))
          .slice(0, 8).map((t) => ({ id: t.ticketId, title: t.title, status: t.status, blocked: !!t.blocked })),
        openTickets: p.own.length, session: p.session ?? null, ...(p.recent ? { recent: p.recent } : {}),
      });
    };

    // ---- employees: the organization's own chart and its running sessions
    if (!staff) problems.push("员工状态暂时读不到，员工没有显示。");
    for (const e of staff?.team ?? []) {
      const runs = (s: Session): boolean => s.agentId === e.agentId && s.status === "running";
      const on = staff!.book.tickets.find((t) => t.sessions.some(runs));
      const desk = staff!.book.desks.find((s) => s.agentId === e.agentId);
      const running = !!on || (!!desk && runs(desk)) || e.state === "running";
      const live = on?.sessions.find(runs)?.sessionId ?? (desk && runs(desk) ? desk.sessionId : null);
      const paused = e.state === "paused";
      add({
        id: "staff:" + e.agentId, group: "staff", name: e.name || e.title || e.agentId, role: e.title || "员工", kind: "staff", paused,
        // The session's own title may quote a chat, so the ticket's title speaks for it.
        busy: running ? { line: tickets.find((t) => t.ticketId === on?.ticketId)?.title ?? "正在处理一次会话", since: null } : null,
        rest: paused ? { state: "away", line: "已暂停", since: null }
          : e.state === "idle" ? { state: "idle", line: "空闲", since: null }
          : { state: "away", line: "状态读不到", since: null },
        own: open.filter((t) => t.owner === "agent:" + e.agentId),
        done: tickets.filter((t) => t.owner === "agent:" + e.agentId && t.status === "done" && today(t.movedAt)).length,
        session: live ? { id: live, live: true } : desk ? { id: desk.sessionId, live: false } : null,
      });
    }

    // ---- entries: their work records first, then a dispatched task, then the heartbeat
    const recent = Date.now() - 86_400_000;
    for (const e of this.store.doc.executors) {
      if (e.status === "revoked") continue;
      const mine = works.filter((w) => w.entry === e.id && w.shown !== "done" && !w.takenBy && (w.need || Date.parse(w.updatedAt) > recent));
      // It asked, or was answered, and no new turn began since: that work stands still, whatever its clock says.
      const paused = (w: WorkView): boolean => {
        const said = w.steps.at(-1)?.at;
        return !!said && (said === w.need?.at || said === w.answer?.at) && !(w.turnAt && w.turnAt > said);
      };
      const live = mine.find((w) => w.shown === "working" && !paused(w));
      const jobs = this.store.doc.assignments.filter((a) => a.executorId === e.id);
      const job = jobs.find((a) => ["starting", "claimed", "in_progress"].includes(a.status));
      const last = mine.find((w) => w.line), answered = last && !last.need && paused(last);
      // A report that just came in proves the entry is there, even one that sends no heartbeat.
      const online = this.store.isOnline(e) || (!!mine[0] && Date.now() - Date.parse(mine[0].updatedAt) < STALE_MS);
      const held = tickets.filter((t) => mine.some((w) => w.ticketId === t.ticketId) && OPEN.includes(t.status));
      add({
        id: "expert:" + e.id, group: "entry", name: BRANDS[e.kind] ?? e.name, role: "入口", kind: e.kind,
        busy: live ? { line: live.line || "正在处理一轮对话，还没写进展", since: live.startedAt, category: live.category, projectName: live.projectName }
          : job ? { line: job.title, since: job.claimedAt } : null,
        lost: mine.find((w) => w.shown === "silent" && !paused(w)),
        rest: e.status !== "active" ? { state: "away", line: e.status === "pending" ? "还没有接入" : "已停用", since: null }
          : !online ? { state: "away", line: e.lastHeartbeatAt ? "离线" : "还没有连接过", since: e.lastHeartbeatAt }
          : { state: "idle", line: answered ? "你已答复，等它继续：" + last.line : last ? "已停下：" + last.line : "空闲", since: last?.updatedAt ?? null },
        own: held, works: mine, done: works.filter((w) => w.entry === e.id && w.shown === "done" && today(w.updatedAt)).length,
      });
    }

    // ---- whoever works from the Mac: no sign-up needed, the link already records each operation
    let mac: MacActivity | null = null;
    if (admin) try { mac = this.store.mac?.read() ?? null; } catch { problems.push("远程 Mac 链接的记录暂时读不到，可能有操作在等你批准但没有显示。"); }
    if (mac) {
      const quiet = mac.last ? Date.now() - Date.parse(mac.last) : Infinity;
      // Its last act was to ask: it stands still until the owner decides, unless it went on with something else.
      const asked = mac.approvals[0] && Date.parse(mac.last ?? "") - Date.parse(mac.approvals[0].at) < 2000;
      add({
        id: MAC_ID, group: "entry", name: MAC_NAME, role: "远程 Mac 链接", kind: "claude-mac",
        busy: mac.running || (quiet < MAC_LIVE_MS && !asked)
          ? { line: `正在公司电脑上干活：${mac.doing}` + (mac.count > 1 ? `，近 10 分钟 ${mac.count} 次操作` : ""), since: mac.last } : null,
        rest: quiet < 3_600_000 ? { state: "idle", line: "已停下，最后一步：" + mac.doing, since: mac.last } : { state: "away", line: "离线", since: mac.last },
        own: [], recent: mac.recent,
      });
    }

    // ---- personal assistants work in a browser: their portal page says it is open, and they may say what they do
    const net = this.personal?.connections();
    for (const a of net?.accounts ?? []) {
      const id = "personal:" + a.owner, links = net!.links.filter((l) => l.from === id || l.to === id);
      const live = a.paired ? a.live : null, here = !!live && Date.now() - live.seen < PORTAL_MS;
      const said = live?.line ? { line: live.line, since: new Date(live.at).toISOString() } : null;
      add({
        id, group: "personal", name: a.name, role: "个人助手", kind: a.owner,
        busy: said && live!.working && Date.now() - live!.at < SAID_MS ? said : null,
        rest: { state: here ? "idle" : "away", since: said?.since ?? null, line: said ? (live!.working ? "最后报到：" : "已做完：") + said.line
          : here ? "公司页面开着，空闲" : a.paired ? "已配对，公司页面没有打开" : a.pending ? "等待配对" : "未配对" },
        own: open.filter((t) => links.some((l) => l.ticket === t.ticketId)),
      });
    }
    return { at: new Date().toISOString(), stopped: this.store.doc.settings.emergencyStop, problems, people,
      handoffs: Object.values((net?.links ?? []).reduce<Record<string, Handoff>>((all, l) => {
        if (l.from !== l.to) (all[l.from + ">" + l.to] ??= { from: l.from, to: l.to, n: 0 }).n++;
        return all;
      }, {})) };
  }
}
