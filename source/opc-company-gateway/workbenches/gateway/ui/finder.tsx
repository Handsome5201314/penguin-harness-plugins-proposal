import { useEffect, useMemo, useRef, useState } from "react";
import { apiGet } from "./api.js";
import { useModal } from "./components.js";
import { TICKET_STATUS, statusOf } from "./format.js";
import { STATES } from "./views/office-look.js";
import type { OfficeView } from "./views/office-look.js";
import type { NativeTicket } from "./types.js";

export interface Hit { key: string; group: string; title: string; note: string; run: () => void }

/** One field that reaches everything: pages, people, tickets. */
export function Finder({ pages, tickets, onPerson, onTicket, onClose }: {
  pages: Hit[]; tickets: NativeTicket[]; onPerson: (id: string) => void; onTicket: (id: string) => void; onClose: () => void;
}) {
  const [text, setText] = useState(""), [at, setAt] = useState(0), [office, setOffice] = useState<OfficeView | null>(null);
  const panel = useModal(onClose), list = useRef<HTMLDivElement | null>(null);
  useEffect(() => { apiGet<OfficeView>("/office").then(setOffice, () => {}); }, []);
  const hits = useMemo(() => {
    const words = text.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const match = (h: Hit): boolean => words.every((w) => (h.title + " " + h.note).toLowerCase().includes(w));
    const people = (office?.people ?? []).map((p): Hit => ({ key: "p" + p.id, group: "成员", title: p.name, note: STATES[p.state].label + (p.line && p.line !== STATES[p.state].label ? " · " + p.line : ""), run: () => onPerson(p.id) }));
    const jobs = tickets.map((t): Hit => ({ key: "t" + t.ticketId, group: "工单", title: t.title, note: statusOf(TICKET_STATUS, t.status).label, run: () => onTicket(t.ticketId) }));
    return words.length ? [...pages.filter(match), ...people.filter(match).slice(0, 6), ...jobs.filter(match).slice(0, 8)] : [...pages, ...people];
  }, [text, office, pages, tickets]);
  const now = Math.min(at, hits.length - 1);
  useEffect(() => { list.current?.querySelector("[aria-selected=true]")?.scrollIntoView({ block: "nearest" }); }, [now]);
  const go = (hit: Hit | undefined): void => { if (hit) { onClose(); hit.run(); } };
  return (
    <div className="sheet-back is-high" onPointerDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="finder" role="dialog" aria-modal="true" aria-label="搜索" ref={panel}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); setAt((hits.length + now + (e.key === "ArrowDown" ? 1 : -1)) % Math.max(hits.length, 1)); }
          else if (e.key === "Enter" && !e.nativeEvent.isComposing) { e.preventDefault(); go(hits[now]); }
        }}>
        <label className="finder-field"><Lens /><input value={text} onChange={(e) => { setText(e.target.value); setAt(0); }} placeholder="搜索页面、成员、工单" aria-label="搜索页面、成员、工单" role="combobox" aria-expanded="true" aria-controls="finder-list" autoComplete="off" spellCheck={false} /><kbd>Esc</kbd></label>
        <div className="finder-list" id="finder-list" role="listbox" ref={list}>
          {hits.map((h, i) => (
            <div key={h.key}>
              {h.group !== hits[i - 1]?.group && <h3>{h.group}</h3>}
              <button type="button" role="option" tabIndex={-1} aria-selected={i === now} onPointerMove={() => { if (i !== now) setAt(i); }} onClick={() => go(h)}><b>{h.title}</b><span>{h.note}</span></button>
            </div>
          ))}
          {hits.length === 0 && <p className="quiet">没有找到“{text.trim()}”</p>}
        </div>
      </div>
    </div>
  );
}

export const Lens = () => <svg className="lens" viewBox="0 0 16 16" aria-hidden="true"><circle cx="7" cy="7" r="4.6" /><path d="m10.5 10.5 3.4 3.4" /></svg>;
