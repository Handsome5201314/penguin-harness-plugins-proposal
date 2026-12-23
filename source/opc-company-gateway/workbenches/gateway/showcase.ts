/**
 * The office as strangers may see it. This is a list of what goes out, not a list of what is taken
 * away: names come from fixed product names and job titles, the kind of work from the fixed categories.
 * No ticket, question, amount, progress line, project, time or error text can pass, because none of
 * them is copied.
 */
import { CATEGORIES } from "./work.js";
import type { OfficePerson, OfficeView } from "./office.js";
import type { NativeTicket } from "./types.js";

export interface ShowPerson {
  /** Only picks the desk and the figure. */
  id: string;
  group: OfficePerson["group"];
  kind: string;
  name: string;
  /** `waiting` is somebody with the chairman; stuck and silent people are simply not at work. */
  state: "working" | "waiting" | "idle";
  field: string | null;
  /** Counts only: results handed in, pieces finished today. */
  delivered: number;
  done: number;
}
export interface ShowView {
  at: string;
  /** False when a source could not be read, so that the page can say it is not up to date. */
  complete: boolean;
  doneToday: number;
  people: ShowPerson[];
  /** Which figure walks to which; the ids are the ones above. */
  handoffs: { from: string; to: string; n: number }[];
}

const PRODUCTS: Record<string, string> = { workbuddy: "WorkBuddy", codex: "Codex", "claude-code": "Claude", "claude-mac": "Claude", dot: "Dot", xiaodou: "小豆" };
const plain = (role: string): string => role.replace(/[（(].*$/, "").trim();
/** A job title is a few letters; anything longer or with digits in it is something else. */
const title = (role: string): string => (/^[\p{L} ·/&-]{1,12}$/u.test(plain(role)) ? plain(role) : "员工");

export function showcase(view: OfficeView, tickets: NativeTicket[], now = new Date()): ShowView {
  const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  let other = 0;
  const ids = new Map<string, string>();
  const people = view.people.filter((p) => p.state !== "away").map((p): ShowPerson => {
    const doubao = p.group === "entry" && /^(豆包|doubao)/i.test(p.name), known = PRODUCTS[p.kind];
    const kind = p.group === "staff" ? "staff" : doubao ? "doubao" : known ? p.kind : "other";
    const name = p.group === "staff" ? title(p.role) : doubao ? "豆包" : known ?? (p.group === "personal" ? "协作助手" : "外聘专家");
    // Internal ids stay inside; only the few that have a desk of their own go out, by its short name.
    const desk = /^staff:co_ai_opc_(ceo|product|growth|sre)$/.exec(p.id)?.[1];
    const id = p.group === "staff" && desk ? "staff:" + desk : kind === "other" || p.group === "staff" ? `other:${++other}` : `${p.group}:${kind}`;
    ids.set(p.id, id);
    return {
      id, group: p.group, kind, name,
      state: p.state === "working" || p.state === "waiting" ? p.state : "idle",
      field: p.state === "working" ? CATEGORIES.find((c) => c === p.category && c !== "其他公司业务") ?? null : null,
      delivered: p.reviews.length, done: p.done,
    };
  });
  const doneToday = tickets.filter((t) => t.status === "done" && t.movedAt && Date.parse(t.movedAt) >= midnight).length;
  return { at: view.at, complete: view.problems.length === 0 && !view.stopped, doneToday, people,
    handoffs: view.handoffs.flatMap((h) => { const from = ids.get(h.from), to = ids.get(h.to); return from && to ? [{ from, to, n: h.n }] : []; }) };
}
