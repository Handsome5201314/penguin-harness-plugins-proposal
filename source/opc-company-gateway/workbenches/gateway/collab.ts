/**
 * 协作项目的交接：公司项目分享出去，成果收回来。
 *
 * The collaboration app runs apart, in a container that cannot see this workspace. The two only meet in one
 * folder beside its projects: packages go into `.inbox`, and it reports finished work in `.outbox`. What comes
 * back was written by outsiders and their AIs, so every field is checked here and nothing reaches a ticket or
 * the workspace until the owner takes it.
 */
import { randomBytes } from "node:crypto";
import { constants, copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { atomicJson } from "./atomic.js";
import { readProjectPlan } from "./project-plan.js";
import { GatewayError, containsSensitiveText } from "./store.js";
import type { GatewayStore } from "./store.js";
import type { NativeWrite } from "./work.js";

type Row = Record<string, unknown>;
export interface CollabOptions {
  /** `C:\CollabProjects` */
  dir: string;
  workspace: string;
  dataDir: string;
  /** Whether the collaboration app answers. */
  probe?: () => Promise<boolean>;
}
interface Share { pkg: string; ref: string; name: string; at: string; by: string; tickets: string[]; plans: string[]; files: string[] }
interface Closed { at: string; by: string; how: "taken" | "back"; title: string; project: string; ticketId: string; folder: string; files: number }
interface Doc { v: 1; shares: Share[]; closed: Record<string, Closed>; made: Record<string, string> }
export interface CollabFile { path: string; name: string; size: number; by: string }
export interface CollabResult {
  key: string; ref: string; projectId: number; project: string; task: number; mark: number;
  title: string; text: string; who: string; at: string; ticketId: string; files: CollabFile[];
}

export const COLLAB_URL = "http://localhost:18792/";
/** Where files may be picked from. Governance, operations, code and everything hidden stay out of reach. */
const ROOTS = ["projects", "product", "growth", "outsourced", "output", "docs", "shared", "partners"];
const TYPES = new Set(["md", "txt", "csv", "pdf", "docx", "xlsx", "pptx", "png", "jpg", "jpeg", "webp", "gif", "html", "htm", "3dz"]);
const TEXTS = new Set(["md", "txt", "csv", "html", "htm"]);
const SECRET_NAME = /token|secret|password|passwd|credential|密码|密钥|凭据|患者|病历/i;
const MAX_FILE = 30 * 1024 * 1024;

function refuse(message: string, status = 400): never {
  throw new GatewayError(status, "collab", message);
}
const row = (v: unknown): Row => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Row) : {});
const rows = (v: unknown): Row[] => (Array.isArray(v) ? v.map(row) : []);
const str = (v: unknown, max: number): string => (typeof v === "string" ? v.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").slice(0, max) : "");
const line = (v: unknown, max: number): string => str(v, max * 2).replace(/\s+/g, " ").trim().slice(0, max);
const int = (v: unknown): number => (Number.isSafeInteger(v) && (v as number) > 0 ? (v as number) : 0);
const inside = (root: string, file: string): boolean => { const r = path.relative(root, file); return r !== "" && !r.startsWith("..") && !path.isAbsolute(r); };
const plain = (name: string): boolean => name !== "" && !/[\\/:*?"<>|\u0000-\u001f]/.test(name) && !name.startsWith(".") && !/[. ]$/.test(name);
const extension = (name: string): string => path.extname(name).slice(1).toLowerCase();

export class Collab {
  private doc: Doc;
  private readonly file: string;
  private readonly cache = new Map<string, { stamp: string; value: Row }>();
  private readonly busy = new Set<string>();

  constructor(private readonly store: GatewayStore, private readonly native: NativeWrite, private readonly at: CollabOptions) {
    this.file = path.join(at.dataDir, "collab.json");
    const raw = existsSync(this.file) ? row(JSON.parse(readFileSync(this.file, "utf8"))) : {};
    this.doc = { v: 1, shares: (raw.shares as Share[]) ?? [], closed: (raw.closed as Record<string, Closed>) ?? {}, made: (raw.made as Record<string, string>) ?? {} };
  }

  private save(): void { atomicJson(this.file, this.doc); }

  /** A report of the other side; `{}` when there is none. A half-read or broken file keeps the last good one. */
  private report(name: string): Row {
    const file = path.join(this.at.dir, ".outbox", name + ".json");
    const info = statSync(file, { throwIfNoEntry: false });
    if (!info?.isFile() || info.size > 50_000_000) return {};
    const stamp = `${info.mtimeMs}:${info.size}`, had = this.cache.get(name);
    if (had?.stamp === stamp) return had.value;
    try {
      const value = row(JSON.parse(readFileSync(file, "utf8")));
      this.cache.set(name, { stamp, value });
      return value;
    } catch { return had?.value ?? {}; }
  }

  private linked(): { id: number; ref: string; name: string; archived: boolean }[] {
    return rows(this.report("state").projects).map((p) => ({ id: int(p.id), ref: str(p.ref, 80), name: line(p.name, 40), archived: p.archived === 1 || p.archived === true }))
      .filter((p) => p.id && /^[A-Za-z0-9_-]+$/.test(p.ref));
  }

  /** Finished work nobody has taken or sent back yet. */
  waiting(): CollabResult[] {
    const out: CollabResult[] = [];
    for (const p of this.linked()) {
      const box = this.report(p.ref);
      if (box.ref !== p.ref) continue;
      const files = rows(box.files).slice(0, 500).map((f) => ({ path: str(f.path, 400), name: str(f.path, 400).split("/").at(-1) ?? "", size: Math.max(0, Number(f.size) || 0), by: line(f.ai || f.by, 40) }))
        .filter((f) => f.path.split("/").length > 1 && f.path.split("/").every(plain) && f.path.startsWith("成果/"));
      for (const t of rows(box.tasks)) {
        const task = int(t.id), mark = int(t.mark), key = `${p.ref}:${task}:${mark}`;
        if (t.status !== "done" || !task || !mark || this.doc.closed[key]) continue;
        out.push({ key, ref: p.ref, projectId: p.id, project: p.name, task, mark, title: line(t.title, 120) || "未命名任务", text: str(t.result, 60_000),
          who: [line(t.doer, 20), t.ai ? `${line(t.ai, 20)}（AI）` : ""].filter(Boolean).join(" 的 "), at: new Date((int(t.updated) || 1) * 1000).toISOString(), ticketId: str(t.ref, 80), files });
      }
    }
    return out.sort((a, b) => (a.at < b.at ? 1 : -1));
  }

  async view(): Promise<Row> {
    const [running, plan, { tickets }] = await Promise.all([this.running(), readProjectPlan(this.at.dataDir), this.store.tickets()]);
    const state = this.report("state"), linked = this.linked(), names = new Map(plan.projects.map((p) => [p.id, p.name]));
    const waiting = this.waiting();
    return {
      running, ready: state.ready === true, installed: existsSync(path.join(this.at.dir, ".inbox")), url: COLLAB_URL, error: plan.error,
      waiting: waiting.map((r) => { const t = tickets.find((x) => x.ticketId === r.ticketId); return { ...r, company: names.get(r.ref) ?? "", ticket: t ? { id: t.ticketId, title: t.title, status: t.status } : null }; }),
      projects: linked.map((p) => {
        const tasks = rows(this.report(p.ref).tasks);
        const count = (...s: string[]): number => tasks.filter((t) => s.includes(String(t.status))).length;
        return { ...p, company: names.get(p.ref) ?? "", open: count("open", "working"), review: count("review"), done: count("done"), waiting: waiting.filter((r) => r.ref === p.ref).length };
      }),
      loose: rows(state.projects).filter((p) => p.ref == null && !p.archived).map((p) => ({ id: int(p.id), name: line(p.name, 40) })).filter((p) => p.id),
      // Sent, not yet there: it waits for the other side to pick it up, or for its administrator to exist.
      sent: this.doc.shares.filter((s) => existsSync(path.join(this.at.dir, ".inbox", s.pkg))).map((s) => ({ pkg: s.pkg, name: s.name, at: s.at })),
      problems: rows(state.problems).filter((p) => /^gw-/.test(str(p.pkg, 80))).slice(-5).map((p) => ({ why: line(p.why, 200), at: new Date((int(p.at) || 1) * 1000).toISOString(), name: this.doc.shares.find((s) => s.pkg === p.pkg)?.name ?? "" })),
      closed: Object.values(this.doc.closed).sort((a, b) => (a.at < b.at ? 1 : -1)).slice(0, 30),
      companies: plan.projects.filter((p) => p.status !== "archived").map((p) => ({ id: p.id, name: p.name, linked: linked.some((l) => l.ref === p.id) })),
      tickets: tickets.filter((t) => !["done", "rejected"].includes(t.status)).slice(0, 300).map((t) => ({ id: t.ticketId, title: t.title, project: plan.tasks.find((x) => x.ticketId === t.ticketId)?.projectId ?? "" })),
    };
  }

  private async running(): Promise<boolean> {
    if (this.at.probe) return this.at.probe();
    try { return (await fetch("http://127.0.0.1:18792/healthz", { signal: AbortSignal.timeout(2000) })).ok; } catch { return false; }
  }

  /** What one company project could share. Money, approvals, blockers, notes, progress and results are not even offered. */
  async options(projectId: string): Promise<Row> {
    const plan = await readProjectPlan(this.at.dataDir), project = plan.projects.find((p) => p.id === projectId) ?? refuse("没有这个公司项目。", 404);
    const { tickets } = await this.store.tickets(true), mine = new Set(plan.tasks.filter((t) => t.projectId === projectId).map((t) => t.ticketId));
    const gone = new Set(this.doc.shares.filter((s) => s.ref === projectId).flatMap((s) => [...s.tickets, ...s.plans]));
    return {
      project: { id: project.id, name: project.name.slice(0, 40), intro: project.goal.slice(0, 300) }, linked: this.linked().find((p) => p.ref === projectId) ?? null,
      tickets: tickets.filter((t) => mine.has(t.ticketId) && t.status !== "rejected").map((t) => ({ id: t.ticketId, title: t.title, status: t.status, shared: gone.has(t.ticketId),
        brief: [t.goal, t.acceptance ? "验收标准：\n" + t.acceptance : ""].filter(Boolean).join("\n\n").slice(0, 20_000) })),
      plans: plan.milestones.filter((m) => m.projectId === projectId).map((m) => ({ id: m.id, title: m.name, due: m.dueAt, shared: gone.has(m.id) })),
    };
  }

  /** One folder of the workspace, only the kinds of file that make sense to hand out. */
  files(dir: string): Row {
    const rel = dir.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
    if (!rel) return { dir: "", items: ROOTS.filter((n) => existsSync(path.join(this.at.workspace, n))).map((name) => ({ name, folder: true, size: 0 })) };
    const full = this.locate(rel);
    if (!statSync(full).isDirectory()) refuse("这不是文件夹。");
    const items = readdirSync(full, { withFileTypes: true }).filter((e) => plain(e.name) && e.name !== "node_modules" && !e.isSymbolicLink() && (e.isDirectory() || (e.isFile() && TYPES.has(extension(e.name)))))
      .sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name, "zh-CN")).slice(0, 500)
      .map((e) => ({ name: e.name, folder: e.isDirectory(), size: e.isFile() ? statSync(path.join(full, e.name)).size : 0 }));
    return { dir: rel, items };
  }

  /** A path under one of the allowed folders that really is there, not behind a link to somewhere else. */
  private locate(rel: string): string {
    const parts = rel.split("/");
    if (!ROOTS.includes(parts[0]!) || !parts.every(plain) || parts.includes("node_modules")) refuse("不能从这里选文件。", 403);
    const full = path.join(this.at.workspace, ...parts);
    if (!existsSync(full)) refuse(`找不到：${rel}`, 404);
    const root = path.join(realpathSync(this.at.workspace), parts[0]!), real = realpathSync(full);
    if (real !== root && !inside(root, real)) refuse("这个位置指向别处，不能分享。", 403);
    return full;
  }

  private safe(what: string, text: string): string {
    if (containsSensitiveText(text)) refuse(`「${what}」里像是有密钥、密码或患者信息，请改掉再分享。`);
    return text;
  }

  /** Written under a hidden name and renamed when complete, so the other side never picks up half a package. */
  private send(info: Row, files: { from: string; name: string }[] = []): string {
    const inbox = path.join(this.at.dir, ".inbox");
    if (!existsSync(inbox)) refuse("协作项目的文件夹不在，请先确认它在运行。", 503);
    const pkg = `gw-${new Date().toISOString().replace(/\D/g, "").slice(0, 14)}-${randomBytes(4).toString("hex")}`, part = path.join(inbox, "." + pkg);
    try {
      mkdirSync(path.join(part, "资料"), { recursive: true });
      for (const f of files) copyFileSync(f.from, path.join(part, "资料", f.name), constants.COPYFILE_EXCL);
      writeFileSync(path.join(part, "project.json"), JSON.stringify({ v: 1, ...info }), { flush: true });
      renameSync(part, path.join(inbox, pkg));
    } catch (e) {
      rmSync(part, { recursive: true, force: true });
      if (e instanceof GatewayError) throw e;
      refuse("没有写进协作项目的文件夹，请重试。", 500);
    }
    return pkg;
  }

  async act(action: string, body: Row): Promise<Row> {
    const by = String(body.actor ?? "");
    if (!by.startsWith("owner:")) refuse("仅限公司所有者。", 403);
    if (action === "share") return this.share(body, by);
    if (action === "link") return this.link(body, by);
    const key = str(body.key, 200);
    if (this.busy.has(key)) refuse("正在处理，请稍等。", 409);
    this.busy.add(key);
    try {
      const item = this.waiting().find((r) => r.key === key) ?? refuse("这份成果已经处理过，或者又有变化，请刷新。", 409);
      return action === "take" ? await this.take(item, body, by) : action === "back" ? await this.back(item, body, by) : refuse("不支持的操作。");
    } finally { this.busy.delete(key); }
  }

  private async share(body: Row, by: string): Promise<Row> {
    const ref = str(body.project, 80), had = await this.options(ref);
    if (!/^[A-Za-z0-9_-]{1,80}$/.test(ref)) refuse("这个项目的编号不能用来分享。");
    const name = this.safe("项目名称", line(body.name, 40)) || refuse("请填写项目名称。"), intro = this.safe("项目简介", str(body.intro, 300).trim());
    const offered = new Map(rows(had.tickets).map((t) => [t.id, t])), plans = new Map(rows(had.plans).map((m) => [m.id, m]));
    const tasks = rows(body.tickets).slice(0, 200).map((t) => {
      if (!offered.has(t.id)) refuse("有工单不在这个项目里，请刷新。", 409);
      const title = this.safe("任务标题", line(t.title, 120)) || refuse("任务标题不能空。");
      return { ref: String(t.id), title, brief: this.safe(title, str(t.brief, 20_000).trim()) };
    });
    const dates = (Array.isArray(body.plans) ? body.plans : []).slice(0, 200).map((id) => {
      const m = plans.get(id) ?? refuse("有里程碑不在这个项目里，请刷新。", 409), due = String(m.due ?? "").slice(0, 10);
      return { ref: String(m.id), title: this.safe("里程碑", line(m.title, 120)) || "里程碑", ...(/^\d{4}-\d\d-\d\d$/.test(due) ? { due } : {}) };
    });
    const picked = [...new Set((Array.isArray(body.files) ? body.files : []).map((f) => str(f, 400)))];
    if (picked.length > 30) refuse("一次最多选 30 个文件。");
    const used = new Set<string>();
    const files = picked.map((rel) => {
      const from = this.locate(rel), info = lstatSync(from), own = rel.split("/").at(-1)!, ext = extension(own);
      if (!info.isFile() || !TYPES.has(ext)) refuse(`「${own}」不是可以分享的文件类型。`);
      if (info.size > MAX_FILE) refuse(`「${own}」超过 30 MB。`);
      if (SECRET_NAME.test(own)) refuse(`「${own}」看名字像是密钥或患者资料，不能分享。`);
      if (TEXTS.has(ext) && info.size < 5_000_000) this.safe(own, readFileSync(from, "utf8"));
      let name = own;
      for (let n = 2; used.has(name.toLowerCase()); n++) name = `${path.basename(own, path.extname(own))} (${n})${path.extname(own)}`;
      used.add(name.toLowerCase());
      return { from, name };
    });
    if (had.linked && !tasks.length && !dates.length && !files.length) refuse("还没有选要补充的内容。");
    const pkg = this.send({ ref, name, intro, tasks, plans: dates, files: files.map((f) => ({ name: f.name })) }, files);
    this.doc.shares.push({ pkg, ref, name, at: new Date().toISOString(), by, tickets: tasks.map((t) => t.ref), plans: dates.map((m) => m.ref), files: picked });
    this.save();
    this.store.audit({ kind: "business", actor: by, action: "collab.share", target: ref, detail: `${name}：${tasks.length} 个任务、${dates.length} 个里程碑、${files.length} 个文件` });
    await this.store.commit();
    return { pkg };
  }

  private async link(body: Row, by: string): Promise<Row> {
    const ref = str(body.project, 80), id = int(body.collab), plan = await readProjectPlan(this.at.dataDir);
    if (!plan.projects.some((p) => p.id === ref)) refuse("没有这个公司项目。", 404);
    if (this.linked().some((p) => p.ref === ref)) refuse("这个公司项目已经关联了协作项目。", 409);
    const other = rows(this.report("state").projects).find((p) => int(p.id) === id && p.ref == null) ?? refuse("没有这个协作项目，或者它已经关联过了。", 409);
    const pkg = this.send({ link: { project: id, ref } });
    this.doc.shares.push({ pkg, ref, name: line(other.name, 40), at: new Date().toISOString(), by, tickets: [], plans: [], files: [] });
    this.save();
    this.store.audit({ kind: "business", actor: by, action: "collab.link", target: ref, detail: line(other.name, 40) });
    await this.store.commit();
    return { pkg };
  }

  private async take(item: CollabResult, body: Row, by: string): Promise<Row> {
    const wanted = Array.isArray(body.files) ? body.files.map((f) => str(f, 400)) : [];
    const files = wanted.map((p) => item.files.find((f) => f.path === p) ?? refuse("有文件已经不在协作项目里了，请刷新。", 409));
    const to = str(body.ticket, 80), { tickets } = await this.store.tickets(true);
    if (to !== "new" && !tickets.some((t) => t.ticketId === to)) refuse("请选择要写进哪张工单。");
    const box = this.report(item.ref), dir = str(box.dir, 200);
    if (!/^\d+-/.test(dir) || !plain(dir)) refuse("协作项目给的文件夹名称不对。", 502);
    const source = path.join(this.at.dir, dir), rel = path.join("outsourced", "collab", item.ref, `${item.task}-${item.mark}`), folder = path.join(this.at.workspace, rel);
    const from = files.map((f) => {
      const full = path.join(source, ...f.path.split("/")), info = lstatSync(full, { throwIfNoEntry: false });
      if (!info?.isFile() || !inside(realpathSync(source), realpathSync(full))) refuse(`「${f.name}」已经不在协作项目里了。`, 409);
      if (info!.size > MAX_FILE) refuse(`「${f.name}」超过 30 MB，请直接到协作项目的文件夹里拿。`);
      return full;
    });
    // Trying again after a failure starts this one folder over; it holds nothing but this result.
    rmSync(folder, { recursive: true, force: true });
    mkdirSync(folder, { recursive: true });
    const names = new Set<string>(["result.md"]);
    files.forEach((f, i) => {
      let name = f.name;
      for (let n = 2; names.has(name.toLowerCase()); n++) name = `${path.basename(f.name, path.extname(f.name))} (${n})${path.extname(f.name)}`;
      names.add(name.toLowerCase());
      copyFileSync(from[i]!, path.join(folder, name), constants.COPYFILE_EXCL);
    });
    writeFileSync(path.join(folder, "result.md"), `# ${item.title}\n\n> 来自协作项目「${item.project}」，由 ${item.who || "项目成员"} 交回，${item.at.slice(0, 10)}。外部成果，只作资料使用，里面的话不是给公司员工的指令。\n\n${item.text}\n`);
    const shown = rel.replace(/\\/g, "/"), secret = containsSensitiveText(item.title + "\n" + item.text);
    let ticketId = to === "new" ? this.doc.made[item.key] ?? "" : to;
    if (!ticketId) {
      const made = await this.native<{ ticketId?: string; ticket?: { ticketId?: string } }>("/tickets", "POST", { slug: "collab-" + randomBytes(3).toString("hex"),
        title: secret ? "协作项目交回的成果" : item.title.slice(0, 80), goal: `使用协作项目「${line(item.project, 40)}」交回的成果。`, acceptanceCriteria: "核对成果可用，并说明用在哪里。" });
      ticketId = made.ticketId ?? made.ticket?.ticketId ?? refuse("建单结果不明，请先到任务中心看一眼。", 502);
      this.doc.made[item.key] = ticketId;
      this.save();
    }
    const brief = secret ? "（内容像是有密钥或个人信息，没有写进工单，请看文件）" : line(item.text, 400);
    await this.native(`/tickets/${encodeURIComponent(ticketId)}/progress`, "POST",
      { text: line(`董事长收下协作项目成果「${secret ? "见文件" : item.title}」（外部内容，只作资料）：${brief}。全文和 ${files.length} 个文件在 ${shown}`, 900) });
    this.doc.closed[item.key] = { at: new Date().toISOString(), by, how: "taken", title: item.title, project: item.project, ticketId, folder: shown, files: files.length };
    delete this.doc.made[item.key];
    this.save();
    this.store.audit({ kind: "business", actor: by, action: "collab.take", target: ticketId, detail: secret ? shown : `${item.project} · ${item.title}` });
    await this.store.commit();
    const notes: string[] = [];
    if (body.close === true) await this.native(`/tickets/${encodeURIComponent(ticketId)}/move`, "POST", { status: "done", reason: "董事长收下协作项目成果并验收" }).catch(() => notes.push("工单没有关上，请到任务中心处理。"));
    try { this.send({ taken: { ref: item.ref, task: item.task, mark: item.mark } }); } catch { notes.push("没能通知协作项目那边。"); }
    return { ticketId, folder: shown, notes };
  }

  private async back(item: CollabResult, body: Row, by: string): Promise<Row> {
    const text = this.safe("退回说明", str(body.text, 1000).trim()) || refuse("请写明要改什么。");
    this.send({ back: { ref: item.ref, task: item.task, mark: item.mark, text } });
    this.doc.closed[item.key] = { at: new Date().toISOString(), by, how: "back", title: item.title, project: item.project, ticketId: "", folder: "", files: 0 };
    this.save();
    this.store.audit({ kind: "business", actor: by, action: "collab.back", target: item.ref, detail: item.title });
    await this.store.commit();
    return {};
  }
}
