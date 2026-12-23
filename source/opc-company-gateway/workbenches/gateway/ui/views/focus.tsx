import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { Button, Textarea } from "@prismshadow/penguin-ui";
import { CloseGlyph, Layer, useModal } from "../components.js";
import { apiSend, decideMac } from "../api.js";
import { relTime } from "../format.js";
import { CompanyLink } from "./organization.js";

export type Kind = "decision" | "need" | "approve" | "accept" | "confirm" | "plan" | "review" | "recheck" | "trouble" | "operation" | "collab";
export interface InboxItem { key: string; kind: Kind; title: string; ask: string; from: string; at: string; tickets: { id: string; title: string }[]; ref: string | null }

const KIND: Record<Kind, { label: string; hue: string; verb: string; glyph: string }> = {
  operation: { label: "操作待批准", hue: "red", verb: "查看并批准", glyph: "M8 1.8 13 3.6v3.9c0 3.2-2.1 5.6-5 6.7-2.9-1.1-5-3.5-5-6.7V3.6ZM5.8 7.9l1.6 1.6 2.9-3" },
  trouble: { label: "执行异常", hue: "red", verb: "去处理", glyph: "M8 2 14.4 13H1.6ZM8 6.4v3M8 11.2v.1" },
  need: { label: "入口在等你", hue: "orange", verb: "答复", glyph: "M2.5 3h11v7.6H8.2L5 13.2v-2.6H2.5ZM5.4 6.8h.1M8 6.8h.1M10.6 6.8h.1" },
  decision: { label: "等你决定", hue: "orange", verb: "答复", glyph: "M8 14V8M8 8 3.4 3.4M8 8l4.6-4.6M3.4 6.4v-3h3M9.6 3.4h3v3" },
  approve: { label: "待审批", hue: "indigo", verb: "去处理", glyph: "M3.6 1.8h6l2.8 2.8v9.6H3.6ZM5.9 8.9l1.5 1.5 2.8-3" },
  plan: { label: "项目审批", hue: "indigo", verb: "去审批", glyph: "M2.4 4.2h7M5 8h7M8 11.8h5.6" },
  confirm: { label: "协作申请", hue: "blue", verb: "去确认", glyph: "M6 7.4a2.4 2.4 0 1 0 0-4.8 2.4 2.4 0 0 0 0 4.8ZM1.6 13.4c0-2.5 2-4 4.4-4s4.4 1.5 4.4 4M12.4 5.4v4M10.4 7.4h4" },
  review: { label: "待审核", hue: "teal", verb: "打开后台", glyph: "M1.4 8S3.9 3.7 8 3.7 14.6 8 14.6 8 12.1 12.3 8 12.3 1.4 8 1.4 8ZM8 9.9a1.9 1.9 0 1 0 0-3.8 1.9 1.9 0 0 0 0 3.8Z" },
  accept: { label: "待验收", hue: "green", verb: "验收", glyph: "M8 14.2A6.2 6.2 0 1 0 8 1.8a6.2 6.2 0 0 0 0 12.4ZM5.2 8.2l2 2 3.6-3.9" },
  collab: { label: "协作待收", hue: "blue", verb: "去收下", glyph: "M2 8.6v4.9h12V8.6M8 2v7.4M5.2 6.8 8 9.6l2.8-2.8" },
  recheck: { label: "待终验", hue: "gray", verb: "终验", glyph: "M1.8 8.6 4.6 11.4 9.4 5.8M7.4 10.6l.9.8 5.9-6.6" },
};
/** Work stands still until the owner speaks; everything else is only a look at what is finished. */
export const urgent = (i: InboxItem): boolean => ["operation", "need", "decision", "approve", "plan", "trouble"].includes(i.kind);
/** What is asked comes first; for the rest the name of the thing says more. */
const parts = (i: InboxItem): [string, string] => (i.kind === "need" || i.kind === "decision" ? [i.ask, i.title] : [i.title, i.ask]);
const SITE_ADMIN = "https://xiaozhiserver.cloud/opc-cockpit/";

export function KindMark({ kind }: { kind: Kind }) {
  return <span className="kind" data-hue={KIND[kind].hue} aria-hidden="true"><svg viewBox="0 0 16 16"><path d={KIND[kind].glyph} /></svg></span>;
}

export type Act = (action: string, body: Record<string, unknown>, done: string) => Promise<boolean>;
export type Notify = (message: string, tone?: "ok" | "error") => void;
/** The owner's answers go through here from every page that shows an inbox item. */
export function useAct(load: () => Promise<void>, notify: Notify): { busy: boolean; act: Act } {
  const [busy, setBusy] = useState(false);
  const act: Act = async (action, body, done) => {
    setBusy(true);
    try {
      const mac = action === "approve" || action === "reject";
      if (mac) await decideMac(String(body.ref), action);
      const { failed: missed } = mac ? { failed: [] } : await apiSend<{ failed: string[] }>("/inbox/" + action, body);
      if (missed.length) notify(`${missed.length} 张工单没有写入：${missed.join("、")}，请刷新后重试。`, "error");
      else notify(done);
      return missed.length === 0;
    } catch (e) {
      notify(e instanceof Error ? e.message : "操作失败", "error");
      return false;
    } finally {
      await load();
      setBusy(false);
    }
  };
  return { busy, act };
}

/** One line of the inbox. It does nothing by itself: the whole row opens the sheet below. */
export function Item({ item, onOpen }: { item: InboxItem; onOpen: (key: string) => void }) {
  const [main, side] = parts(item);
  return (
    <li className="home-item">
      <button type="button" className="todo" onClick={() => onOpen(item.key)}>
        <KindMark kind={item.kind} />
        <span className="todo-text">
          <small>{KIND[item.kind].label} · {item.from} · {relTime(item.at)}</small>
          <b>{main}</b>
          {side && <span>{side}</span>}
        </span>
        <span className="todo-go">{KIND[item.kind].verb}</span>
      </button>
    </li>
  );
}

/** One matter at a time: decide, and the next one is already there. */
export function Focus({ items, start, busy, act, path, onTask, onRequest, onClose }: {
  items: InboxItem[]; start: string; busy: boolean; act: Act; /** Where the company keeps its tickets. */ path: string;
  onTask: (id: string) => void; onRequest: (ticket: string | null) => void; onClose: () => void;
}) {
  const [at, setAt] = useState<string | null>(start), [done, setDone] = useState(0), [back, setBack] = useState(false);
  const [text, setText] = useState(""), [mode, setMode] = useState<"" | "rework" | "run">(""), [fresh, setFresh] = useState(true);
  const place = useRef(0), panel = useModal(onClose);
  const found = items.findIndex((i) => i.key === at);
  if (found >= 0) place.current = found;
  const item = found >= 0 ? items[found]! : null;
  const show = (key: string | null, reverse = false): void => { setAt(key); setBack(reverse); setText(""); setMode(""); };
  // Settled somewhere else meanwhile: whatever took its place comes up, or the end.
  useEffect(() => { if (at !== null && !item && !busy) show(items[place.current]?.key ?? null); });
  // The next matter appears under the pointer: a double click must not answer it.
  useEffect(() => { setFresh(true); const t = setTimeout(() => setFresh(false), 450); panel.current?.querySelector<HTMLElement>("textarea,[data-sheet]")?.focus(); return () => clearTimeout(t); }, [at]);
  const move = (by: number): void => { const next = items[place.current + by]; if (next) show(next.key, by < 0); };
  const locked = busy || fresh, words = text.trim();
  const send = async (action: string, body: Record<string, unknown>, told: string): Promise<void> => {
    if (locked) return;
    const next = items[place.current + 1]?.key ?? null;
    if (await act(action, body, told)) { setDone((n) => n + 1); show(next); }
  };
  const mine = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({ keys: [item!.key], text: words, ...extra });

  let field: string | null = null, foot: ReactNode = null, primary: (() => void) | null = null;
  if (item) {
    const { kind, ref } = item, own = !ref && (kind === "accept" || kind === "recheck");
    const main = (label: string, run: () => void, off = false): ReactNode => { if (!off) primary = run; return <Button variant="primary" type="button" disabled={locked || off} onClick={run}>{label}</Button>; };
    const other = (label: string, run: () => void, off = false): ReactNode => <Button variant="secondary" type="button" disabled={locked || off} onClick={run}>{label}</Button>;
    const leave = (run: () => void) => () => { onClose(); run(); };
    if (kind === "need") {
      field = "写下你的答复，入口会原样收到";
      foot = main("提交答复", () => void send("answer", mine(), "已答复，入口下次查看时会收到。"), !words);
    } else if (kind === "decision") {
      field = "写下你的决定，会原样记入工单";
      foot = <>{other("只记录，不继续", () => void send("answer", mine(), "已记入工单，工单仍保持阻塞。"), !words)}{main("答复并让负责人继续", () => void send("answer", mine({ resume: true }), "已答复并解除阻塞，负责人会在下次巡检时看到并继续。"), !words)}</>;
    } else if (own && mode === "rework") {
      field = "写明需要补充或修改的地方";
      foot = <>{other("取消", () => setMode(""))}{main("确认退回", () => void send("rework", mine(), "已退回，工单重新进入进行中。"), !words)}</>;
    } else if (own) {
      foot = <>{other("退回返工", () => setMode("rework"))}{main(kind === "recheck" ? "确认完成" : "验收通过", () => void send("accept", mine(), "已验收。"))}</>;
    } else if (kind === "operation") {
      foot = mode === "run"
        ? <><span className="sheet-note">确认后马上在公司电脑上执行</span>{other("取消", () => setMode(""))}{main("确认执行", () => void send("approve", { ref }, "已批准，正在执行。"))}</>
        : <>{other("拒绝", () => void send("reject", { ref }, "已拒绝，这项操作不会执行。"))}{main("批准", () => { setMode("run"); setFresh(true); setTimeout(() => setFresh(false), 450); })}</>;
      if (mode !== "run") primary = null;
    } else if (kind === "plan") foot = main("去审批", leave(() => { location.hash = "#/approvals"; }));
    else if (kind === "collab") foot = main("去收下", leave(() => { location.hash = "#/collab"; }));
    else if (kind === "review") foot = main("打开网站后台", () => { window.open(SITE_ADMIN, "_blank", "noopener,noreferrer"); });
    else if (kind === "confirm") foot = main("去确认", leave(() => onRequest(item.tickets[0]?.id ?? null)));
    else if (ref) foot = main("去任务中心处理", leave(() => onTask(ref)));
  }
  const quiet = item && mode === "" && (["decision", "trouble", "review", "plan", "collab"].includes(item.kind) || (item.kind === "confirm" && item.tickets.length > 0));
  const [main, side] = item ? parts(item) : ["", ""], long = main.length > 70;
  const left = items.length;
  return (
    <Layer><div className="sheet-back" onPointerDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="sheet" role="dialog" aria-modal="true" aria-label="逐件处理" ref={panel}
        onKeyDown={(e) => {
          const typing = (e.target as HTMLElement).tagName === "TEXTAREA";
          if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && primary && !locked) { e.preventDefault(); primary(); }
          else if (!typing && e.key === "ArrowRight") move(1);
          else if (!typing && e.key === "ArrowLeft") move(-1);
        }}>
        <header className="sheet-head">
          {item ? <><KindMark kind={item.kind} /><b>{KIND[item.kind].label}</b></> : <b />}
          {item && items.length > 1 && (
            <span className="sheet-step">
              <button type="button" aria-label="上一件" disabled={place.current === 0} onClick={() => move(-1)}>‹</button>
              <span>{place.current + 1} / {items.length}</span>
              <button type="button" aria-label="下一件" disabled={place.current >= items.length - 1} onClick={() => move(1)}>›</button>
            </span>
          )}
          <button type="button" className="sheet-x" aria-label="关闭" onClick={onClose}><CloseGlyph /></button>
        </header>
        {item ? (
          <>
            <div className="sheet-body" key={item.key} data-back={back} data-sheet tabIndex={-1}>
              <p className="sheet-from">{item.from} · {relTime(item.at)}</p>
              <h2 data-long={long}>{main}</h2>
              {item.kind === "need" ? side && <p className="sheet-ask is-quiet">正在做：{side}</p> : side && item.kind !== "decision" && <p className="sheet-ask">{side}</p>}
              {item.tickets.length > 0 && (
                <div className="sheet-tickets">
                  <h3>{item.tickets.length > 1 ? `涉及 ${item.tickets.length} 张工单` : "工单原文"}</h3>
                  <ul>{item.tickets.map((t) => <li key={t.id}>{item.kind === "confirm" || item.kind === "review" || item.kind === "collab" || item.kind === "plan" ? t.title : <CompanyLink to={path + "/tickets?ticket=" + encodeURIComponent(t.id)}>{t.title}</CompanyLink>}</li>)}</ul>
                </div>
              )}
              {field && <Textarea rows={3} maxLength={1000} value={text} onChange={(e) => setText(e.target.value)} aria-label={mode === "rework" ? "返工要求" : "你的决定"} placeholder={field} />}
            </div>
            <footer className="sheet-foot">
              {quiet && <Button variant="ghost" type="button" disabled={locked} onClick={() => void send("dismiss", mine(), "已移出列表，内容有变化时会再次出现。")}>先不处理</Button>}
              <span className="sheet-gap" />{foot}
            </footer>
          </>
        ) : (
          <div className="sheet-end" data-sheet tabIndex={-1}>
            <svg viewBox="0 0 52 52" aria-hidden="true"><circle cx="26" cy="26" r="24" /><path d="M15.5 27 23 34.5 37.5 19" /></svg>
            <h2>{left === 0 ? "都处理完了" : done > 0 ? `处理了 ${done} 件` : "看完了"}</h2>
            <p>{left === 0 ? "有新的事会出现在指挥台。" : `还有 ${left} 件留在列表里。`}</p>
            <div>{left > 0 && <Button variant="secondary" type="button" onClick={() => show(items[0]!.key)}>从头再看</Button>}<Button variant="primary" type="button" onClick={onClose}>完成</Button></div>
          </div>
        )}
      </div>
    </div></Layer>
  );
}
