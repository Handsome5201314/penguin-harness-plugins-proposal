import { useMemo, useState } from "react";
import { Button, Textarea } from "@prismshadow/penguin-ui";
import type { Settings } from "../types.js";
import { TICKET_STATUS, relTime, statusOf } from "../format.js";
import { orgPath } from "../organization.js";
import { CompanyLink } from "./organization.js";
import { Detail } from "./home.js";
import type { Home } from "./home.js";
import { Focus, Item, useAct } from "./focus.js";
import type { Notify } from "./focus.js";
import { ORDER, STATES, shortName, since, useOffice } from "./office-look.js";
import type { OfficePerson } from "./office-look.js";
import { Scene, Sprite, useMoves } from "./scene.js";
import { seat } from "./moves.js";
import type { Actor } from "./moves.js";

const agentOf = (p: OfficePerson): string => p.id.slice(p.id.indexOf(":") + 1);

function Instruction({ p }: { p: OfficePerson & { session: NonNullable<OfficePerson["session"]> } }) {
  const [draft, setDraft] = useState(""), [review, setReview] = useState(false), [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false), [note, setNote] = useState("");
  const path = "/api/sessions/" + encodeURIComponent(p.session.id);
  const send = async (): Promise<void> => {
    setBusy(true);
    setNote("");
    try {
      const info = await fetch(path, { cache: "no-store", redirect: "error" });
      if (!info.ok) throw Error();
      const now = (await info.json()).session;
      if (now.agentId !== agentOf(p) || now.sessionId !== p.session.id || (now.status === "running") !== p.session.live || now.pendingApprovalCount > 0) {
        setNote("会话有变化或正等待审批，请打开原会话核对。");
        return;
      }
      setSent(true);
      const result = await fetch(path + "/tasks", { method: "POST", redirect: "error", headers: { "content-type": "application/json" },
        body: JSON.stringify({ input: [{ type: "text", text: draft.trim() }], queueIfBusy: true }) });
      if (!result.ok) throw Error();
      setDraft("");
      setNote("指示已提交，可在原会话查看进度。");
    } catch {
      setNote("未能确认提交结果，请先查原会话，避免重复发送。");
    } finally {
      setReview(false);
      setBusy(false);
    }
  };
  return (
    <details>
      <summary>给{shortName(p)}下指示</summary>
      <Textarea rows={3} maxLength={1200} value={draft} readOnly={review || busy || sent} onChange={(e) => setDraft(e.target.value)} aria-label="指示内容" placeholder="写清要什么结果、什么时候要" />
      {review && <p>会{p.session.live ? "排在当前会话后面执行" : "启动该员工的工位会话"}，可能产生模型费用，按实际用量计费。</p>}
      <div className="home-actions">
        <Button variant="primary" size="xs" type="button" disabled={busy || sent || !draft.trim()} onClick={() => (review ? void send() : setReview(true))}>{review ? "确认并发送" : "发送"}</Button>
        {review && <Button size="xs" variant="ghost" type="button" disabled={busy} onClick={() => setReview(false)}>返回修改</Button>}
      </div>
      <p role="status">{note}</p>
    </details>
  );
}

interface Props {
  settings: Settings; home: Home; notify: Notify; onTask: (id: string) => void; onRequest: (ticket: string | null) => void;
  go: (page: "personal" | "executors", id?: string) => void;
  /** Whose details are open. Kept above this page, so the search can choose somebody. */
  pick: string; onPick: (id: string) => void;
}

function Person({ p, look, stale, props, onBack }: { p: OfficePerson; look: number; stale: boolean; props: Props; onBack: () => void }) {
  const { home, settings, notify, onTask, onRequest, go } = props;
  const { busy, act } = useAct(home.load, notify);
  const [open, setOpen] = useState<string | null>(null), [focus, setFocus] = useState<string | null>(null);
  const items = (keys: string[]) => (home.data?.inbox ?? []).filter((i) => keys.includes(i.key));
  const asks = items(p.asks), reviews = items(p.reviews);
  return (
    <div className="of-one">
      <button type="button" className="of-back" onClick={onBack}>‹ 全部成员</button>
      <div className="of-who">
        <span className="of-face"><Sprite i={look} /></span>
        <div><strong>{p.name}</strong><span className="state" data-tone={STATES[p.state].tone}>{[STATES[p.state].label, p.role !== p.name && p.role, since(p)].filter(Boolean).join(" · ")}</span></div>
      </div>
      {!(p.state === "waiting" && asks.length > 0) && <p className="of-line">{p.line}</p>}
      {(p.projectName || p.category) && <p className="agw-muted">{[p.projectName, p.category].filter(Boolean).join(" · ")}</p>}
      {asks.length > 0 && <><h2>等你处理 · {asks.length}</h2><ul className="home-inbox">{asks.map((i) => <Item key={i.key} item={i} onOpen={setFocus} />)}</ul></>}
      {p.works.length > 0 && <><h2>手上的事</h2><ul>{p.works.map((w) => <li key={w.id}><button type="button" className="of-link" onClick={() => setOpen(w.id)}>{w.line}</button></li>)}</ul></>}
      {p.recent && p.recent.length > 0 && <><h2>最近操作</h2><ul>{p.recent.map((r) => <li key={r.at}>{r.text} <small className="agw-muted">{relTime(r.at)}</small></li>)}</ul></>}
      {reviews.length > 0 && <><h2>等你过目 · {reviews.length}</h2><ul className="home-inbox">{reviews.map((i) => <Item key={i.key} item={i} onOpen={setFocus} />)}</ul></>}
      {p.openTickets > 0 && (
        <><h2>未完成工单 · {p.openTickets}</h2>
          <ul>{p.tickets.map((t) => <li key={t.id}><CompanyLink to={orgPath(settings) + "/tickets?ticket=" + encodeURIComponent(t.id)}>{t.title}（{t.blocked ? "卡住" : statusOf(TICKET_STATUS, t.status).label}）</CompanyLink></li>)}</ul>
          {p.openTickets > p.tickets.length && <p className="agw-muted">还有 {p.openTickets - p.tickets.length} 张，请到工单看板查看。</p>}</>
      )}
      {p.session && <CompanyLink to={"/chat/" + encodeURIComponent(p.session.id)}>{p.session.live ? "查看执行过程" : "打开员工工位"}</CompanyLink>}
      {p.session && !stale && !settings.emergencyStop && ["working", "idle", "blocked", "waiting"].includes(p.state) && <Instruction key={p.session.id} p={{ ...p, session: p.session }} />}
      {p.kind === "claude-mac" && <CompanyLink to="/apps?app=system_agent%2Foverseas-mac-connect">打开远程 Mac 链接 →</CompanyLink>}
      {p.group === "entry" && p.kind !== "claude-mac" && <button type="button" className="of-link" onClick={() => go("executors", agentOf(p))}>入口设置 →</button>}
      {p.group === "personal" && <button type="button" className="of-link" onClick={() => go("personal")}>配对与协作申请 →</button>}
      {open && <Detail id={open} onClose={() => setOpen(null)} />}
      {focus && <Focus items={[...asks, ...reviews]} start={focus} busy={busy} act={act} path={orgPath(settings)} onTask={onTask} onRequest={onRequest} onClose={() => setFocus(null)} />}
    </div>
  );
}

export function Office(props: Props) {
  const { view, failed, look } = useOffice(props.home.data?.at), { pick, onPick: setPick } = props;
  const people = view?.people ?? [], who = people.find((p) => p.id === pick);
  const places = useMemo(() => seat(look?.people ?? []), [look]), { told } = useMoves(look);
  const full = (a: Actor): OfficePerson => people.find((p) => p.id === a.id)!;
  const groups = ORDER.map((state) => ({ state, list: people.filter((p) => p.state === state) })).filter((g) => g.list.length > 0);
  const hidden = people.filter((p) => p.state !== "away" && !places.get(p.id)!.spot).length;
  const problems = [...(failed ? ["同步中断，画面停在上次的状态。"] : []), ...(view?.stopped ? ["已紧急停用，外部入口不会接新任务。"] : []), ...(view?.problems ?? [])];
  return (
    <div className="agw-view of-view">
      <div className="of night">
        <div className="of-stage">
          {look && <Scene look={look} told={told} stale={failed} picked={pick} onPick={setPick} say={(p) => p.about}
            tip={(p) => { const f = full(p); return `${f.name} · ${STATES[f.state].label}\n${f.line}`; }} badge={(p) => (p.state !== "waiting" && p.asks > 0 ? `等你 ${p.asks}` : null)} />}
        </div>
        <aside className="of-side" aria-label={who ? "成员详情" : "全部成员"}>
          {problems.map((text) => <p key={text} className="of-alert" role="alert">{text}</p>)}
          {who ? <Person key={who.id} p={who} look={places.get(who.id)!.look} stale={failed} props={props} onBack={() => setPick("")} /> : (
            <>
              <header className="of-head">
                <h1 className="agw-view-title">数字办公室</h1>
                <p>{!view ? (failed ? "暂时读不到" : "正在读取") : groups.filter((g) => g.state !== "away").map((g) => `${g.list.length} 人${STATES[g.state].tell}`).join("，") || "现在没有人在线"}</p>
              </header>
              <div className="of-list">{groups.map((g) => (
                <section key={g.state}>
                  <h2>{STATES[g.state].label} · {g.list.length}</h2>
                  {g.list.map((p) => (
                    <button key={p.id} type="button" className="of-row" data-state={p.state} onClick={() => setPick(p.id)}>
                      <i className="of-face"><Sprite i={places.get(p.id)!.look} /></i>
                      <span><small>{since(p)}</small><b>{p.name}</b>{p.line !== STATES[p.state].label && <span>{p.line}</span>}</span>
                    </button>
                  ))}
                </section>
              ))}</div>
              <footer className="of-foot">
                <span>{hidden > 0 ? `另有 ${hidden} 人没有画出` : "画面来自真实记录"}</span>
                <a className="of-show" href="#/show" target="_blank" rel="noopener">打开展示窗口 ↗</a>
              </footer>
            </>
          )}
        </aside>
      </div>
    </div>
  );
}
