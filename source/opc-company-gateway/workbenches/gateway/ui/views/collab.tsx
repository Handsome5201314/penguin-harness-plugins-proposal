/** 协作项目：把公司项目的一部分分享出去，把做好的成果收回来。 */
import { useCallback, useEffect, useState } from "react";
import type { ReactNode } from "react";
import { Badge, Button, Input, Select, Textarea } from "@prismshadow/penguin-ui";
import { Drawer, Empty, Failure, Loading, Panel, StatusBadge } from "../components.js";
import { apiGet, apiSend } from "../api.js";
import { TICKET_STATUS, relTime, statusOf } from "../format.js";

interface File { path: string; name: string; size: number; by: string }
interface Result {
  key: string; ref: string; projectId: number; project: string; company: string; title: string; text: string; who: string; at: string;
  files: File[]; ticket: { id: string; title: string; status: string } | null;
}
interface Closed { at: string; how: "taken" | "back"; title: string; project: string; ticketId: string; folder: string; files: number }
interface Body {
  running: boolean; ready: boolean; installed: boolean; url: string; error: string | null; waiting: Result[]; closed: Closed[];
  projects: { id: number; ref: string; name: string; company: string; archived: boolean; open: number; review: number; done: number; waiting: number }[];
  loose: { id: number; name: string }[]; sent: { pkg: string; name: string; at: string }[]; problems: { why: string; at: string; name: string }[];
  companies: { id: string; name: string; linked: boolean }[]; tickets: { id: string; title: string; project: string }[];
}
interface Options {
  project: { id: string; name: string; intro: string }; linked: { id: number; name: string } | null;
  tickets: { id: string; title: string; brief: string; status: string; shared: boolean }[]; plans: { id: string; title: string; due: string; shared: boolean }[];
}
interface Folder { dir: string; items: { name: string; folder: boolean; size: number }[] }
type Notify = (message: string, tone?: "ok" | "error") => void;

const size = (n: number): string => (n < 1024 ? `${n} B` : n < 1048576 ? `${Math.round(n / 1024)} KB` : `${(n / 1048576).toFixed(1)} MB`);
const said = (e: unknown): string => (e instanceof Error ? e.message : "操作失败");
const outside = (url: string): void => { window.open(url, "_blank", "noopener,noreferrer"); };

export function CollabView({ initial, notify, onProject }: { initial: string | null; notify: Notify; onProject: (id: string) => void }) {
  const [data, setData] = useState<Body | null>(null);
  const [error, setError] = useState("");
  const [sharing, setSharing] = useState<string | null>(() => (initial?.startsWith("share:") ? initial.slice(6) : null));
  const [linking, setLinking] = useState(false);
  const [taking, setTaking] = useState<Result | null>(null);
  const [returning, setReturning] = useState<Result | null>(null);
  const load = useCallback(async () => {
    try { setData(await apiGet<Body>("/collab")); setError(""); } catch (e) { setError(said(e)); }
  }, []);
  useEffect(() => {
    void load();
    const timer = setInterval(() => { if (!document.hidden) void load(); }, 5000);
    return () => clearInterval(timer);
  }, [load]);
  const closeShare = useCallback(() => setSharing(null), []), closeLink = useCallback(() => setLinking(false), []);
  const closeTake = useCallback(() => setTaking(null), []), closeBack = useCallback(() => setReturning(null), []);
  if (!data) return error ? <Failure message={error} onRetry={() => void load()} /> : <Loading label="正在读取协作项目" />;
  const done = async (text: string): Promise<void> => { notify(text); await load(); };
  return (
    <div className="agw-view co-view">
      <header className="agw-view-head">
        <div>
          <h1 className="agw-view-title">协作项目</h1>
          <p className="agw-view-sub">挑一部分内容分享出去，和外面的人、他们的 AI 一起做。成果由你收下后才进公司工单。</p>
        </div>
        <div className="co-actions">
          <Button size="sm" variant="secondary" type="button" onClick={() => outside(data.url)}>打开协作项目</Button>
          {data.loose.length > 0 && <Button size="sm" variant="secondary" type="button" onClick={() => setLinking(true)}>关联已有的</Button>}
          <Button variant="primary" size="sm" type="button" disabled={!data.installed} onClick={() => setSharing("")}>分享公司项目</Button>
        </div>
      </header>
      {error && <p className="agw-banner" role="alert">刷新失败，显示的是上次内容：{error}</p>}
      {data.error && <p className="agw-banner" role="alert">{data.error}</p>}
      {!data.running ? <p className="agw-banner" role="status">协作项目没有在运行。请在公司电脑的 Docker 里启动 project-collab，已有内容不会丢。</p>
        : !data.ready && <p className="agw-banner" role="status">协作项目还没有管理员。先点「打开协作项目」建立账号，分享过去的内容会自动进去。</p>}
      {data.problems.map((p) => <p key={p.at + p.why} className="agw-banner" role="status">{p.name || "有一份内容"}没有送到（{relTime(p.at)}）：{p.why}</p>)}

      <Panel title="待收" description="在协作项目里已经通过的任务。" action={data.waiting.length > 0 ? <Badge tone="attention" variant="soft" size="sm">{data.waiting.length}</Badge> : undefined}>
        {data.waiting.length === 0 ? <Empty title="没有等你收的成果" description="任务在协作项目里通过以后，会出现在这里。" /> : (
          <ul className="co-list">{data.waiting.map((r) => <Waiting key={r.key} item={r} onTake={() => setTaking(r)} onBack={() => setReturning(r)} />)}</ul>
        )}
      </Panel>

      <Panel title="正在协作">
        {data.projects.length === 0 && data.sent.length === 0 ? <Empty title="还没有分享过公司项目" description="分享后会在协作项目里建一个独立的项目，有自己的文件夹、成员和 AI 接入。" /> : (
          <ul className="co-list">
            {data.sent.map((s) => <li key={s.pkg}><div className="co-row"><strong>{s.name}</strong><StatusBadge tone="info" label={data.running && data.ready ? "正在送过去" : "等协作项目接收"} /></div></li>)}
            {data.projects.map((p) => (
              <li key={p.id}>
                <div className="co-row">
                  <strong>{p.name}</strong>
                  {p.archived && <StatusBadge tone="neutral" label="已归档" />}
                  <small>{[`${p.open} 个在做`, `${p.review} 个等项目里确认`, `${p.done} 个已通过`, p.waiting ? `${p.waiting} 个待收` : ""].filter(Boolean).join(" · ")}</small>
                  <span className="co-actions">
                    {p.company && <Button size="xs" variant="ghost" type="button" onClick={() => onProject(p.ref)}>公司项目：{p.company}</Button>}
                    {!p.archived && p.company && <Button size="xs" variant="secondary" type="button" onClick={() => setSharing(p.ref)}>补充内容</Button>}
                    <Button size="xs" variant="secondary" type="button" onClick={() => outside(`${data.url}p/${p.id}`)}>打开</Button>
                  </span>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Panel>

      {data.closed.length > 0 && (
        <Panel title="处理过的">
          <ul className="co-list">{data.closed.map((c) => (
            <li key={c.at + c.title}>
              <div className="co-row"><strong>{c.title}</strong><StatusBadge tone={c.how === "taken" ? "success" : "neutral"} label={c.how === "taken" ? "已收下" : "已退回"} /><small>{c.project} · {relTime(c.at)}</small></div>
              {c.how === "taken" && <p className="agw-muted co-path">{c.folder}（{c.files} 个文件）</p>}
            </li>
          ))}</ul>
        </Panel>
      )}

      {sharing !== null && <ShareDrawer project={sharing} companies={data.companies} onClose={closeShare} onDone={() => { closeShare(); void done("已分享，几秒后会出现在协作项目里。"); }} />}
      {linking && <LinkDrawer data={data} onClose={closeLink} onDone={() => { closeLink(); void done("已关联，几秒后生效。"); }} />}
      {taking && <TakeDrawer item={taking} data={data} onClose={closeTake} onDone={(text) => { closeTake(); void done(text); }} />}
      {returning && <BackDrawer item={returning} onClose={closeBack} onDone={() => { closeBack(); void done("已退回，对方会在协作项目里看到原因。"); }} />}
    </div>
  );
}

function Waiting({ item, onTake, onBack }: { item: Result; onTake: () => void; onBack: () => void }) {
  const [open, setOpen] = useState(false);
  const long = item.text.length > 240 || item.text.split("\n").length > 5;
  return (
    <li>
      <div className="co-row"><strong>{item.title}</strong><small>{[item.project, item.who, relTime(item.at)].filter(Boolean).join(" · ")}</small></div>
      <p className={"co-text" + (open ? " is-open" : "")}>{item.text || "没有写文字说明。"}</p>
      <div className="co-actions">
        <Button size="xs" type="button" onClick={onTake}>收下</Button>
        <Button size="xs" variant="secondary" type="button" onClick={onBack}>退回</Button>
        {long && <Button size="xs" variant="ghost" type="button" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? "收起" : "看全文"}</Button>}
        <small className="agw-muted">{item.ticket ? `对应工单：${item.ticket.title}` : "没有对应的公司工单，收下时再选"}</small>
      </div>
    </li>
  );
}

/** The error sits by the button that caused it, not at the top of a long form. */
function Foot({ error, children }: { error: string; children: ReactNode }) {
  return <>{error && <p className="co-error" role="alert">{error}</p>}<div className="co-foot">{children}</div></>;
}

/** One drawer's busy flag and error line. */
function useSend(done: (result: unknown) => void) {
  const [busy, setBusy] = useState(false), [error, setError] = useState("");
  const send = async (work: () => Promise<unknown>): Promise<void> => {
    setBusy(true); setError("");
    try { done(await work()); } catch (e) { setError(said(e)); setBusy(false); }
  };
  return { busy, error, setError, send };
}

function TakeDrawer({ item, data, onClose, onDone }: { item: Result; data: Body; onClose: () => void; onDone: (text: string) => void }) {
  const mine = data.tickets.filter((t) => t.project === item.ref && t.id !== item.ticket?.id), rest = data.tickets.filter((t) => t.project !== item.ref && t.id !== item.ticket?.id);
  const [ticket, setTicket] = useState(item.ticket?.id ?? "new"), [files, setFiles] = useState<string[]>([]), [close, setClose] = useState(false);
  const { busy, error, send } = useSend((said) => onDone(String(said)));
  const ended = ticket === item.ticket?.id && ["done", "rejected"].includes(item.ticket?.status ?? "");
  return (
    <Drawer open title={`收下：${item.title}`} subtitle={`${item.project} · ${item.who}`} onClose={onClose} footer={
      <Foot error={error}><Button variant="primary" type="button" disabled={busy} onClick={() => void send(async () => {
        const r = await apiSend<{ folder: string; notes: string[] }>("/collab/take", { key: item.key, ticket, files, close: close && !ended });
        return ["已收下，写进了工单。", ...r.notes].join("");
      })}>{busy ? "正在收下" : "收下并写进工单"}</Button></Foot>}>
      <div className="co-form">
        <p className="co-text is-open">{item.text || "没有写文字说明。"}</p>
        <Select label="写进哪张工单" value={ticket} onChange={(e) => setTicket(e.target.value)}>
          {item.ticket && <option value={item.ticket.id}>{`${item.ticket.title}（${statusOf(TICKET_STATUS, item.ticket.status).label}）`}</option>}
          <option value="new">新建一张工单</option>
          {[...mine, ...rest].map((t) => <option key={t.id} value={t.id}>{t.project === item.ref ? `本项目：${t.title}` : t.title}</option>)}
        </Select>
        <fieldset><legend>一起带回公司的文件</legend>
          {item.files.length === 0 ? <p className="agw-muted">协作项目的“成果”文件夹里没有文件。</p> : item.files.map((f) => (
            <label key={f.path}><input type="checkbox" checked={files.includes(f.path)} onChange={(e) => setFiles(e.target.checked ? [...files, f.path] : files.filter((x) => x !== f.path))} /><span>{f.path.replace(/^成果\//, "")}<small> {size(f.size)} · {f.by}</small></span></label>
          ))}
        </fieldset>
        {!ended && <label><input type="checkbox" checked={close} onChange={(e) => setClose(e.target.checked)} /><span>同时验收通过，关闭这张工单</span></label>}
        <p className="agw-muted">全文和文件会存到公司工作区的 outsourced/collab，工单里只写摘要和位置。协作项目里的原件不动。</p>
      </div>
    </Drawer>
  );
}

function BackDrawer({ item, onClose, onDone }: { item: Result; onClose: () => void; onDone: () => void }) {
  const [text, setText] = useState(""), { busy, error, send } = useSend(onDone);
  return (
    <Drawer open title={`退回：${item.title}`} subtitle={item.project} onClose={onClose} footer={
      <Foot error={error}><Button variant="primary" type="button" disabled={busy || !text.trim()} onClick={() => void send(() => apiSend("/collab/back", { key: item.key, text }))}>退回重做</Button></Foot>}>
      <div className="co-form">
        <Textarea label="要改什么" rows={4} maxLength={1000} value={text} onChange={(e) => setText(e.target.value)} hint="协作项目的成员看得到这段话。" />
      </div>
    </Drawer>
  );
}

function LinkDrawer({ data, onClose, onDone }: { data: Body; onClose: () => void; onDone: () => void }) {
  const free = data.companies.filter((c) => !c.linked);
  const [collab, setCollab] = useState(String(data.loose[0]?.id ?? "")), [project, setProject] = useState(free[0]?.id ?? ""), { busy, error, send } = useSend(onDone);
  return (
    <Drawer open title="关联已有的协作项目" subtitle="关联后，那边通过的任务会出现在「待收」" onClose={onClose} footer={
      <Foot error={error}><Button variant="primary" type="button" disabled={busy || !collab || !project} onClick={() => void send(() => apiSend("/collab/link", { project, collab: Number(collab) }))}>关联</Button></Foot>}>
      <div className="co-form">
        <Select label="协作项目" value={collab} onChange={(e) => setCollab(e.target.value)}>{data.loose.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</Select>
        <Select label="公司项目" value={project} onChange={(e) => setProject(e.target.value)}>{free.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</Select>
        <p className="agw-muted">只是对应起来，不会把公司内容送过去。</p>
      </div>
    </Drawer>
  );
}

function ShareDrawer({ project, companies, onClose, onDone }: { project: string; companies: Body["companies"]; onClose: () => void; onDone: () => void }) {
  const [ref, setRef] = useState(project), [had, setHad] = useState<Options | null>(null);
  const [name, setName] = useState(""), [intro, setIntro] = useState("");
  const [tickets, setTickets] = useState<Record<string, { title: string; brief: string }>>({}), [plans, setPlans] = useState<string[]>([]), [files, setFiles] = useState<string[]>([]);
  const { busy, error, setError, send } = useSend(onDone);
  useEffect(() => {
    let live = true;
    setHad(null); setTickets({}); setPlans([]); setError("");
    if (ref) apiGet<Options>("/collab/options?project=" + encodeURIComponent(ref)).then((o) => { if (live) { setHad(o); setName(o.project.name); setIntro(o.project.intro); } }, (e: unknown) => { if (live) setError(said(e)); });
    return () => { live = false; };
  }, [ref]);
  const count = Object.keys(tickets).length, linked = had?.linked;
  const nothing = !!linked && !count && !plans.length && !files.length;
  return (
    <Drawer open title={linked ? "给协作项目补充内容" : "分享为协作项目"} subtitle={linked ? linked.name : "会在协作项目里建一个独立的项目和文件夹"} onClose={onClose} footer={
      <Foot error={error}>
        <span className="agw-muted">{count} 个任务 · {plans.length} 个里程碑 · {files.length} 个文件</span>
        <Button variant="primary" type="button" disabled={busy || !had || !name.trim() || nothing} onClick={() => void send(() => apiSend("/collab/share", { project: ref, name, intro, tickets: Object.entries(tickets).map(([id, t]) => ({ id, ...t })), plans, files }))}>{busy ? "正在分享" : "分享"}</Button>
      </Foot>}>
      <div className="co-form">
        {!project && <Select label="公司项目" value={ref} onChange={(e) => setRef(e.target.value)}><option value="">请选择</option>{companies.map((c) => <option key={c.id} value={c.id}>{c.linked ? `${c.name}（已分享）` : c.name}</option>)}</Select>}
        {ref && !had && !error && <Loading label="正在读取项目" />}
        {had && (
          <>
            <p className="co-note">项目成员和他们的 AI 会看到你在这里选的内容。成本、审批、阻塞、内部备注、进展和已有成果不会带过去。</p>
            {!linked && <><Input label="对外的项目名称" maxLength={40} value={name} onChange={(e) => setName(e.target.value)} /><Textarea label="简介" rows={3} maxLength={300} value={intro} onChange={(e) => setIntro(e.target.value)} /></>}
            <fieldset><legend>工单，会变成可以领的任务</legend>
              {had.tickets.length === 0 ? <p className="agw-muted">这个项目还没有工单。</p> : had.tickets.map((t) => {
                const on = tickets[t.id];
                return (
                  <div key={t.id} className="co-pick">
                    <label><input type="checkbox" disabled={t.shared} checked={!!on} onChange={(e) => { const next = { ...tickets }; if (e.target.checked) next[t.id] = { title: t.title.slice(0, 120), brief: t.brief }; else delete next[t.id]; setTickets(next); }} /><span>{t.title}<small> {t.shared ? "已分享" : statusOf(TICKET_STATUS, t.status).label}</small></span></label>
                    {on && <div className="co-edit"><Input label="对外标题" maxLength={120} value={on.title} onChange={(e) => setTickets({ ...tickets, [t.id]: { ...on, title: e.target.value } })} /><Textarea label="对外说明，请删掉不该给外人看的" rows={5} maxLength={20000} value={on.brief} onChange={(e) => setTickets({ ...tickets, [t.id]: { ...on, brief: e.target.value } })} /></div>}
                  </div>
                );
              })}
            </fieldset>
            {had.plans.length > 0 && <fieldset><legend>里程碑，会变成计划</legend>{had.plans.map((m) => (
              <label key={m.id}><input type="checkbox" disabled={m.shared} checked={plans.includes(m.id)} onChange={(e) => setPlans(e.target.checked ? [...plans, m.id] : plans.filter((x) => x !== m.id))} /><span>{m.title}<small> {m.shared ? "已分享" : m.due}</small></span></label>
            ))}</fieldset>}
            <Files picked={files} onChange={setFiles} />
          </>
        )}
      </div>
    </Drawer>
  );
}

function Files({ picked, onChange }: { picked: string[]; onChange: (files: string[]) => void }) {
  const [dir, setDir] = useState<string | null>(null), [body, setBody] = useState<Folder | null>(null), [error, setError] = useState("");
  useEffect(() => {
    if (dir === null) return;
    let live = true;
    apiGet<Folder>("/collab/files?dir=" + encodeURIComponent(dir)).then((b) => { if (live) { setBody(b); setError(""); } }, (e: unknown) => { if (live) setError(said(e)); });
    return () => { live = false; };
  }, [dir]);
  const at = dir ? dir + "/" : "";
  return (
    <fieldset><legend>文件，会复制一份到协作项目的“资料”</legend>
      {picked.map((f) => <div key={f} className="co-row"><span className="co-path">{f}</span><Button size="xs" variant="ghost" type="button" aria-label={"不选 " + f} onClick={() => onChange(picked.filter((x) => x !== f))}>移除</Button></div>)}
      {dir === null ? <div><Button size="xs" variant="secondary" type="button" onClick={() => setDir("")}>从公司工作区选</Button></div> : (
        <div className="co-files">
          <div className="co-row"><span className="co-path">{dir || "公司工作区"}</span>{dir && <Button size="xs" variant="ghost" type="button" onClick={() => setDir(dir.split("/").slice(0, -1).join("/"))}>上一层</Button>}</div>
          {error && <p role="alert">{error}</p>}
          {body?.items.length === 0 && <p className="agw-muted">这里没有可以分享的文件。</p>}
          <ul>{body?.items.map((i) => (
            <li key={i.name}>{i.folder ? <button type="button" onClick={() => setDir(at + i.name)}>{i.name} /</button> : (
              <label><input type="checkbox" checked={picked.includes(at + i.name)} onChange={(e) => onChange(e.target.checked ? [...picked, at + i.name] : picked.filter((x) => x !== at + i.name))} /><span>{i.name}<small> {size(i.size)}</small></span></label>
            )}</li>
          ))}</ul>
        </div>
      )}
    </fieldset>
  );
}
