/**
 * The owner's personal website and its backend. Both run on their own server; the company looks after them from here:
 * is it up, does the backend still ask for a login, what waits for review, and one copy of its database a day.
 *
 * The key used here can start four read-only commands on that server and nothing else. Copies hold visitors' messages,
 * so they are kept outside the company folder, where no agent can read them. Nothing here ever deletes a copy.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const SITE = "https://xiaozhiserver.cloud/", SITE_ADMIN = SITE + "opc-cockpit/";
const LOOK = 5 * 60_000, DAY = 24 * 3600_000, RETRY = 30 * 60_000, MAX = 256 * 1024 * 1024;
const COPY = /^opc_os-(\d{4})(\d\d)(\d\d)-(\d\d)(\d\d)(\d\d)Z\.dump$/;

export interface SiteView {
  address: string; admin: string;
  site: "unknown" | "up" | "down";
  /** `open` means that the backend answered without a login, which must never happen. */
  backend: "unknown" | "up" | "down" | "open";
  checkedAt: string | null; downSince: string | null;
  /** What waits for the owner's review; null while it cannot be read. */
  waiting: { messages: number; updates: number; oldest: string | null } | null;
  backup: { at: string | null; copies: number; note: string | null };
  note: string | null;
}
interface Config { host: string; user: string }
export function readSite(file: string): Config | null {
  try {
    const c = JSON.parse(readFileSync(file, "utf8")) as Partial<Config>;
    if (typeof c.host !== "string" || !/^[a-z0-9][a-z0-9.-]{0,120}$/i.test(c.host)) return null;
    if (typeof c.user !== "string" || !/^[a-z][a-z0-9-]{0,30}$/.test(c.user) || c.user === "root") return null;
    return { host: c.host, user: c.user };
  } catch { return null; }
}

export interface SiteOptions {
  config: string;
  log: (message: string) => void;
  keys?: string;
  /** Where the copies go. */
  copies?: string;
  spawnImpl?: typeof spawn;
  fetchImpl?: typeof fetch;
  now?: () => number;
}
export class PersonalSite {
  private readonly keys: string;
  private readonly copies: string;
  private readonly now: () => number;
  private readonly running = new Set<ChildProcess>();
  private closed = false;
  private busy = false;
  private nextLook = 0;
  private nextCopy = 0;
  private misses = 0;
  private state: Omit<SiteView, "address" | "admin" | "backup"> = { site: "unknown", backend: "unknown", checkedAt: null, downSince: null, waiting: null, note: null };
  private copyNote: string | null = null;
  private kept: { at: number; copies: number } | null = null;

  constructor(private readonly o: SiteOptions) {
    this.keys = o.keys ?? join(homedir(), ".ssh", "opc-company");
    this.copies = o.copies ?? join(homedir(), ".penguin", "opc-backups", "personal-site");
    this.now = o.now ?? Date.now;
  }

  view(): SiteView {
    const { at, copies } = this.last();
    return { address: SITE, admin: SITE_ADMIN, ...this.state, backup: { at: at ? new Date(at).toISOString() : null, copies, note: this.copyNote } };
  }
  stop(): void { this.closed = true; for (const child of this.running) child.kill(); }

  /** Called every few seconds; looks every five minutes and copies once a day. */
  async sync(): Promise<void> {
    if (this.closed || this.busy) return;
    this.busy = true;
    try {
      if (this.now() >= this.nextLook) { this.nextLook = this.now() + LOOK; await this.look(); }
      if (!this.closed && this.now() >= this.nextCopy && this.now() - this.last().at >= DAY) { this.nextCopy = this.now() + RETRY; await this.copy(); }
    } finally { this.busy = false; }
  }

  private async look(): Promise<void> {
    const [home, session, counts] = await Promise.all([
      this.get(SITE).then((r) => r.status === 200 && r.text.includes('id="app"'), () => false),
      this.get(SITE + "v1/auth/session").then((r): SiteView["backend"] => r.status === 401 ? "up" : r.status === 200 ? "open" : "down", (): SiteView["backend"] => "down"),
      this.ask("status").then((r) => readCounts(r.out.toString("utf8")), (e: unknown) => (e as Error).message),
    ]);
    if (this.closed) return;
    // One missed look is often only this computer's own network; the owner hears about the second.
    const bad = !home || session === "down";
    this.misses = bad ? this.misses + 1 : 0;
    const at = new Date(this.now()).toISOString(), before = this.state;
    const sure = !bad || this.misses > 1;
    this.state = {
      site: home ? "up" : sure ? "down" : before.site, backend: session !== "down" ? session : sure ? "down" : before.backend,
      checkedAt: at, downSince: bad ? (sure ? before.downSince ?? at : null) : null,
      waiting: typeof counts === "string" ? null : counts, note: typeof counts === "string" ? counts : null,
    };
    if (!before.downSince !== !this.state.downSince) this.o.log(this.state.downSince ? "个人网站或后台打不开" : "个人网站和后台已恢复");
  }
  private async get(url: string): Promise<{ status: number; text: string }> {
    const r = await (this.o.fetchImpl ?? fetch)(url, { redirect: "error", signal: AbortSignal.timeout(10_000), headers: { "cache-control": "no-cache" } });
    return { status: r.status, text: (await r.text()).slice(0, 20_000) };
  }

  private async copy(): Promise<void> {
    try {
      const { out, err } = await this.ask("db");
      const said = /sha256 ([0-9a-f]{64}) (\d+)/.exec(err);
      if (!said || out.length !== Number(said[2]) || out.subarray(0, 5).toString("latin1") !== "PGDMP" || createHash("sha256").update(out).digest("hex") !== said[1]) throw Error("备份内容不完整");
      mkdirSync(this.copies, { recursive: true });
      const at = Math.floor(this.now() / 1000) * 1000, name = "opc_os-" + new Date(at).toISOString().slice(0, 19).replace(/[-:]/g, "").replace("T", "-") + "Z.dump";
      writeFileSync(join(this.copies, name + ".part"), out);
      renameSync(join(this.copies, name + ".part"), join(this.copies, name));
      this.kept = null; this.copyNote = null;
      this.o.log(`个人网站后台数据库已备份：${name}`);
    } catch (e) {
      if (this.closed) return;
      if (!this.copyNote) this.o.log("个人网站后台数据库备份失败");
      this.copyNote = `${(e as Error).message}，半小时后重试`;
    }
  }
  /** The files on disk are the record, so a restart neither forgets nor repeats a copy. */
  private last(): { at: number; copies: number } {
    if (this.kept) return this.kept;
    let at = 0, copies = 0;
    if (existsSync(this.copies)) for (const name of readdirSync(this.copies)) {
      const m = COPY.exec(name);
      if (!m || !statSync(join(this.copies, name)).size) continue;
      copies++; at = Math.max(at, Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!, +m[4]!, +m[5]!, +m[6]!));
    }
    return this.kept = { at, copies };
  }

  private ask(command: "status" | "db"): Promise<{ out: Buffer; err: string }> {
    const c = readSite(this.o.config), key = join(this.keys, "personal-site"), slash = (p: string): string => p.replace(/\\/g, "/");
    if (!c) return Promise.reject(Error("缺少配置 ops/personal-site/server.json"));
    if (!existsSync(key)) return Promise.reject(Error("这台电脑上没有网站服务器的钥匙"));
    return new Promise((done, fail) => {
      const child = (this.o.spawnImpl ?? spawn)(join(process.env.SystemRoot ?? "C:\\Windows", "System32", "OpenSSH", "ssh.exe"), [
        "-T", "-F", "none", "-o", "BatchMode=yes", "-o", "IdentitiesOnly=yes", "-o", "StrictHostKeyChecking=yes",
        "-o", `UserKnownHostsFile=${slash(join(this.keys, "known_hosts.personal-site"))}`, "-o", "ConnectTimeout=10",
        "-o", "ServerAliveInterval=15", "-o", "ServerAliveCountMax=2", "-i", slash(key), `${c.user}@${c.host}`, command,
      ], { windowsHide: true, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, ProgramData: process.env.ProgramData ?? "C:\\ProgramData" } });
      const parts: Buffer[] = []; let size = 0, err = "";
      const timer = setTimeout(() => child.kill(), command === "db" ? 180_000 : 40_000);
      this.running.add(child);
      child.stdout?.on("data", (b: Buffer) => { size += b.length; if (size > MAX) child.kill(); else parts.push(b); });
      child.stderr?.on("data", (b: Buffer) => { err = (err + b.toString("utf8")).slice(-4000); });
      const end = (code: number | null): void => {
        clearTimeout(timer); this.running.delete(child);
        if (code === 0) done({ out: Buffer.concat(parts), err });
        else fail(Error(/host key/i.test(err) ? "网站服务器身份核对不上，请检查" : /permission denied/i.test(err) ? "网站服务器没有接受钥匙，请检查" : "连不上网站服务器"));
      };
      child.on("error", () => end(-1));
      child.on("close", end);
    });
  }
}

function readCounts(text: string): SiteView["waiting"] | string {
  try {
    const v = JSON.parse(text) as { messages?: unknown; updates?: unknown; oldest?: unknown }, n = (x: unknown): x is number => Number.isInteger(x) && (x as number) >= 0;
    if (n(v.messages) && n(v.updates)) return { messages: v.messages, updates: v.updates, oldest: typeof v.oldest === "string" && !Number.isNaN(Date.parse(v.oldest)) ? v.oldest : null };
  } catch { /* said below */ }
  return "待审数量读不出来";
}
