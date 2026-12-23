/**
 * One interface for every external runtime the company can hand work to, so the gateway does not
 * grow a branch per client: WorkBuddy, Codex, DeepSeek Harness, Hermes, Claude Code, or anything
 * that can send HTTP.
 *
 * A **runtime adapter** answers two questions and nothing else:
 *
 * 1. How does a launcher start one session for one assignment — argv, working directory, which
 *    environment variables must be cleared, which flag names the session, how the terminal
 *    state is read.
 * 2. What can the gateway assume about it — can it hold an event feed, continue a session,
 *    be started on demand, and has any of this been measured on a real machine.
 *
 * Everything that is protocol (events, claim, lease, approval, result) is the same for all of
 * them; that is `docs/protocol.md`. Nothing here runs: the daemon on the executor's side reads
 * the spec, and the console shows it so a person can see what "立即启动" means for that runtime.
 *
 * `verified` says *what was measured where*: argv and flags read from the installed CLI on this
 * machine (2026-12-13), not that a full unattended run succeeded. Anything not measured stays
 * `unverified` with a `todo` note — the interface is uniform, the claim is not inflated.
 */
import type { ExecutorKind, RunMode } from "./types.js";

export type RuntimeVerification = "verified" | "unverified";

export interface RuntimeLaunchSpec {
  /** argv template; placeholders are replaced by the daemon (see `placeholders`). */
  argvTemplate: string[];
  /** argv used to continue an earlier session, when the runtime can. */
  resumeArgvTemplate: string[] | null;
  /** How the daemon finds the executable, as printed for a person to check. */
  cli: { hint: string; envVar: string | null; discovery: string };
  /** Working directory the session runs in. */
  cwd: "artifactDir" | "executor" | "prompt";
  /** Flags whose meaning the daemon must honour. */
  flags: {
    sessionId: string | null;
    resume: string | null;
    headless: string | null;
    outputFormat: string | null;
    permission: string | null;
    extraDir: string | null;
  };
  /** Environment variables the daemon must remove before spawning (a proxy breaks loopback). */
  clearEnv: string[];
  /** Environment variables the runtime needs handed in by its host, never invented. */
  requiredEnv: string[];
  /** Whether the caller names the session or the runtime assigns it. */
  sessionIdSource: "caller" | "runtime";
  /** How to tell success from failure — **not** the exit code, when the runtime lies about it. */
  terminal: { success: string; failure: string; note: string };
  verified: RuntimeVerification;
  /** Where the claim above was measured: file, command, or date. */
  evidence: string;
}

export interface ExternalRuntime {
  kind: ExecutorKind;
  label: string;
  /** Run modes this runtime can honour in practice. */
  modes: RunMode[];
  events: { longPoll: boolean; sse: boolean };
  resume: boolean;
  manualLaunch: boolean;
  /** `null` when nothing has been measured: do not invent flags for a runtime nobody probed. */
  launch: RuntimeLaunchSpec | null;
  /** What a person has to arrange once before unattended work is possible. */
  setup: string[];
  notes: string[];
}

const PLACEHOLDERS = [
  "{node}",
  "{cli}",
  "{prompt}",
  "{sessionId}",
  "{resumeId}",
  "{artifactDir}",
  "{usageFile}",
] as const;

export const RUNTIME_PLACEHOLDERS = PLACEHOLDERS;

const WORKBUDDY: ExternalRuntime = {
  kind: "workbuddy",
  label: "WorkBuddy",
  modes: ["event", "manual", "session-resume", "schedule"],
  events: { longPoll: true, sse: true },
  resume: true,
  manualLaunch: true,
  launch: {
    argvTemplate: [
      "{node}",
      "{cli}",
      "--print",
      "{prompt}",
      "--session-id",
      "{sessionId}",
      "--output-format",
      "stream-json",
      "--permission-mode",
      "acceptEdits",
      "--add-dir",
      "{artifactDir}",
    ],
    resumeArgvTemplate: [
      "{node}",
      "{cli}",
      "--print",
      "{prompt}",
      "--resume",
      "{resumeId}",
      "--output-format",
      "stream-json",
      "--permission-mode",
      "acceptEdits",
      "--add-dir",
      "{artifactDir}",
    ],
    cli: {
      hint: "E:\\Workbuddy\\versions\\<version>\\resources\\app.asar.unpacked\\cli\\bin\\codebuddy",
      envVar: "WORKBUDDY_CLI_ROOT",
      discovery: "取 versions/ 下最高版本；本机没有 codebuddy.exe，必须用 node 运行该脚本",
    },
    cwd: "artifactDir",
    flags: {
      sessionId: "--session-id",
      resume: "--resume",
      headless: "--print",
      outputFormat: "--output-format stream-json",
      permission: "--permission-mode acceptEdits",
      extraDir: "--add-dir",
    },
    clearEnv: ["http_proxy", "https_proxy", "HTTP_PROXY", "HTTPS_PROXY", "all_proxy", "ALL_PROXY"],
    requiredEnv: ["CODEBUDDY_API_KEY"],
    sessionIdSource: "caller",
    terminal: {
      success: 'type:"result" 且 is_error 为 false',
      failure: 'type:"result" 且 is_error 为 true',
      note: "认证失败时进程退出码仍是 0，绝不能按退出码判成功；缺 result 事件也算失败",
    },
    verified: "verified",
    evidence:
      "2026-12-13 本机实测（@genie/agent-cli 2.181.0）：--print/--session-id/--resume/stream-json/cwd 全部实测；详见 workbuddy/REPORT-cli-acp-20261213.md",
  },
  setup: ["一次 `node <cli>/bin/codebuddy` → `/login`，或给执行器设 CODEBUDDY_API_KEY（两者都未就绪时 CLI 报 Authentication required）"],
  notes: [
    "会话 id 由调用方生成（--session-id），所以 externalRunId 与 session_id 能一一绑定。",
    "CLI 不继承桌面端登录、Skills 与 MCP；需要时用 CODEBUDDY_SESSION_SKILL_DIRS / --mcp-config 显式挂载（未实测生效）。",
    "headless 下未授权工具被拒绝并记录到 permission_denials，不会挂起等人点确认。",
  ],
};

const CODEX: ExternalRuntime = {
  kind: "codex",
  label: "Codex",
  modes: ["event", "manual", "session-resume", "schedule"],
  events: { longPoll: true, sse: true },
  resume: true,
  manualLaunch: true,
  launch: {
    argvTemplate: [
      "codex",
      "exec",
      "--json",
      "--skip-git-repo-check",
      "-C",
      "{artifactDir}",
      "-s",
      "workspace-write",
      "--add-dir",
      "{artifactDir}",
      "{prompt}",
    ],
    resumeArgvTemplate: ["codex", "exec", "resume", "{resumeId}", "{prompt}"],
    cli: { hint: "codex", envVar: "CODEX_HOME", discovery: "PATH 上的 codex（本机 codex-cli 0.172.0）" },
    cwd: "artifactDir",
    flags: {
      sessionId: null,
      resume: "codex exec resume <session-id>",
      headless: "codex exec",
      outputFormat: "--json",
      permission: "-s workspace-write",
      extraDir: "--add-dir",
    },
    clearEnv: [],
    requiredEnv: ["OPENAI_API_KEY"],
    sessionIdSource: "runtime",
    terminal: {
      success: "进程正常结束，且 --json 事件流里有最终消息",
      failure: "非零退出或事件流里的错误事件",
      note: "会话 id 由 Codex 分配，只能从 --json 的 JSONL 事件流里取出；具体事件名未在本机实测，待首次联合测试确认",
    },
    verified: "verified",
    evidence:
      "2026-12-13 本机 `codex --version` = 0.172.0，`codex exec --help` 与 `codex exec resume --help` 的 --json/-C/--skip-git-repo-check/-s/--add-dir/resume 均已核对",
  },
  setup: ["执行器需有自己的模型凭据（OPENAI_API_KEY 或 CODEX_HOME 里已登录的配置）"],
  notes: [
    "会话 id 由运行时分配：先 claim 拿 externalRunId，起会话后立刻用 POST /v1/tasks/:id/session 回填。",
    "返工用 codex exec resume <session-id> 续用上一轮上下文。",
  ],
};

const HERMES: ExternalRuntime = {
  kind: "hermes",
  label: "Hermes",
  modes: ["event", "manual", "session-resume", "schedule"],
  events: { longPoll: true, sse: true },
  resume: true,
  manualLaunch: true,
  launch: {
    argvTemplate: [
      "hermes",
      "-z",
      "{prompt}",
      "--in",
      "{artifactDir}",
      "--usage-file",
      "{usageFile}",
    ],
    resumeArgvTemplate: [
      "hermes",
      "-z",
      "{prompt}",
      "--resume",
      "{resumeId}",
      "--in",
      "{artifactDir}",
      "--usage-file",
      "{usageFile}",
    ],
    cli: { hint: "hermes", envVar: "HERMES_HOME", discovery: "PATH 上的 hermes（本机 v1.0.2, 2026.9.24）" },
    cwd: "artifactDir",
    flags: {
      sessionId: null,
      resume: "--resume <session-id>",
      headless: "-z / --oneshot",
      outputFormat: "仅 stdout 最终文本；用量走 --usage-file",
      permission: "one-shot 自动绕过审批",
      extraDir: "--in <dir>",
    },
    clearEnv: [],
    requiredEnv: [],
    sessionIdSource: "runtime",
    terminal: {
      success: "进程正常结束，stdout 为最终回复，--usage-file 写出用量 JSON",
      failure: "非零退出或 usage 报告缺失",
      note: "-z 模式明确不打印 session_id，新会话的 id 需要另想办法取得（未实测）",
    },
    verified: "verified",
    evidence:
      "2026-12-13 本机 `hermes --version` = 1.0.2，`hermes --help` 的 -z/--usage-file/--resume/--in/--pass-session-id 均已核对",
  },
  setup: ["执行器需在 Hermes 里配好推理提供方（hermes model / auth）"],
  notes: [
    "会话续用必须已有 session id：one-shot 不输出它，所以会话恢复模式在 Hermes 上需要额外一步（如 `hermes sessions` 或 --pass-session-id 的会话内回显），未实测。",
    "用量从 --usage-file 的 JSON 取，不要估算。",
  ],
};

const DEEPSEEK_HARNESS: ExternalRuntime = {
  kind: "deepseek-harness",
  label: "DeepSeek Harness",
  modes: ["event", "manual", "schedule"],
  events: { longPoll: true, sse: true },
  resume: false,
  manualLaunch: true,
  launch: null,
  setup: ["先在本机装好并登录 DeepSeek Harness，再把它的非交互启动参数实测后补进本文件"],
  notes: [
    "本机没有 DeepSeek Harness CLI，没有任何参数被实测：故意留空，不猜测 flag。",
    "协议侧已完全就绪（事件、领取、审批、成果），补齐启动参数即可接入。",
  ],
};

const CLAUDE_CODE: ExternalRuntime = {
  kind: "claude-code",
  label: "Claude Code",
  modes: ["event", "manual", "session-resume", "schedule"],
  events: { longPoll: true, sse: true },
  resume: true,
  manualLaunch: true,
  launch: null,
  setup: ["本机未安装 claude CLI，启动参数未实测；装好后补进本文件"],
  notes: ["headless 形态（-p / --output-format stream-json）与 --resume 众所周知，但本轮未在本机核对，故不写入具体 argv。"],
};

const CUSTOM: ExternalRuntime = {
  kind: "custom",
  label: "其他",
  modes: ["event", "manual", "session-resume", "schedule"],
  events: { longPoll: true, sse: true },
  resume: true,
  manualLaunch: true,
  launch: null,
  setup: ["自定义运行时自己决定怎么起会话；网关只认协议"],
  notes: ["能用 HTTP 就能接入：事件流 + 领取 + 审批 + 成果，无需任何 SDK。"],
};

export const EXTERNAL_RUNTIMES: Record<ExecutorKind, ExternalRuntime> = {
  workbuddy: WORKBUDDY,
  codex: CODEX,
  "claude-code": CLAUDE_CODE,
  "deepseek-harness": DEEPSEEK_HARNESS,
  hermes: HERMES,
  custom: CUSTOM,
};

export function runtimeFor(kind: ExecutorKind): ExternalRuntime {
  return EXTERNAL_RUNTIMES[kind] ?? CUSTOM;
}
