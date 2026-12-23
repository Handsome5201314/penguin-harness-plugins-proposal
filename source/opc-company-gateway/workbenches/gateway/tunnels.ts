/**
 * The company's own way out: SSH tunnels that bring a few local pages to the company's web server.
 * They start with the company service, reconnect by themselves and stop with it; no Windows task is involved.
 *
 * What may be published is fixed here (one local port per tunnel) and not in the configuration file, so nobody
 * can point a tunnel at the console by editing a file. Each has its own key, which the server accepts for that
 * one port only and never for a login.
 */
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { connect } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import { SHOW_PORT } from "./public-show.js";

export type TunnelId = "show" | "personal" | "ward03" | "octop";
interface Spec {
  id: TunnelId; local: number; key: string; address: string;
  /** The owner's switch in the settings. */
  setting: "showcasePublic" | "personalPublic" | "ward03Public" | "octopPublic";
  /** A small local web server that has to run for this page: a Python script in the company folder. */
  serve?: { script: string; args: string[] };
}
export const TUNNELS: readonly Spec[] = [
  { id: "show", local: SHOW_PORT, key: "office-show", address: "https://office.example.com/", setting: "showcasePublic" },
  { id: "personal", local: 17369, key: "personal-entry", address: "https://company.example.com/personal/", setting: "personalPublic" },
  { id: "ward03", local: 8737, key: "ward03-game", address: "https://ward03.example.com/?shift=1", setting: "ward03Public",
    serve: { script: "projects/01-projects/medstaff-no-more-tolerance-game/scripts/ward03/serve_web.py", args: ["--port", "8737"] } },
  // Octop runs in its own Docker container, asks for a login itself, and its server keeps setup and internal pages closed.
  { id: "octop", local: 18089, key: "octop-public", address: "https://octop.example.com/", setting: "octopPublic" },
];
export interface TunnelView { id: TunnelId; address: string; state: "off" | "connecting" | "online" | "waiting"; since: string | null; note: string | null }
interface Config { host: string; port: number; user: string; remote: Partial<Record<TunnelId, number>> }
interface Run { child: ChildProcess | null; online: boolean; since: number; fails: number; next: number; tail: string; note: string | null; server: ChildProcess | null; served: boolean }

const isPort = (n: unknown): n is number => Number.isInteger(n) && (n as number) > 1023 && (n as number) < 65536;
/** Nothing that ssh could take for an option or a command gets through. */
export function readTunnels(file: string): Config | null {
  try {
    const c = JSON.parse(readFileSync(file, "utf8")) as Partial<Config>;
    if (typeof c.host !== "string" || !/^[a-z0-9][a-z0-9.-]{0,120}$/i.test(c.host)) return null;
    if (typeof c.user !== "string" || !/^[a-z][a-z0-9-]{0,30}$/.test(c.user) || c.user === "root") return null;
    if (!c.remote || typeof c.remote !== "object" || !Object.values(c.remote).every(isPort)) return null;
    return { host: c.host, user: c.user, port: c.port === undefined ? 22 : isPort(c.port) || c.port === 22 ? c.port : NaN, remote: c.remote };
  } catch { return null; }
}
function reason(text: string): string {
  const said = text.split(/\r?\n/).filter((line) => !/^debug\d:/.test(line)).join("\n");
  if (/host key/i.test(said)) return "服务器身份核对不上，请检查";
  if (/permission denied|bad permissions|no such identity/i.test(said)) return "服务器没有接受钥匙，请检查";
  if (/forwarding failed/i.test(said)) return "上一条通道还没释放，稍后自动重试";
  if (/timed out|unreachable|resolve|refused|reset/i.test(said)) return "连不上服务器，稍后自动重试";
  return "连接断开，稍后自动重试";
}

export interface TunnelsOptions {
  config: string;
  /** The company folder. */
  root: string;
  want: (id: TunnelId) => boolean;
  log: (message: string) => void;
  keys?: string;
  spawnImpl?: typeof spawn;
  /** Ends tunnels that a crashed company service left behind. */
  clear?: () => Promise<void>;
  now?: () => number;
  /** Does anything answer on this local port? */
  answers?: (port: number) => Promise<boolean>;
}
export class Tunnels {
  private readonly runs = new Map<TunnelId, Run>(TUNNELS.map((t) => [t.id, { child: null, online: false, since: 0, fails: 0, next: 0, tail: "", note: null, server: null, served: true }]));
  private readonly keys: string;
  private readonly now: () => number;
  private cleared: Promise<void> | null = null;
  private closed = false;
  private busy = false;

  constructor(private readonly o: TunnelsOptions) {
    this.keys = o.keys ?? join(homedir(), ".ssh", "opc-company");
    this.now = o.now ?? Date.now;
  }

  list(): TunnelView[] {
    return TUNNELS.map((t) => {
      const run = this.runs.get(t.id)!;
      const state = run.child ? (run.online && run.served ? "online" : "connecting") : this.o.want(t.id) ? "waiting" : "off";
      return { id: t.id, address: t.address, state, since: state === "online" ? new Date(run.since).toISOString() : null, note: run.served ? (state === "waiting" ? run.note : null) : "本机程序还没启动，稍后自动重试" };
    });
  }

  /** Brings the tunnels in line with the owner's switches; called every few seconds. */
  async sync(): Promise<void> {
    if (this.closed || this.busy) return;
    this.busy = true;
    try { await this.check(); } finally { this.busy = false; }
  }
  private async check(): Promise<void> {
    this.cleared ??= (this.o.clear ?? (() => clearLeftovers(this.keys, this.o.root)))().catch(() => undefined);
    await this.cleared;
    if (this.closed) return;
    const config = readTunnels(this.o.config);
    for (const spec of TUNNELS) {
      const run = this.runs.get(spec.id)!;
      if (!this.o.want(spec.id)) { this.end(run); run.served = true; run.fails = 0; run.next = 0; run.note = null; }
      else {
        if (spec.serve) await this.serve(spec, run);
        if (this.closed || run.child || this.now() < run.next || !this.o.want(spec.id)) continue;
        if (!config?.port || !config.remote[spec.id]) run.note = "缺少配置 ops/company-tunnels/tunnels.json";
        else if (!existsSync(join(this.keys, spec.key))) run.note = "这台电脑上没有通道的钥匙";
        else this.begin(spec, run, config);
      }
    }
  }
  stop(): void { this.closed = true; for (const run of this.runs.values()) this.end(run); }

  private end(run: Run): void { const child = run.child; run.child = null; run.online = false; child?.kill(); const server = run.server; run.server = null; server?.kill(); }

  /** Starts the page's own web server unless one answers already. */
  private async serve(spec: Spec, run: Run): Promise<void> {
    const answers = this.o.answers ?? listening;
    run.served = await answers(spec.local);
    if (run.served || run.server || this.closed || !this.o.want(spec.id)) return;
    const script = join(this.o.root, spec.serve!.script), e = process.env;
    if (!existsSync(script)) return;
    // It serves strangers, so it gets none of the company service's own variables.
    const server = (this.o.spawnImpl ?? spawn)("python", [script, ...spec.serve!.args], { windowsHide: true, stdio: "ignore", cwd: this.o.root,
      env: { SystemRoot: e.SystemRoot, Path: e.Path ?? e.PATH, TEMP: e.TEMP, TMP: e.TMP, PYTHONDONTWRITEBYTECODE: "1" } });
    run.server = server;
    const gone = (): void => { if (run.server === server) { run.server = null; run.served = false; this.o.log(`本机程序已停止：${spec.address}`); } };
    server.on("error", gone);
    server.on("close", gone);
    for (let i = 0; i < 20 && run.server === server && !(run.served = await answers(spec.local)); i++) await new Promise((r) => setTimeout(r, 250));
  }

  private begin(spec: Spec, run: Run, c: Config): void {
    const slash = (p: string): string => p.replace(/\\/g, "/");
    const child = (this.o.spawnImpl ?? spawn)(join(process.env.SystemRoot ?? "C:\\Windows", "System32", "OpenSSH", "ssh.exe"), [
      "-v", "-N", "-T", "-F", "none", "-o", "BatchMode=yes", "-o", "IdentitiesOnly=yes", "-o", "StrictHostKeyChecking=yes",
      "-o", `UserKnownHostsFile=${slash(join(this.keys, "known_hosts"))}`, "-o", "ExitOnForwardFailure=yes", "-o", "ConnectTimeout=8",
      "-o", "ServerAliveInterval=20", "-o", "ServerAliveCountMax=3", "-i", slash(join(this.keys, spec.key)), "-p", String(c.port),
      "-R", `127.0.0.1:${c.remote[spec.id]}:127.0.0.1:${spec.local}`, `${c.user}@${c.host}`,
    // Windows' ssh ends at once without this variable, and not every parent passes it on.
    ], { windowsHide: true, stdio: ["ignore", "ignore", "pipe"], env: { ...process.env, ProgramData: process.env.ProgramData ?? "C:\\ProgramData" } });
    Object.assign(run, { child, online: false, since: this.now(), tail: "" });
    child.stderr?.setEncoding("utf8");
    child.stderr?.on("data", (text: string) => {
      run.tail = (run.tail + text).slice(-4000);
      if (run.child !== child || run.online || !/remote forward success/.test(run.tail)) return;
      run.online = true; run.since = this.now(); run.note = null;
      this.o.log(`公网通道已连上：${spec.address}`);
    });
    let over = false;
    const gone = (): void => {
      if (over) return;
      over = true;
      if (run.child !== child) return; // we ended it ourselves
      const lasted = run.online && this.now() - run.since > 60_000;
      if (run.online || !run.fails) this.o.log(`公网通道断开：${spec.address}`);
      run.fails = lasted ? 1 : run.fails + 1;
      run.next = this.now() + Math.min(60_000, 2500 * 2 ** run.fails);
      run.note = reason(run.tail); run.child = null; run.online = false;
    };
    child.on("error", gone);
    child.on("close", gone);
  }
}

function listening(port: number): Promise<boolean> {
  return new Promise((done) => {
    const socket = connect({ host: "127.0.0.1", port, timeout: 1000 });
    const end = (yes: boolean): void => { socket.destroy(); done(yes); };
    socket.on("connect", () => end(true)).on("error", () => end(false)).on("timeout", () => end(false));
  });
}

/** Only programs that carry one of the company's own tunnel keys, or serve one of these pages for us, are ended. */
function clearLeftovers(keys: string, root: string): Promise<void> {
  if (process.platform !== "win32") return Promise.resolve();
  const has = (text: string): string => `$c.Contains('${text.replace(/'/g, "''")}')`;
  const mine = TUNNELS.flatMap((t) => [has(join(keys, t.key).replace(/\\/g, "/")), ...(t.serve ? [has(join(root, t.serve.script))] : [])]).join(" -or ");
  const script = `Get-CimInstance Win32_Process -Filter "Name='ssh.exe' OR Name='python.exe'" | ForEach-Object { $c = [string]$_.CommandLine; if (${mine}) { Stop-Process -Id $_.ProcessId -Force } }`;
  return new Promise((done) => execFile(join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
    ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")], { windowsHide: true, timeout: 15_000 }, () => done()));
}
