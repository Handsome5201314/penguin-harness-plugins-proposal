import { useEffect, useMemo, useState } from "react";
import { apiGet } from "../api.js";
import { relTime } from "../format.js";
import type { Tone } from "../format.js";
import type { Actor, ActorState, Handoff } from "./moves.js";

export type OfficeState = ActorState;
/** Mirrors `office.ts` on the node side; a page may only import from ui/. */
export interface OfficePerson {
  id: string; group: "staff" | "entry" | "personal"; name: string; role: string; kind: string; state: OfficeState; line: string; since: string | null;
  category: string | null; projectName: string | null; asks: string[]; reviews: string[]; done: number; works: { id: string; line: string }[];
  tickets: { id: string; title: string; status: string; blocked: boolean }[]; openTickets: number; session: { id: string; live: boolean } | null;
  recent?: { at: string; text: string }[];
}
export interface OfficeView { at: string; stopped: boolean; problems: string[]; people: OfficePerson[]; handoffs: Handoff[] }

/** In the order the owner should read them. */
export const STATES: Record<OfficeState, { label: string; tone: Tone; tell: string }> = {
  waiting: { label: "等你", tone: "attention", tell: "在等你" },
  blocked: { label: "卡住", tone: "danger", tell: "卡住了" },
  silent: { label: "无信号", tone: "neutral", tell: "失去信号" },
  working: { label: "进行中", tone: "success", tell: "在干活" },
  idle: { label: "空闲", tone: "neutral", tell: "空闲" },
  away: { label: "离线", tone: "neutral", tell: "离线" },
};
export const ORDER = Object.keys(STATES) as OfficeState[];

/** The scene has room for a few letters: the company's own name says nothing there. */
export const shortName = (p: OfficePerson): string => {
  const own = p.name.replace(/^AI\s*新青年\s*(OPC)?\s*/i, "") || p.name;
  return (own.replace(/(工程师|经理|专员|负责人)$/, "") || own).slice(0, 10);
};
export const since = (p: OfficePerson): string => (p.since ? relTime(p.since) : "");

/** A turn is running but nobody said what it is about: the figure types and keeps quiet. */
const unsaid = (line: string): boolean => /^正在处理一(轮对话|次会话)/.test(line);
const actor = (p: OfficePerson): Actor => ({
  id: p.id, group: p.group, kind: p.kind, name: shortName(p), state: p.state, since: p.since,
  about: ["working", "waiting", "blocked"].includes(p.state) && p.line && !unsaid(p.line) ? p.line : null,
  asks: p.asks.length, delivered: p.reviews.length, done: p.done,
});

/** `stamp` changes whenever the inbox was read again, so an answer moves the person at once. */
export function useOffice(stamp: string | undefined) {
  const [view, setView] = useState<OfficeView | null>(null), [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    const load = (): void => {
      if (document.hidden) return;
      apiGet<OfficeView>("/office").then((v) => { if (live) { setView(v); setFailed(false); } }, () => { if (live) setFailed(true); });
    };
    load();
    // The inbox already ticks every four seconds; this only covers the time it cannot be read.
    const timer = setInterval(load, 8000);
    document.addEventListener("visibilitychange", load);
    return () => { live = false; clearInterval(timer); document.removeEventListener("visibilitychange", load); };
  }, [stamp]);
  const look = useMemo(() => view && { people: view.people.map(actor), handoffs: view.handoffs, complete: view.problems.length === 0 }, [view]);
  return { view, failed, look };
}
