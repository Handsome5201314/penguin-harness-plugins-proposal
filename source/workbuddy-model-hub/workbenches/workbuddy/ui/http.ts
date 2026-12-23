/**
 * 两边接口共用的请求工具：统一的 JSON 读取与错误说明。
 * 每个拒绝都保留服务端原始信息；连不上服务时给一句能看懂的话。
 */

export class ApiError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly hint: string | null,
    readonly status: number,
  ) {
    super(message);
  }
}

type Json = Record<string, unknown>;

function recordOf(value: unknown): Json {
  return typeof value === "object" && value !== null ? (value as Json) : {};
}

/** 发请求并读完正文。fetch 只在网络不通或超时才抛错，浏览器给的是英文，这里换成中文。 */
async function exchange(url: string, init: RequestInit): Promise<{ response: Response; payload: string }> {
  try {
    const response = await fetch(url, init);
    return { response, payload: await response.text() };
  } catch {
    throw new ApiError("连不上公司服务，或者等了太久没有回应。", "network", "请确认服务正在运行，再重试。", 0);
  }
}

/** 发请求并读出 JSON；describe 可以替换特定状态码的说明。 */
export async function requestJson<T>(
  url: string,
  init: RequestInit,
  fallback: string,
  describe?: (status: number) => ApiError | null,
): Promise<T> {
  const { response, payload } = await exchange(url, init);
  let body: unknown = null;
  try {
    body = payload.length > 0 ? JSON.parse(payload) : null;
  } catch {
    body = null;
  }
  if (!response.ok) {
    const special = describe?.(response.status);
    if (special) throw special;
    const error = recordOf(recordOf(body).error);
    throw new ApiError(
      typeof error.message === "string" ? error.message : `${fallback}（HTTP ${response.status}）`,
      typeof error.code === "string" ? error.code : "error",
      typeof error.hint === "string" ? error.hint : null,
      response.status,
    );
  }
  return body as T;
}

/** 绑定到一个工作台 `/api` 挂载点的读写函数。 */
export function apiAt(base: string) {
  const checked = <T>(body: T): T => {
    if (typeof body !== "object" || body === null) {
      throw new ApiError("服务端没有返回可用的数据。", "bad_response", null, 200);
    }
    return body;
  };
  return {
    async get<T>(path: string): Promise<T> {
      return checked(await requestJson<T>(`${base}${path}`, { headers: { accept: "application/json" } }, "读取失败"));
    },
    async send<T>(path: string, body?: unknown, method: "POST" | "DELETE" = "POST"): Promise<T> {
      return checked(
        await requestJson<T>(
          `${base}${path}`,
          {
            method,
            headers: {
              accept: "application/json",
              ...(method === "POST" ? { "content-type": "application/json" } : {}),
            },
            body: method === "POST" ? JSON.stringify(body ?? {}) : undefined,
          },
          "操作失败",
        ),
      );
    },
  };
}

export function errorMessageOf(error: unknown): string {
  if (error instanceof ApiError) return error.hint ? `${error.message} ${error.hint}` : error.message;
  return error instanceof Error ? error.message : String(error);
}
