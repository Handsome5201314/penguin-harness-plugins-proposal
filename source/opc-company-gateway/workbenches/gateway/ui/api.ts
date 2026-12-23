/** Calls into the workbench's own handler, and into the organization's native ticket API. */
import type { Settings } from "./types.js";

const BASE = "../api";

export class ApiError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly hint: string | null,
  ) {
    super(message);
  }
}

function messageOf(body: unknown, fallback: string): { message: string; code: string; hint: string | null } {
  if (typeof body === "object" && body !== null) {
    const record = body as Record<string, unknown>;
    const error = record.error;
    if (typeof error === "object" && error !== null) {
      const detail = error as Record<string, unknown>;
      return {
        message: typeof detail.message === "string" ? detail.message : fallback,
        code: typeof detail.code === "string" ? detail.code : "error",
        hint: typeof detail.hint === "string" ? detail.hint : null,
      };
    }
  }
  return { message: fallback, code: "error", hint: null };
}

async function parse(response: Response, fallback: string): Promise<unknown> {
  const text = await response.text();
  let body: unknown = null;
  try {
    body = text.length > 0 ? JSON.parse(text) : null;
  } catch {
    body = null;
  }
  if (!response.ok) {
    const detail = messageOf(body, `${fallback}（HTTP ${response.status}）`);
    throw new ApiError(detail.message, detail.code, detail.hint);
  }
  return body;
}

export async function apiGet<T>(path: string): Promise<T> {
  const response = await fetch(`${BASE}${path}`, { headers: { accept: "application/json" } });
  return (await parse(response, "读取失败")) as T;
}

export async function apiSend<T>(path: string, body: unknown, method = "POST"): Promise<T> {
  const response = await fetch(`${BASE}${path}`, {
    method,
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify(body ?? {}),
  });
  return (await parse(response, "操作失败")) as T;
}

/** The owner's own click, sent to the plugin that holds the operation; it checks the administrator and runs it. */
export async function decideMac(id: string, action: "approve" | "reject"): Promise<void> {
  const response = await fetch(`/api/overseas-mac-connect/approvals/${encodeURIComponent(id)}/${action}`, {
    method: "POST", redirect: "error", headers: { "content-type": "application/json" }, body: "{}",
  });
  await parse(response, "操作没有提交成功，请到“远程 Mac 链接”页面核对");
}

// ---------------------------------------------------------------- native tickets

export function ticketBase(settings: Settings): string {
  return `/api/projects/${encodeURIComponent(settings.projectId)}/organizations/${encodeURIComponent(settings.orgId)}/tickets`;
}

/**
 * Native writes go through the organization's own API with the signed-in member's session —
 * the gateway never touches ticket files.
 */
async function nativeSend(url: string, body: unknown): Promise<void> {
  const response = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    const text = await response.text();
    let detail = `HTTP ${response.status}`;
    try {
      const parsed: unknown = JSON.parse(text);
      if (typeof parsed === "object" && parsed !== null) {
        const record = parsed as Record<string, unknown>;
        if (typeof record.error === "string") detail = record.error;
        else if (typeof record.message === "string") detail = record.message;
      }
    } catch {
      // keep the status line
    }
    throw new ApiError(`原生工单写入失败：${detail}`, "native_write_failed", null);
  }
}

export async function nativeProgress(settings: Settings, ticketId: string, text: string): Promise<void> {
  await nativeSend(`${ticketBase(settings)}/${encodeURIComponent(ticketId)}/progress`, { text });
}

export async function nativeResult(settings: Settings, ticketId: string, result: string): Promise<void> {
  const response = await fetch(`${ticketBase(settings)}/${encodeURIComponent(ticketId)}`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ result }),
  });
  if (!response.ok) throw new ApiError(`原生工单结果写入失败（HTTP ${response.status}）`, "native_write_failed", null);
}

export async function nativeMove(
  settings: Settings,
  ticketId: string,
  status: string,
  reason: string,
): Promise<void> {
  await nativeSend(`${ticketBase(settings)}/${encodeURIComponent(ticketId)}/move`, { status, reason });
}
