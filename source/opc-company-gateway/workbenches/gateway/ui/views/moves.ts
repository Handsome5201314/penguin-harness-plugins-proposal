/**
 * What somebody watching would have noticed between two looks at the office. Pure, so it can be tested:
 * a figure only moves or speaks because one of these facts changed.
 */
export type ActorState = "waiting" | "blocked" | "silent" | "working" | "idle" | "away";
export interface Actor {
  id: string; group: "staff" | "entry" | "personal"; kind: string;
  /** What the tag says. */
  name: string;
  state: ActorState;
  since: string | null;
  /** What it works on, asks or is stuck on; null when that is unknown or not for this audience. */
  about: string | null;
  /** Questions open, results waiting for a look, pieces finished today. */
  asks: number; delivered: number; done: number;
}
export interface Handoff { from: string; to: string; n: number }
export type MoveKind = "handoff" | "deliver" | "done" | "ask" | "answered" | "blocked" | "start" | "step" | "arrive" | "rest";
export interface Move {
  id: string; kind: MoveKind;
  /** Said by the figure; null when it only walks. */
  text: string | null;
  /** The same, told by somebody else. */
  news: string;
  /** Who it walks to: a colleague, or the owner. */
  to: string | null;
}
export const OWNER = "owner";

export function moves(before: { people: Actor[]; handoffs: Handoff[] }, now: { people: Actor[]; handoffs: Handoff[] }): Move[] {
  const out: Move[] = [];
  const given = (h: Handoff): boolean => h.n > (before.handoffs.find((x) => x.from === h.from && x.to === h.to)?.n ?? 0);
  for (const p of now.people) {
    const old = before.people.find((x) => x.id === p.id);
    const gone = !old || old.state === "away";
    if (p.state === "away") continue;
    const to = now.handoffs.filter(given).find((h) => h.from === p.id && now.people.some((x) => x.id === h.to && x.state !== "away"));
    const add = (kind: MoveKind, text: string | null, news: string, target: string | null = null): void => { out.push({ id: p.id, kind, text, news: `${p.name} ${news}`, to: target }); };
    const about = p.about ? "：" + p.about : "";
    if (to) add("handoff", "这件事交给你了", `把一件事交给了 ${now.people.find((x) => x.id === to.to)!.name}`, to.to);
    else if (!gone && p.delivered > old.delivered) add("deliver", "成果做好了，请您过目", "把成果交给董事长", OWNER);
    else if (!gone && p.done > old.done) add("done", "完成一件！", "完成了一项工作");
    else if (p.state === "waiting" && (gone || old.state !== "waiting")) add("ask", null, "去找董事长请示");
    else if (!gone && old.state === "waiting" && p.asks < old.asks) add("answered", p.state === "working" ? "收到，接着干" : "收到答复", "得到了董事长的答复");
    else if (p.state === "blocked" && (gone || old.state !== "blocked")) add("blocked", null, "遇到了问题");
    else if (p.state === "working" && (gone || old.state !== "working")) add("start", "开工" + about, "开始工作" + (p.about ? " · " + p.about : ""));
    else if (!gone && p.state === "working" && p.about && old.about && old.about !== p.about) add("step", p.about, "有了新进展");
    else if (gone) add("arrive", "我上线了", "上线了");
    else if (p.state === "idle" && old.state === "working") add("rest", null, "忙完一段，回到休息区");
  }
  return out;
}

// ---------------------------------------------------------------- places and ways

/** Feet position in percent; `lift` raises the name tag so that neighbours' tags do not cover each other. */
export type Spot = [x: number, y: number, lift?: boolean];
/** Everybody keeps one desk, so a glance at a place always means the same person. */
export const DESKS: Record<string, Spot> = {
  ceo: [41, 41], product: [59, 41], growth: [84, 37], sre: [24, 94],
  codex: [7.5, 94], "claude-code": [16, 94, true], workbuddy: [44, 95], xiaodou: [53, 95, true], dot: [61, 95], doubao: [93, 38],
};
const SPARE_DESKS: Spot[] = [[50, 42], [36, 96], [76, 40]];
/** In front of the owner's desk first, then a queue outside the door. */
const QUEUE: Spot[] = [[22, 37], [14.5, 37, true], [7, 37], [31, 51], [23, 51, true], [15, 51], [7, 51, true]];
const LOUNGE: Spot[] = [[80, 82], [93, 82], [72, 53], [81, 52, true], [90, 53], [63, 52, true], [54, 53], [45, 52, true], [36, 53]];
/** Beside the owner's desk, where results are put down. */
const TRAY: Spot = [18, 39];
const LOOKS = 12;

const deskKey = (p: Actor): string => p.group === "entry" ? (p.kind === "claude-mac" ? "claude-code" : /^(豆包|doubao)/i.test(p.name) ? "doubao" : p.kind) : p.id.slice(p.id.indexOf(":") + 1).replace(/^[a-z]+_ai_[a-z]+_/, "");

/** Where everybody was at the last look, so that nobody is pushed aside by a newcomer. */
export type Held = Map<string, { state: ActorState; spot: Spot | null }>;
/** One place each, decided by state; whoever finds no room stays in the list beside the scene. */
export function seat(people: Actor[], held: Held = new Map()): Map<string, { look: number; spot: Spot | null }> {
  const keys = Object.keys(DESKS), taken = new Set<string>(), spare = [...SPARE_DESKS];
  const out = new Map<string, { look: number; spot: Spot | null }>();
  const oldest = [...people].sort((a, b) => ((a.since ?? "9") < (b.since ?? "9") ? -1 : 1));
  const desks = new Map(people.map((p) => {
    const key = deskKey(p), own = DESKS[key] && !taken.has(key) ? DESKS[key] : null;
    if (own) taken.add(key);
    return [p.id, own ?? spare.shift() ?? null] as const;
  }));
  const share = (state: ActorState, all: Spot[], who: Actor[], inside: number): Map<string, Spot | null> => {
    const free = [...all], got = new Map<string, Spot | null>();
    const take = (p: Actor, i: number): void => { got.set(p.id, i >= 0 ? free.splice(i, 1)[0]! : null); };
    const was = (p: Actor): number => { const h = held.get(p.id); return h?.state === state && h.spot ? free.findIndex((s) => s.join() === h.spot!.join()) : -1; };
    // Those in the good places stay; those outside move up when one is free; newcomers come last.
    for (const p of who) if (was(p) >= 0 && all.indexOf(free[was(p)]!) < inside) take(p, was(p));
    for (const p of who) if (!got.has(p.id) && was(p) >= 0) take(p, all.indexOf(free[0]!) < inside ? 0 : was(p));
    for (const p of who) if (!got.has(p.id)) take(p, free.length ? 0 : -1);
    return got;
  };
  const queue = share("waiting", QUEUE, oldest.filter((p) => p.state === "waiting"), 3), lounge = share("idle", LOUNGE, people.filter((p) => p.state === "idle"), LOUNGE.length);
  people.forEach((p, i) => {
    const at = keys.indexOf(deskKey(p)), look = at >= 0 ? at : (keys.length + i) % LOOKS;
    const spot = p.state === "waiting" ? queue.get(p.id)! : p.state === "idle" ? lounge.get(p.id)! : desks.get(p.id) ?? null;
    out.set(p.id, { look, spot });
  });
  return out;
}

export interface Step { x: number; y: number; /** Stairs: gone here, back at the next step. */ hide?: boolean }
type Room = "owner" | "meeting" | "growth" | "hall" | "server" | "studio" | "lounge";
const roomOf = ([x, y]: Spot): Room => y < 46 ? (x < 28 ? "owner" : x < 72 ? "meeting" : "growth") : y < 62 ? "hall" : x < 32 ? "server" : x < 66 ? "studio" : "lounge";
/** From inside each room out to the hall. The lower floor has no door in the picture, so it is reached by stairs. */
const EXIT: Record<Room, Step[]> = {
  hall: [], owner: [{ x: 24, y: 42 }, { x: 25, y: 52 }], meeting: [{ x: 50, y: 45 }, { x: 50, y: 52 }], growth: [{ x: 80, y: 43 }, { x: 77, y: 52 }],
  server: [{ x: 28, y: 95, hide: true }, { x: 30, y: 57 }], studio: [{ x: 50, y: 98, hide: true }, { x: 48, y: 58 }], lounge: [{ x: 71, y: 84, hide: true }, { x: 63, y: 57 }],
};
/** The way back in: the same steps reversed, vanishing on the hall side instead. */
const enter = (room: Room): Step[] => {
  const way = [...EXIT[room]].reverse(), stairs = way.some((s) => s.hide);
  return way.map(({ x, y }, i) => (stairs && i === 0 ? { x, y, hide: true } : { x, y }));
};
/** Through the doors, never through a wall. */
export function route(from: Spot, to: Spot): Step[] {
  const a = roomOf(from), b = roomOf(to), ends = (s: Spot): Step => ({ x: s[0], y: s[1] });
  return a === b ? [ends(from), ends(to)] : [ends(from), ...EXIT[a], ...enter(b), ends(to)];
}
/** Where a visitor stops: at the owner's desk, or beside a colleague. */
export const visit = (to: string, places: Map<string, { spot: Spot | null }>): Spot | null => {
  if (to === OWNER) return TRAY;
  const s = places.get(to)?.spot;
  return s ? [s[0] + (s[0] > 50 ? -7 : 7), s[1] + 0.5] : null;
};
