import { useCallback, useEffect, useState } from "react";
import type { ReactNode } from "react";
import { Button } from "@prismshadow/penguin-ui";
import { Drawer, Empty, Panel, StatusBadge } from "../components.js";
import { apiGet } from "../api.js";
import { TICKET_STATUS, relTime, statusOf } from "../format.js";
import type { Tone } from "../format.js";
import { orgPath } from "../organization.js";
import type { Settings } from "../types.js";
import { Focus, Item, urgent, useAct } from "./focus.js";
import type { InboxItem, Notify } from "./focus.js";
import { shortName, useOffice } from "./office-look.js";
import { Scene, useMoves } from "./scene.js";

type Shown = "working" | "waiting" | "silent" | "idle" | "done";
interface Work {
  id: string; entryName: string; entryKind: string; online: boolean; shown: Shown; category: string; line: string;
  projectName: string | null; ticketId: string | null; ticketTitle: string | null; need: { text: string; at: string } | null;
  tokens: number; turns: number; startedAt: string; updatedAt: string;
}
interface WorkDetail extends Work { steps: { at: string; text: string }[]; artifacts: string[]; answer: { text: string; at: string } | null }
interface TicketBrief { ticketId: string; title: string; status: string; owner: string; goal: string; acceptance: string; blocked: string | null }
export interface HomeBody { at: string; inbox: InboxItem[]; inboxError: string | null; works: Work[]; site: Site | null }
interface Site {
  address: string; admin: string; site: "unknown" | "up" | "down"; backend: "unknown" | "up" | "down" | "open"; checkedAt: string | null; downSince: string | null;
  waiting: { messages: number; updates: number; oldest: string | null } | null; backup: { at: string | null; copies: number; note: string | null }; note: string | null;
}

const SHOWN: Record<Shown, { label: string; tone: Tone }> = {
  working: { label: "进行中", tone: "success" },
  waiting: { label: "等你", tone: "attention" },
  silent: { label: "无信号", tone: "neutral" },
  idle: { label: "已停下", tone: "neutral" },
  done: { label: "已完成", tone: "done" },
};

export function useHome() {
  const [data, setData] = useState<HomeBody | null>(null);
  const [failed, setFailed] = useState(false);
  const load = useCallback(async () => {
    try {
      setData(await apiGet<HomeBody>("/home"));
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, []);
  useEffect(() => {
    const sync = (): void => { if (!document.hidden) void load(); };
    sync();
    const timer = setInterval(sync, 4000);
    document.addEventListener("visibilitychange", sync);
    return () => { clearInterval(timer); document.removeEventListener("visibilitychange", sync); };
  }, [load]);
  return { data, failed, load };
}
export type Home = ReturnType<typeof useHome>;

export function Detail({ id, onClose }: { id: string; onClose: () => void }) {
  const [body, setBody] = useState<{ work: WorkDetail; ticket: TicketBrief | null } | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let live = true;
    const load = (): void => {
      if (document.hidden) return;
      apiGet<{ work: WorkDetail; ticket: TicketBrief | null }>("/work/" + id)
        .then((b) => { if (live) { setBody(b); setError(""); } })
        .catch((e: unknown) => { if (live) setError(e instanceof Error ? e.message : "读取失败"); });
    };
    load();
    const timer = setInterval(load, 5000);
    return () => { live = false; clearInterval(timer); };
  }, [id]);
  const w = body?.work, t = body?.ticket;
  return (
    <Drawer open title={w ? w.line || w.category : "工作详情"} subtitle={w ? `${w.entryName} · ${SHOWN[w.shown].label} · ${relTime(w.updatedAt)}` : undefined} onClose={onClose}>
      {error && <p role="alert">{error}</p>}
      {w && (
        <div className="home-detail">
          {w.need && <section><h3>等你决定</h3><p>{w.need.text}</p></section>}
          {w.answer && <section><h3>你的答复</h3><p>{w.answer.text}</p></section>}
          <section><h3>关键步骤</h3>
            {w.steps.length === 0 ? <p>入口还没有上报步骤，目前只有自动状态。</p> :
              <ol className="steps">{[...w.steps].reverse().map((s, i) => <li key={i}><time>{relTime(s.at)}</time>{s.text}</li>)}</ol>}
          </section>
          <section><h3>项目与工单</h3>
            <p>{w.projectName ?? "未关联项目"}</p>
            {t ? <><p>{t.title} <StatusBadge {...statusOf(TICKET_STATUS, t.status)} /></p>{t.blocked && <p>阻塞：{t.blocked}</p>}<p>目标：{t.goal}</p><p>验收标准：{t.acceptance}</p></> : <p>未关联工单</p>}
          </section>
          <section><h3>产物</h3>{w.artifacts.length === 0 ? <p>还没有登记产物。</p> : <ul>{w.artifacts.map((a) => <li key={a} className="agw-mono">{a}</li>)}</ul>}</section>
          <section><h3>用量</h3><p>{[w.turns > 0 ? `${w.turns} 轮对话` : null, w.tokens > 0 ? `${w.tokens.toLocaleString("zh-CN")} tokens` : "入口未上报 tokens", `开始时间：${relTime(w.startedAt)}`].filter(Boolean).join(" · ")}</p></section>
        </div>
      )}
    </Drawer>
  );
}

const names = (all: string[]): string => {
  const said = all.slice(0, 2).join("、"), gap = /[A-Za-z0-9]$/.test(said) ? " " : "";
  return said + gap + (all.length > 2 ? `等 ${all.length} 人` : "");
};

/** The state of the company in one sentence, beside the room it is true of. */
function Hero({ home, asks, looks, onStart }: { home: Home; asks: InboxItem[]; looks: InboxItem[]; onStart: () => void }) {
  const { data, failed } = home, { view, look, failed: dark } = useOffice(data?.at), { told } = useMoves(look);
  const by = (state: string): string[] => (view?.people ?? []).filter((p) => p.state === state).map(shortName);
  const busy = by("working"), stuck = by("blocked"), lost = by("silent");
  const [first, second] = !data ? ["正在读取", ""] : data.inboxError ? ["待办", "暂时读不到。"] : asks.length ? [`有 ${asks.length} 件事，`, "等你拍板。"] : looks.length ? ["没有急事，", `${looks.length} 件成果等你过目。`] : ["都处理完了，", "公司照常运转。"];
  const facts = [
    asks.length > 0 && looks.length > 0 ? `另有 ${looks.length} 件做完了，等你过目` : "",
    busy.length ? `${names(busy)}正在干活` : view ? "现在没有人在干活" : "",
    stuck.length ? `${names(stuck)}卡住了` : "", lost.length ? `${names(lost)}失去信号` : "",
  ].filter(Boolean);
  const total = asks.length + looks.length;
  return (
    <section className="hero night" data-calm={!!data && asks.length === 0}>
      <div className="hero-copy">
        <p className="hero-when">{new Date().toLocaleDateString("zh-CN", { month: "long", day: "numeric", weekday: "long" })}</p>
        <h1>{first}{second && <><br /><em>{second}</em></>}</h1>
        <p className="hero-facts">{data?.inboxError ?? (facts.length ? facts.join("；") + "。" : "")}</p>
        <div className="hero-go">
          {total > 0 && <Button variant="primary" type="button" onClick={onStart}>逐件处理</Button>}
          <a className="hero-link" href="#/office">进入办公室</a>
        </div>
      </div>
      <a className="hero-live" href="#/office" aria-label="打开数字办公室">
        {look && <Scene look={look} told={told} stale={dark} say={() => null} />}
      </a>
      <span className="hero-sync" data-off={failed || dark} role="status">{failed ? "同步中断，显示上次内容" : data ? "实时 · " + new Date(data.at).toLocaleTimeString("zh-CN", { hour12: false }) : "正在连接"}</span>
    </section>
  );
}

export function HomeView({ home, network, settings, notify, onTask, onRequest }: {
  home: Home; network: ReactNode; settings: Settings; notify: Notify;
  onTask: (id: string) => void; onRequest: (ticket: string | null) => void;
}) {
  const { data, load } = home;
  const { busy, act } = useAct(load, notify);
  const [focus, setFocus] = useState<string | null>(null), [open, setOpen] = useState<string | null>(null), [sure, setSure] = useState(false);
  const inbox = data?.inbox ?? [], asks = inbox.filter(urgent), looks = inbox.filter((i) => !urgent(i));
  // Tickets the staff closed by themselves come in heaps; one line is enough for all of them.
  const closed = looks.filter((i) => i.kind === "recheck"), heap = closed.length > 2, rest = heap ? looks.filter((i) => i.kind !== "recheck") : looks;
  const queue = [...asks, ...rest, ...(heap ? closed : [])];
  const works = data?.works ?? [], live = works.filter((w) => w.shown === "working" || w.shown === "waiting"), past = works.filter((w) => !live.includes(w));
  return (
    <div className="agw-view home-view">
      <Hero home={home} asks={asks} looks={looks} onStart={() => setFocus(queue[0]?.key ?? null)} />
      <div className="home-main">
        {asks.length > 0 && <Panel title="等你拍板" action={<span className="count" data-hot>{asks.length}</span>}><ul className="home-inbox">{asks.map((i) => <Item key={i.key} item={i} onOpen={setFocus} />)}</ul></Panel>}
        {looks.length > 0 && (
          <Panel title="等你过目" action={<span className="count">{looks.length}</span>}>
            {rest.length > 0 && <ul className="home-inbox">{rest.map((i) => <Item key={i.key} item={i} onOpen={setFocus} />)}</ul>}
            {heap && (
              <div className="heap">
                <span className="heap-pile" aria-hidden="true"><i /><i /><i /></span>
                <span className="todo-text"><b>{closed.length} 张工单，员工已自己关单</b><span>{closed.slice(0, 3).map((i) => i.title).join("、")}{closed.length > 3 && " 等"}</span></span>
                {sure ? <><Button variant="secondary" size="sm" type="button" onClick={() => setSure(false)}>取消</Button>
                  <Button variant="primary" size="sm" type="button" disabled={busy} onClick={() => void act("accept", { keys: closed.map((i) => i.key) }, `已终验 ${closed.length} 张工单。`).then(() => setSure(false))}>确认通过 {closed.length} 张</Button></>
                  : <><Button variant="secondary" size="sm" type="button" onClick={() => setFocus(closed[0]!.key)}>逐张看</Button><Button variant="secondary" size="sm" type="button" onClick={() => setSure(true)}>全部通过</Button></>}
              </div>
            )}
          </Panel>
        )}
        {data && !data.inboxError && inbox.length === 0 && <Panel><Empty title="没有等你处理的事" description="入口需要你决定、工单等你拍板或成果待验收时，会出现在这里。" /></Panel>}
      </div>
      <div className="home-side">
        <Panel title="正在推进" action={live.length > 0 ? <span className="count">{live.length}</span> : undefined}>
          {data && live.length === 0 && <p className="quiet">在 WorkBuddy、Codex 或 Claude 里开工后，会自动出现在这里。</p>}
          <ul className="home-works">{live.map((w) => <WorkRow key={w.id} w={w} onOpen={setOpen} />)}</ul>
          {past.length > 0 && <details className="home-rest"><summary>最近 24 小时的其他工作（{past.length}）</summary><ul className="home-works">{past.map((w) => <WorkRow key={w.id} w={w} onOpen={setOpen} />)}</ul></details>}
        </Panel>
        {data?.site && <SitePanel s={data.site} />}
        {network}
      </div>
      {focus && <Focus items={queue} start={focus} busy={busy} act={act} path={orgPath(settings)} onTask={onTask} onRequest={onRequest} onClose={() => setFocus(null)} />}
      {open && <Detail id={open} onClose={() => setOpen(null)} />}
    </div>
  );
}

const SITE_STATE: Record<Site["backend"], { label: string; tone: Tone }> = {
  unknown: { label: "检查中", tone: "neutral" }, up: { label: "正常", tone: "success" }, down: { label: "打不开", tone: "danger" }, open: { label: "没有要求登录", tone: "danger" },
};
function SitePanel({ s }: { s: Site }) {
  const { waiting: w, backup: b } = s;
  const state = (x: Site["backend"]): ReactNode => <span className="state" data-tone={SITE_STATE[x].tone}>{SITE_STATE[x].label}</span>;
  return (
    <Panel title="个人 IP 网站" action={<small className="agw-muted">{s.checkedAt ? "检查于" + relTime(s.checkedAt) : "正在检查"}</small>}>
      <dl className="home-site">
        <div><dt><a href={s.address} target="_blank" rel="noreferrer">网站 ↗</a></dt><dd>{state(s.site)}</dd></div>
        <div><dt><a href={s.admin} target="_blank" rel="noreferrer">后台 ↗</a></dt><dd>{state(s.backend)}</dd></div>
        <div><dt>待审核</dt><dd>{w ? w.messages + w.updates === 0 ? "没有" : `${w.messages} 条留言，${w.updates} 条每日更新` : s.note ?? "正在读取"}</dd></div>
        <div><dt>数据库备份</dt><dd>{b.at ? `${relTime(b.at)}，共 ${b.copies} 份` : b.note ? "还没有备份" : "正在准备第一份"}{b.note && <small role="alert">{b.note}</small>}</dd></div>
      </dl>
    </Panel>
  );
}

function WorkRow({ w, onOpen }: { w: Work; onOpen: (id: string) => void }) {
  return (
    <li>
      <button type="button" className="home-work" data-shown={w.shown} onClick={() => onOpen(w.id)}>
        <span className="state" data-tone={SHOWN[w.shown].tone}>{w.entryName} · {SHOWN[w.shown].label}<small>{relTime(w.updatedAt)}</small></span>
        <b>{w.line || w.category}</b>
        <small>{[w.projectName, w.ticketTitle, w.line ? w.category : null].filter(Boolean).join(" · ") || "未关联工单"}</small>
      </button>
    </li>
  );
}
