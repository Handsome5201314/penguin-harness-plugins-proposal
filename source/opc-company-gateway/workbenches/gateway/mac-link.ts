/**
 * What the "远程 Mac 链接" plugin has recorded, read only: when the Mac last did something, what kind
 * of thing it was, and which operations wait for the owner. Commands, file contents, the token and the
 * keys that lie in the same folder are never read out. Nothing can be approved from here: the owner's
 * click goes from the page straight to that plugin, which checks the administrator itself.
 */
import { closeSync, existsSync, fstatSync, openSync, readFileSync, readSync, readdirSync } from "node:fs";
import path from "node:path";

export interface MacApproval { id: string; summary: string; risk: string; at: string }
export interface MacActivity {
  /** The Mac's last call of any kind, also one that only waits for a result. */
  last: string | null;
  running: boolean;
  /** Operations in the last ten minutes, without the calls that only ask for a result. */
  count: number;
  doing: string;
  recent: { at: string; text: string }[];
  approvals: MacApproval[];
}

export const MAC_LIVE_MS = 3 * 60_000;
const TAIL = 256 * 1024, CACHE_MS = 2000;
const LABEL: Record<string, string> = {
  run_command: "运行命令", fs_read: "读取文件", fs_write: "写入文件", fs_edit: "修改文件", fs_list: "查看目录", fs_search: "搜索文件",
  penguin_apps: "管理应用", penguin_agents: "查看或调用员工", penguin_tasks: "查看或处理任务", command_stop: "停止命令",
  "admin.approve": "你批准了一项操作", "admin.reject": "你拒绝了一项操作",
};
/** These only ask how something else is going. */
const POLLS = new Set(["command_output", "command_list"]);
interface Op { ts: string; tool: string; ok?: boolean }

export class MacLink {
  private cache: { at: number; value: MacActivity | null } | null = null;
  /** Approvals already decided never change again. */
  private readonly decided = new Set<string>();

  constructor(private readonly dir: string) {}

  /** null when the plugin was never used here; throws when its records cannot be read. */
  read(): MacActivity | null {
    if (!this.cache || Date.now() - this.cache.at > CACHE_MS) this.cache = { at: Date.now(), value: this.load() };
    return this.cache.value;
  }

  private load(): MacActivity | null {
    const file = path.join(this.dir, "ops.jsonl");
    if (!existsSync(file)) return null;
    const now = Date.now(), ops = this.tail(file);
    const own = ops.filter((o) => !o.tool.startsWith("admin."));
    const real = own.filter((o) => !POLLS.has(o.tool));
    const recent: MacActivity["recent"] = [];
    let previous = "", times = 0;
    // Ten reads in a row are one line, not ten.
    for (const o of ops.filter((x) => !POLLS.has(x.tool)).reverse()) {
      const text = (LABEL[o.tool] ?? "其他操作") + (o.ok === false ? "（没有成功）" : "");
      if (text === previous) { times += 1; recent.at(-1)!.text = `${text} × ${times}`; continue; }
      if (recent.length === 8) break;
      previous = text; times = 1;
      recent.push({ at: o.ts, text });
    }
    return {
      last: own.at(-1)?.ts ?? null, running: this.running(now),
      count: real.filter((o) => now - Date.parse(o.ts) < 10 * 60_000).length,
      doing: LABEL[real.at(-1)?.tool ?? ""] ?? "其他操作", recent, approvals: this.approvals(),
    };
  }

  private tail(file: string): Op[] {
    const fd = openSync(file, "r");
    let text: string, cut: boolean;
    try {
      const size = fstatSync(fd).size, start = Math.max(0, size - TAIL), buffer = Buffer.alloc(size - start);
      readSync(fd, buffer, 0, buffer.length, start);
      text = buffer.toString("utf8");
      cut = start > 0;
    } finally {
      closeSync(fd);
    }
    const out: Op[] = [];
    for (const line of text.split("\n").slice(cut ? 1 : 0)) {
      try {
        const o = JSON.parse(line) as Op;
        if (typeof o.tool === "string" && Number.isFinite(Date.parse(o.ts))) out.push({ ts: o.ts, tool: o.tool, ok: o.ok });
      } catch { /* the line being written right now */ }
    }
    return out;
  }

  private approvals(): MacApproval[] {
    const dir = path.join(this.dir, "approvals");
    if (!existsSync(dir)) return [];
    const out: MacApproval[] = [];
    for (const name of readdirSync(dir)) {
      if (!/^ap-[A-Za-z0-9-]{1,80}\.json$/.test(name) || this.decided.has(name)) continue;
      const a = JSON.parse(readFileSync(path.join(dir, name), "utf8")) as Record<string, unknown>;
      if (a.status !== "pending") { this.decided.add(name); continue; }
      out.push({ id: name.slice(0, -5), summary: String(a.summary ?? ""), risk: String(a.risk ?? ""), at: String(a.createdAt ?? "") });
    }
    return out.sort((a, b) => (a.at < b.at ? 1 : -1));
  }

  /** Job folders are named by time, so the newest few are enough. A job past its own time limit is not running. */
  private running(now: number): boolean {
    const dir = path.join(this.dir, "jobs");
    if (!existsSync(dir)) return false;
    return readdirSync(dir).filter((n) => n.startsWith("t-")).sort().slice(-12).some((name) => {
      try {
        const m = JSON.parse(readFileSync(path.join(dir, name, "meta.json"), "utf8")) as { status?: string; createdAt?: string; timeoutSeconds?: number };
        const from = (m as { startedAt?: string }).startedAt ?? m.createdAt ?? "";
        return (m.status === "running" || m.status === "queued") && now - Date.parse(from) < ((m.timeoutSeconds ?? 0) + 60) * 1000;
      } catch {
        return false;
      }
    });
  }
}
