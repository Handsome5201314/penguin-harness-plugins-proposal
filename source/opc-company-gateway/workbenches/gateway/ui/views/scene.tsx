import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { moves, route, seat, visit } from "./moves.js";
import type { Actor, ActorState, Handoff, Held, Move, Spot, Step } from "./moves.js";

type View = "front" | "back" | "side";
/** What the figure does with its hands. */
type Pose = "stand" | "type" | "raise" | "stuck" | "cup" | "carry" | "cheer";

const colors=["#057c68","#c36326","#c74a6f","#435883","#3867b7","#167594","#347b51","#b14e3c","#7159b1","#ae456c","#28758a","#786237"];
const hair=["#392d37","#5c3422","#873842","#343844","#292643","#282039","#4a322a","#523127","#292b38","#703342","#433534","#624533"];
const ink="#251e2a",skin="#ffd1a0",paper="#fff9de";
const ROWS:Record<View,string[]>={
 front:[".....xxxxxx.....","...xxhhhhhhxx...","..xhhhlhhhhhhx..",".xhhlhhhhhhhhhx.",".xhhhhhhhhhhhhx.",".xhhhshhhshhshx.",".xhhssshssssshx.",".xhsssssssssssx.",".xsssxssssxsssx.",".xpssxssssxsspx.","..xssssssssssx..","...xxssxxssxx...",".....xxxxxx.....","...xxcwwwwcxx...","..xcccxwwxcccx..","..xcccxccxcccx..","..xssxcwwcxssx..","..xssxccccxssx..","...xxbbbbbbxx..."],
 back:[".....xxxxxx.....","...xxhhhhhhxx...","..xhhhlhhhhhhx..",".xhhlhhhhhhhhhx.",".xhhhhhhhhhhhhx.",".xhhhhhhhhhhhhx.",".xhhhhhhhhhhhhx.",".xhhhhhhhhhhhhx.",".xshhhhhhhhhhsx.",".xshhhhhhhhhhsx.","..xhhhhhhhhhhx..","...xxhhhhhhxx...",".....xxxxxx.....","...xxccccccxx...","..xccccccccccx..","..xccccccccccx..","..xssccccccssx..","..xssccccccssx..","...xxbbbbbbxx..."],
 side:[".....xxxxxx.....","...xxhhhhhhxx...","..xhhhlhhhhhhx..",".xhhlhhhhhhhhhx.",".xhhhhhhhhhhhhx.",".xhhhhhhhhshhsx.",".xhhhhhhsssssx..",".xhhhhhssssssx..",".xhhhhsssssxsx..",".xhhhhpssssxsx..","..xhhssssssssx..","...xxhsssssxx...",".....xxxxxx.....",".....xccccwx....","....xcccccccx...","....xccsscccx...","....xccsscccx...","....xcccccccx...",".....xbbbbbx...."],
};
export const Sprite=memo(function Sprite({i,view="front",pose="stand"}:{i:number;view?:View;pose?:Pose}){
 const shirt=colors[i],h=hair[i],feet=view==="side"?[5,8]:[4,9];
 const map:Record<string,string>={x:ink,h,l:"#926555",s:skin,p:"#ee927a",w:paper,c:shirt,b:"#42435a"};
 return <svg viewBox="0 0 16 24" shapeRendering="crispEdges" aria-hidden="true">
 {i%5===2&&<path fill={h} stroke={ink} d="M2 4H14V14H2Z"/>}
 {ROWS[view].map((row,y)=>[...row].map((v,x)=>v==="."?null:<rect key={y*20+x} x={x} y={y} width="1" height="1" fill={map[v]}/>))}
 {view==="front"&&<path className="lid" fill={skin} d="M5 8H6V10H5ZM10 8H11V10H10Z"/>}
 {i%3===0&&view!=="back"&&<path fill="none" stroke={ink} strokeWidth=".65" d={view==="side"?"M9 8H13V11H9ZM6 9H9":"M3 8H7V11H3ZM9 8H13V11H9ZM7 9H9"}/>}
 {i%3===1&&<path fill={shirt} stroke={ink} strokeWidth=".6" d="M1 5V3L5 1H11L14 4H16V5Z"/>}
 {i%4===1&&<path fill={shirt} stroke={ink} d={view==="side"?"M5 7H8V11H5Z":"M1 7H3V11H1ZM13 7H15V11H13Z"}/>}
 {feet.map(x=><g className="foot" key={x}><rect x={x} y="19" width="3" height="4" fill="#35374d"/><rect x={x-(view==="side"?0:1)} y="22" width="4" height="1.5" fill={ink}/></g>)}
 {pose==="type"&&view==="back"&&<><g className="hand"><rect x="0" y="13" width="3" height="3" fill={ink}/><rect x="1" y="13" width="2" height="2" fill={skin}/></g><g className="hand"><rect x="13" y="13" width="3" height="3" fill={ink}/><rect x="13" y="13" width="2" height="2" fill={skin}/></g>
   <path fill={ink} d="M3 14H13V21H9V23H11V24H5V23H7V21H3Z"/><path fill="#7ea47f" d="M4 15H12V20H4Z"/><path fill="#a4c49f" d="M4 15H12V16H4Z"/></>}
 {pose==="raise"&&<><g className="wave"><path fill={ink} d="M12 7H16V16H12Z"/><path fill={shirt} d="M13 10H15V15H13Z"/><path fill={skin} d="M13 8H15V10H13Z"/></g><path fill={ink} d="M0 13H5V19H0Z"/><path fill={paper} d="M1 14H4V18H1Z"/><path fill="#9aa3b5" d="M1.5 15H3.5V15.5H1.5ZM1.5 16.3H3.5V16.8H1.5Z"/></>}
 {pose==="stuck"&&<path className="sweat" fill="#66c5ee" stroke={ink} strokeWidth=".4" d="M15 2L16 4V5H14V4Z"/>}
 {pose==="cup"&&<g className="cup"><path fill={ink} d="M10 13H16V18H10Z"/><path fill="#fff" d="M11 14H14V17H11Z"/><path fill="#8a5a34" d="M11 14H14V15H11Z"/><path className="steam" fill="#fff" d="M12 11H13V12.4H12Z"/></g>}
 {pose==="carry"&&<><path fill={ink} d="M8 12H15V18H8Z"/><path fill={paper} d="M9 13H14V17H9Z"/><path fill="#e0a33a" d="M9 13H14V14H9Z"/></>}
 {pose==="cheer"&&[0,13].map(x=><g key={x}><path fill={ink} d={`M${x} 7H${x+3}V16H${x}Z`}/><path fill={shirt} d={`M${x+.5} 10H${x+2.5}V15H${x+.5}Z`}/><path fill={skin} d={`M${x+.5} 8H${x+2.5}V10H${x+.5}Z`}/></g>)}
 </svg>
});

const calm = (): boolean => window.matchMedia("(prefers-reduced-motion: reduce)").matches || document.hidden;
/** The scene is half again as wide as it is high. */
const far = (a: Step, b: Step): number => Math.hypot((b.x - a.x) * 1.5, b.y - a.y);
const SPEED = 27, PAUSE = 1500;

interface Trip { key: number; spot: Spot }
interface Bubble { kind: "ask" | "stuck" | "work" | "good" | "plain"; text: string; rank: number }

/** Without `onPick` it is a picture only: no button, no tooltip. */
function Figure({ p, spot, look, picked, trip, cheer, bubble, badge, tip, onPick }: {
  p: Actor; spot: Spot; look: number; picked: boolean; trip: Trip | null; cheer: boolean; bubble: Bubble | null; badge: string | null; tip?: string; onPick?: () => void;
}) {
  const box = useRef<HTMLElement | null>(null), last = useRef(spot), went = useRef(0), stop = useRef<() => void>(() => {});
  const [walk, setWalk] = useState<{ view: View; left: boolean; carry: boolean; still: boolean } | null>(null);
  const place = spot.join();
  useLayoutEffect(() => {
    const from = last.current, errand = trip && trip.key !== went.current ? trip : null;
    if (from.join() === place && !errand) return;
    last.current = spot;
    if (errand) went.current = errand.key;
    stop.current();
    if (!box.current || calm()) return;
    const parts: { way: Step[]; carry: boolean }[] = errand
      ? [{ way: route(from, errand.spot), carry: true }, { way: route(errand.spot, spot), carry: false }] : [{ way: route(from, spot), carry: false }];
    const frames: { ms: number; at: Step; show: boolean }[] = [], turns: { ms: number; set: typeof walk }[] = [];
    let ms = 0;
    parts.forEach(({ way, carry }, n) => {
      frames.push({ ms, at: way[0]!, show: true });
      for (let i = 1; i < way.length; i++) {
        const a = way[i - 1]!, b = way[i]!, dx = (b.x - a.x) * 1.5, dy = b.y - a.y;
        turns.push({ ms, set: { view: Math.abs(dx) >= Math.abs(dy) ? "side" : dy < 0 ? "back" : "front", left: dx < 0, carry, still: false } });
        if (a.hide) {
          frames.push({ ms: ms + 220, at: a, show: false }, { ms: ms + 420, at: b, show: false });
          ms += 640;
        } else ms += (far(a, b) / SPEED) * 1000;
        frames.push({ ms, at: b, show: true });
      }
      if (n === 0 && errand) { turns.push({ ms, set: { view: "front", left: false, carry: true, still: true } }); ms += PAUSE; }
    });
    const total = Math.max(ms, 1), pace = Math.min(1, 11000 / total);
    const run = box.current.animate(frames.map((f) => ({ offset: Math.min(1, f.ms / total), left: f.at.x + "%", top: f.at.y + "%", zIndex: Math.round(f.at.y), opacity: f.show ? 1 : 0 })), { duration: total * pace });
    const timers = turns.map((t) => setTimeout(() => setWalk(t.set), t.ms * pace));
    timers.push(setTimeout(() => setWalk(null), total * pace));
    stop.current = () => { run.cancel(); timers.forEach(clearTimeout); setWalk(null); };
  }, [place, trip?.key]);
  useEffect(() => () => stop.current(), []);

  const pose: Pose = walk ? (walk.carry ? "carry" : "stand") : cheer ? "cheer" : p.state === "working" ? "type" : p.state === "waiting" ? "raise" : p.state === "blocked" ? "stuck" : p.state === "idle" && look % 2 === 0 ? "cup" : "stand";
  const view: View = walk ? walk.view : pose === "type" ? "back" : "front";
  const frame = {
    ref: (e: HTMLElement | null) => { box.current = e; }, className: "of-person" + ((walk ? walk.still : spot[2]) ? " is-lifted" : "") + (walk && !walk.still ? " is-moving" : ""),
    "data-state": p.state, "data-pose": pose, style: { left: spot[0] + "%", top: spot[1] + "%", zIndex: Math.round(spot[1]), "--late": -(look * 1.7) + "s" } as React.CSSProperties,
  };
  const body = (
    <>
      {bubble && <span className="of-say" data-kind={bubble.kind} data-rank={bubble.rank}><span>{bubble.text}</span><i aria-hidden="true" /></span>}
      {p.state === "blocked" && <span className="of-lamp" aria-hidden="true" />}
      <span className="of-tag"><i aria-hidden="true" />{p.name}{p.state === "silent" && " 无信号"}{p.state === "working" && <u aria-hidden="true"><s /><s /><s /></u>}{badge && <em>{badge}</em>}</span>
      <span className="of-body" data-left={!!walk?.left}><Sprite i={look} view={view} pose={pose} />{pose === "type" && <span className="of-glance"><Sprite i={look} /></span>}</span>
    </>
  );
  return onPick
    ? <button type="button" {...frame} aria-pressed={picked} onClick={onPick} title={tip}>{body}</button>
    : <div {...frame}>{body}</div>;
}

/** Puts each bubble where it covers no name and no other bubble, the most urgent first; the rest wait their turn. */
const labelled = new WeakMap<HTMLElement, string>();
/** On a phone not every name has room: names move in from the edge, and those that still collide shrink to their dot. */
function label(scene: HTMLElement): void {
  const area = scene.getBoundingClientRect(), tags = [...scene.querySelectorAll<HTMLElement>(".of-tag")];
  const narrow = area.width < 620;
  const sign = narrow ? area.width + "|" + tags.map((t) => { const r = t.parentElement!.getBoundingClientRect(); return `${t.textContent}${Math.round(r.left - area.left)},${Math.round(r.top - area.top)}`; }).join() : "";
  if ((labelled.get(scene) ?? "") === sign) return;
  labelled.set(scene, sign);
  for (const t of tags) { t.style.removeProperty("--shift"); if (narrow) t.dataset.short = "true"; else delete t.dataset.short; }
  if (!narrow) return;
  const taken = new Map(tags.map((t) => [t, t.getBoundingClientRect()]));
  for (const t of tags) {
    delete t.dataset.short;
    const b = t.getBoundingClientRect(), shift = Math.max(area.left + 3 - b.left, 0) + Math.min(area.right - 3 - b.right, 0);
    const box = new DOMRect(b.left + shift, b.top, b.width, b.height);
    if ([...taken].some(([o, r]) => o !== t && box.left < r.right + 1 && r.left < box.right + 1 && box.top < r.bottom && r.top < box.bottom)) t.dataset.short = "true";
    else { t.style.setProperty("--shift", shift + "px"); taken.set(t, box); }
  }
}
function arrange(scene: HTMLElement): void {
  label(scene);
  const area = scene.getBoundingClientRect(), hit = (a: DOMRect, b: DOMRect): boolean => a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1;
  const names = [...scene.querySelectorAll<HTMLElement>(".of-tag,.of-plate,.of-body")].map((e) => ({ of: e.parentElement, box: e.getBoundingClientRect() }));
  const taken: DOMRect[] = [];
  const all = [...scene.querySelectorAll<HTMLElement>(".of-say")].sort((a, b) => Number(a.dataset.rank) - Number(b.dataset.rank));
  for (const e of all) {
    const owner = e.parentElement!, tag = names.find((n) => n.of === owner)?.box;
    if (!tag) continue;
    const w = e.offsetWidth, h = e.offsetHeight, mid = tag.left + tag.width / 2;
    let done = false;
    const before = (e.dataset.at ?? "0,0").split(",").map(Number) as [number, number];
    const spots: [number, number][] = [before];
    for (const up of [0, 1, 2]) for (const side of [0, -0.36, 0.36]) spots.push([side, up]);
    for (const [side, up] of spots) {
      const left = Math.min(Math.max(mid - w / 2 + side * w, area.left + 4), area.right - w - 4), top = tag.top - h - 7 - up * tag.height;
      const box = new DOMRect(left, top, w, h);
      if (top < area.top + 2 || mid < left + 8 || mid > left + w - 8 || taken.some((t) => hit(t, box)) || names.some((n) => n.of !== owner && hit(n.box, box))) continue;
      const home = owner.getBoundingClientRect();
      e.style.left = left - home.left + "px";
      e.style.top = top - home.top + "px";
      e.style.setProperty("--tip", mid - left + "px");
      e.style.setProperty("--stem", up * tag.height + "px");
      e.dataset.at = side + "," + up;
      taken.push(box);
      done = true;
      break;
    }
    e.dataset.shown = String(done);
  }
}

export interface Look { people: Actor[]; handoffs: Handoff[]; /** False while a source is missing: nobody "did" anything then. */ complete: boolean }
export interface News { key: number; at: string; text: string }
type Told = Move & { key: number };

/** Compares each look with the one before. What happened is said for a few seconds and then forgotten. */
export function useMoves(look: Look | null): { told: Told[]; news: News[] } {
  const last = useRef<Look | null>(null), count = useRef(0), [told, setTold] = useState<Told[]>([]), [news, setNews] = useState<News[]>([]);
  useEffect(() => {
    if (!look?.complete) return;
    const seen = last.current ? moves(last.current, look).map((m) => ({ ...m, key: ++count.current })) : [];
    last.current = look;
    if (!seen.length) return;
    const at = new Date().toLocaleTimeString("zh-CN", { hour12: false, hour: "2-digit", minute: "2-digit" });
    setTold((t) => [...t.filter((x) => !seen.some((s) => s.id === x.id)), ...seen]);
    setNews((n) => [...seen.map((s) => ({ key: s.key, at, text: s.news })), ...n].slice(0, 3));
    setTimeout(() => setTold((t) => t.filter((x) => !seen.some((s) => s.key === x.key))), 9000);
  }, [look]);
  return { told, news };
}

const EVENT: Partial<Record<Move["kind"], Bubble["kind"]>> = { answered: "good", done: "good", deliver: "good", handoff: "good" };

export function Scene({ look, told, say, tip, stale = false, picked = "", onPick, badge }: {
  look: Look; told: Told[]; stale?: boolean; picked?: string; onPick?: (id: string) => void;
  /** What a state sounds like to this audience; null keeps the figure quiet. */
  say: (p: Actor) => string | null; tip?: (p: Actor) => string; badge?: (p: Actor) => string | null;
}) {
  const scene = useRef<HTMLDivElement | null>(null), [turn, setTurn] = useState(0);
  const held = useRef<Held>(new Map());
  const places = useMemo(() => {
    const now = seat(look.people, held.current);
    held.current = new Map(look.people.map((p) => [p.id, { state: p.state, spot: now.get(p.id)!.spot }]));
    return now;
  }, [look]);
  useEffect(() => { const t = setInterval(() => { if (!document.hidden) setTurn((n) => n + 1); }, 6000); return () => clearInterval(t); }, []);
  useLayoutEffect(() => { if (scene.current) arrange(scene.current); });
  // Figures walk and windows change size between renders.
  useEffect(() => { const t = setInterval(() => { if (scene.current && !document.hidden) arrange(scene.current); }, 300); return () => clearInterval(t); }, []);
  const talkers: Record<string, Actor[]> = {};
  for (const p of look.people) (talkers[p.state] ??= []).push(p);
  const bubble = (p: Actor): Bubble | null => {
    const event = told.find((t) => t.id === p.id);
    if (event?.text) return { kind: EVENT[event.kind] ?? "plain", text: event.text, rank: 0 };
    const text = say(p), same = talkers[p.state]!, n = (same.indexOf(p) + turn) % same.length;
    if (!text) return null;
    // One voice per matter at a time, in turn: a room where everybody talks says nothing.
    if (n > (p.state === "working" ? 1 : 0)) return null;
    return p.state === "waiting" ? { kind: "ask", text, rank: 10 } : p.state === "blocked" ? { kind: "stuck", text, rank: 30 } : p.state === "working" ? { kind: "work", text, rank: 50 + n } : null;
  };
  return (
    <div className="of-scene" data-stale={stale} ref={scene}>
      {look.people.map((p) => {
        const { look: i, spot } = places.get(p.id)!, event = told.find((t) => t.id === p.id);
        if (!spot) return null;
        if (p.state === "away") return onPick && <button key={p.id} type="button" className="of-plate" aria-pressed={picked === p.id} title={tip?.(p)} onClick={() => onPick(p.id)} style={{ left: spot[0] + "%", top: spot[1] + "%", zIndex: 1 }}>{p.name} 离线</button>;
        const goal = event?.to ? visit(event.to, places) : null;
        return <Figure key={p.id} p={p} look={i} spot={spot} picked={picked === p.id} trip={goal && event ? { key: event.key, spot: goal } : null} cheer={event?.kind === "done"}
          bubble={bubble(p)} badge={badge?.(p) ?? null} tip={tip?.(p)} onPick={onPick && (() => onPick(p.id))} />;
      })}
    </div>
  );
}
export type { ActorState };
