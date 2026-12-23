import { useEffect, useMemo, useState } from "react";
import { Scene, Sprite, useMoves } from "./scene.js";
import { seat } from "./moves.js";
import type { Actor, Handoff } from "./moves.js";

/** Mirrors `showcase.ts` on the node side; a page may only import from ui/. */
interface ShowPerson { id: string; group: Actor["group"]; kind: string; name: string; state: "working" | "waiting" | "idle"; field: string | null; delivered: number; done: number }
export interface ShowView { at: string; complete: boolean; doneToday: number; people: ShowPerson[]; handoffs: Handoff[] }

const STATE: Record<ShowPerson["state"], string> = { working: "工作中", waiting: "请示中", idle: "待命" };
const ORDER: ShowPerson["state"][] = ["working", "waiting", "idle"];
const clock = (d: Date): string => d.toLocaleTimeString("zh-CN", { hour12: false, hour: "2-digit", minute: "2-digit" });

const actor = (p: ShowPerson): Actor => ({ id: p.id, group: p.group, kind: p.kind, name: p.name.replace(/(工程师|经理|专员|负责人)$/, "") || p.name, state: p.state, since: null,
  about: p.field, asks: p.state === "waiting" ? 1 : 0, delivered: p.delivered, done: p.done });
const say = (p: Actor): string | null => (p.state === "waiting" ? "请示中…" : p.state === "working" ? p.about : null);

/** A window of its own for a projector or a recording: nothing to click but full screen, nothing private to read. */
export function Showcase({ load: read }: { load: () => Promise<ShowView> }) {
  const [view, setView] = useState<ShowView | null>(null), [failed, setFailed] = useState(false), [now, setNow] = useState(() => new Date());
  const [still, setStill] = useState(false), [full, setFull] = useState(false), [hint, setHint] = useState("");
  useEffect(() => {
    document.title = "AI 新青年 OPC · 数字办公室";
    let live = true;
    const load = (): void => {
      setNow(new Date());
      read().then((v) => {
        if (!live) return;
        // A source that was missing for a moment is no news about anybody: the last whole picture stays.
        setView((old) => (v.complete || !old ? v : old));
        setFailed(!v.complete);
      }, () => { if (live) setFailed(true); });
    };
    load();
    const timer = setInterval(load, 4000);
    return () => { live = false; clearInterval(timer); };
  }, []);
  useEffect(() => {
    let timer = setTimeout(() => setStill(true), 3000);
    const wake = (): void => { setStill(false); clearTimeout(timer); timer = setTimeout(() => setStill(true), 3000); };
    const change = (): void => setFull(!!document.fullscreenElement);
    window.addEventListener("pointermove", wake);
    window.addEventListener("keydown", wake);
    document.addEventListener("fullscreenchange", change);
    return () => { clearTimeout(timer); window.removeEventListener("pointermove", wake); window.removeEventListener("keydown", wake); document.removeEventListener("fullscreenchange", change); };
  }, []);
  const people = view?.people ?? [];
  const look = useMemo(() => view && { people: view.people.map(actor), handoffs: view.handoffs, complete: view.complete }, [view]);
  const places = useMemo(() => seat(look?.people ?? []), [look]), { told, news } = useMoves(look);
  const tally: [string, number][] = [["在岗", people.length], ["工作中", people.filter((p) => p.state === "working").length], ["今日完成", view?.doneToday ?? 0]];
  const rows = [...people].sort((a, b) => ORDER.indexOf(a.state) - ORDER.indexOf(b.state));
  return (
    <main className="show" data-still={still}>
      <header>
        <h1>AI 新青年 OPC</h1><p>数字办公室</p>
        <span className="show-live" data-off={failed}>{failed ? "画面暂停更新" : view ? "实时" : "正在连接"}</span>
        {!full && <button type="button" onClick={() => { document.documentElement.requestFullscreen().catch(() => setHint("请按 F11 全屏")); }}>{hint || "全屏"}</button>}
        <time>{clock(now)}</time>
      </header>
      <div className="show-stage">{look && <Scene look={look} told={told} say={say} />}</div>
      <aside>
        <dl>{tally.map(([label, n]) => <div key={label}><dt>{label}</dt><dd>{view ? n : "–"}</dd></div>)}</dl>
        <ul className="show-team">{rows.map((p) => (
          <li key={p.id} data-state={p.state}><i><Sprite i={places.get(p.id)!.look} /></i><b>{p.name}</b><span>{p.field ?? STATE[p.state]}</span></li>
        ))}</ul>
        {news.length > 0 && <section><h2>刚刚</h2><ol>{news.map((n) => <li key={n.key}><time>{n.at}</time>{n.text}</li>)}</ol></section>}
      </aside>
    </main>
  );
}
