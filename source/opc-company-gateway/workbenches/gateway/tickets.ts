/**
 * Reading the organization's tickets.
 *
 * Native tickets are files (`<org>/tickets/<yyyy-mm>/<column>/<ticket-id>.md`) and the files
 * are the truth for company mode, so the gateway reads them read-only and never writes them:
 * every native change goes through the organization's own HTTP API, performed by the person
 * at the page or by the CEO with its own credential.
 */
import { existsSync } from "node:fs";
import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import type { NativeTicket } from "./types.js";

const TITLED_STATUSES = ["proposed", "in_progress", "review", "done", "rejected"] as const;

function isStatusDirectory(name: string): boolean {
  return (TITLED_STATUSES as readonly string[]).includes(name);
}

/** Walks up from a workbench data folder to the Project directory (`…/projects/<projectId>`). */
export function projectDirFromDataDir(dataDir: string): string | null {
  let dir = path.resolve(dataDir);
  for (let i = 0; i < 8; i += 1) {
    if (existsSync(path.join(dir, "organizations"))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
  return null;
}

export function orgDirFor(projectDir: string, orgId: string): string {
  return path.join(projectDir, "organizations", orgId);
}

interface Frontmatter {
  fields: Map<string, string>;
  body: string;
}

function splitFrontmatter(text: string): Frontmatter {
  const fields = new Map<string, string>();
  const lines = text.split(/\r?\n/);
  if ((lines[0] ?? "").trim() !== "---") return { fields, body: text };
  let end = -1;
  for (let i = 1; i < lines.length; i += 1) {
    if ((lines[i] ?? "").trim() === "---") {
      end = i;
      break;
    }
  }
  if (end < 0) return { fields, body: text };
  for (let i = 1; i < end; i += 1) {
    const line = lines[i] ?? "";
    if (line.startsWith(" ") || line.startsWith("\t") || line.startsWith("-")) continue;
    const match = /^([A-Za-z_][A-Za-z0-9_-]*):\s*(.*)$/.exec(line);
    if (!match) continue;
    const key = match[1] as string;
    let value = (match[2] ?? "").trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    fields.set(key, value);
  }
  return { fields, body: lines.slice(end + 1).join("\n") };
}

function sectionsOf(body: string): Map<string, string> {
  const sections = new Map<string, string>();
  const matches = [...body.matchAll(/^##\s+(.+)$/gm)];
  for (let i = 0; i < matches.length; i += 1) {
    const match = matches[i] as RegExpMatchArray;
    const start = (match.index ?? 0) + match[0].length;
    const next = matches[i + 1];
    const end = next?.index ?? body.length;
    sections.set((match[1] ?? "").trim().toLowerCase(), body.slice(start, end).trim());
  }
  return sections;
}

function progressLines(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.replace(/^\s*(?:[-*]|\d+[.)])\s*/, "").trim())
    .filter((line) => line.length > 0);
}

export function parseTicketFile(
  ticketId: string,
  status: string,
  file: string,
  text: string,
  updatedAt: string,
): NativeTicket {
  const { fields, body } = splitFrontmatter(text);
  const sections = sectionsOf(body);
  const optional = (key: string): string | null => {
    const value = fields.get(key);
    return value === undefined || value === "" ? null : value;
  };
  const moved = [...text.matchAll(/^\s+- \{at: ([^,}]+), by: ([^,}]+), action: moved\b/gm)].at(-1);
  return {
    ticketId,
    title: fields.get("title") ?? ticketId,
    status,
    owner: fields.get("owner") ?? "",
    priority: fields.get("priority") ?? "P2",
    due: optional("due"),
    blocked: optional("blocked"),
    parent: optional("parent"),
    goal: sections.get("goal") ?? "",
    acceptance: sections.get("acceptance criteria") ?? "",
    progress: progressLines(sections.get("progress") ?? ""),
    result: sections.get("result") ?? "",
    file,
    updatedAt,
    movedBy: moved?.[2]?.trim() ?? null,
    movedAt: moved?.[1]?.trim() ?? null,
  };
}

export interface TicketReadResult {
  tickets: NativeTicket[];
  orgDir: string | null;
  error: string | null;
}

/** Reads every ticket of one organization. Cheap enough to repeat; cached by the caller. */
export async function readTickets(orgDir: string | null): Promise<TicketReadResult> {
  if (!orgDir) {
    return { tickets: [], orgDir, error: "尚未定位到组织目录，请在「审计与设置」里指定工单根目录。" };
  }
  const ticketsDir = path.join(orgDir, "tickets");
  if (!existsSync(ticketsDir)) {
    return { tickets: [], orgDir, error: `组织目录下没有 tickets/：${orgDir}` };
  }
  const tickets: NativeTicket[] = [];
  let months: string[] = [];
  try {
    months = await readdir(ticketsDir);
  } catch (err) {
    return { tickets: [], orgDir, error: `读取工单目录失败：${message(err)}` };
  }
  for (const month of months) {
    const monthDir = path.join(ticketsDir, month);
    let columns: string[] = [];
    try {
      columns = await readdir(monthDir);
    } catch {
      continue;
    }
    for (const column of columns) {
      if (!isStatusDirectory(column)) continue;
      const columnDir = path.join(monthDir, column);
      let files: string[] = [];
      try {
        files = await readdir(columnDir);
      } catch {
        continue;
      }
      for (const name of files) {
        if (!name.endsWith(".md")) continue;
        const file = path.join(columnDir, name);
        try {
          const [text, info] = await Promise.all([readFile(file, "utf8"), stat(file)]);
          tickets.push(
            parseTicketFile(name.slice(0, -3), column, file, text, new Date(info.mtimeMs).toISOString()),
          );
        } catch {
          // A file that cannot be read is not a ticket this gateway can hand out.
        }
      }
    }
  }
  tickets.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0));
  return { tickets, orgDir, error: null };
}

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
