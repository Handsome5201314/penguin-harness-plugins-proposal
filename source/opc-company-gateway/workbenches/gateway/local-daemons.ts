/**
 * 本机执行器守护（Local executor daemons）。
 *
 * 接入中心插件随公司服务端（宿主）加载；插件加载时把这些常驻进程拉起来，插件卸载
 * （宿主退出/重载）时按“方案甲”一起停掉——服务端停了，执行器不假装在线。
 *
 * 只管理本机已接入的三个守护，命令白名单写死在这个文件里，不接受任意命令：
 *   - workbuddy  workbuddy/agent_launcher.py          事件长轮询 + 领取 + 起 CLI 会话
 *   - codex      dev/tools/codex-gateway/connect.ps1  解密 DPAPI 令牌后以 Listen 模式跑 listener.py
 *   - doubao     dev/tools/doubao-gateway/worker.py   需 DOUBAO_API_KEY / DOUBAO_MODEL / AGENT_GATEWAY_TOKEN
 *
 * 状态来自各守护自己写的状态文件（listener-status.json / launcher-status.json / worker-status.json），
 * 进程是否真在跑以状态文件里的 pid 为准。宿主重载时如果旧进程还活着（上次崩溃留下的），
 * 视为“已在运行”，不重复启动。
 */
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

export type LocalDaemonId = "workbuddy" | "codex" | "doubao";

export interface LocalDaemonSpec {
  id: string;
  label: string;
  kind: string;
  /** 相对 root 的脚本或启动脚本路径 */
  script: string;
  /** 相对 root 的工作目录 */
  cwd: string;
  /** 相对 cwd 的状态文件 */
  statusFile: string;
  /** direct：直接起进程（python 脚本）；codex：经 connect.ps1 Listen 起监听、用 stop.request 停 */
  mode: "direct" | "codex";
  /** 缺这些环境变量时视为未配置，不启动 */
  requiredEnv?: string[];
  /** 缺这些文件（相对 root）时视为未配置，不启动 */
  requiredFiles?: string[];
  /** 测试/特殊场景覆盖命令；默认 python */
  command?: string;
  argv?: string[];
  /** 未配置时给页面看的提示 */
  configureHint?: string;
}

export interface LocalDaemonView {
  id: string;
  label: string;
  kind: string;
  script: string;
  configured: boolean;
  configureHint: string | null;
  running: boolean;
  pid: number | null;
  state: "running" | "stopped" | "not_configured" | "error";
  connected: boolean | null;
  ready: boolean | null;
  busy: number | null;
  assigned: number | null;
  lastBeat: string | null;
  lastPoll: string | null;
  statusAt: string | null;
  lastOutcome: string | null;
  errorType: string | null;
  lastError: string | null;
}

export interface LocalDaemonsOptions {
  root?: string;
  env?: NodeJS.ProcessEnv;
  specs?: LocalDaemonSpec[];
  python?: string;
  powershell?: string;
  spawnImpl?: typeof spawn;
  log?: (message: string) => void;
  /** 启动后等待状态文件出现 pid 的最长时间 */
  startWaitMs?: number;
  /** 停止后等待进程退出的最长时间 */
  stopWaitMs?: number;
}

export function defaultLocalSpecs(_root: string): LocalDaemonSpec[] {
  return [
    {
      id: "workbuddy",
      label: "WorkBuddy",
      kind: "workbuddy",
      script: path.join("workbuddy", "agent_launcher.py"),
      cwd: "workbuddy",
      statusFile: "launcher-status.json",
      mode: "direct",
      requiredFiles: [path.join("workbuddy", "agent_launcher.py"), path.join("workbuddy", ".agent_gateway_token")],
      configureHint: "缺 workbuddy/agent_launcher.py 或执行器令牌 workbuddy/.agent_gateway_token",
    },
    {
      id: "codex",
      label: "Codex",
      kind: "codex",
      script: path.join("dev", "tools", "codex-gateway", "connect.ps1"),
      cwd: path.join("dev", "tools", "codex-gateway"),
      statusFile: "listener-status.json",
      mode: "codex",
      requiredFiles: [
        path.join("dev", "tools", "codex-gateway", "connect.ps1"),
        path.join("dev", "tools", "codex-gateway", "listener.py"),
      ],
      configureHint: "缺 dev/tools/codex-gateway 的 connect.ps1 或 listener.py",
    },
    {
      id: "doubao",
      label: "豆包",
      kind: "custom",
      script: path.join("dev", "tools", "doubao-gateway", "worker.py"),
      cwd: path.join("dev", "tools", "doubao-gateway"),
      statusFile: "worker-status.json",
      mode: "direct",
      requiredFiles: [path.join("dev", "tools", "doubao-gateway", "worker.py")],
      requiredEnv: ["DOUBAO_API_KEY", "DOUBAO_MODEL", "AGENT_GATEWAY_TOKEN"],
      configureHint: "尚未登记真实豆包执行器：需在启动环境提供 DOUBAO_API_KEY / DOUBAO_MODEL / AGENT_GATEWAY_TOKEN",
    },
  ];
}

interface RawStatus {
  pid?: number;
  approvals?: number;
  at?: string;
  ready?: boolean;
  connected?: boolean;
  busy?: number | boolean;
  assigned?: number;
  lastBeat?: string;
  lastPoll?: string;
  lastOutcome?: string;
  errorType?: string;
  stopped?: string;
}

function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // EPERM 说明进程存在但无权限发信号，也算活着
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class LocalDaemons {
  readonly root: string;
  private readonly specs: LocalDaemonSpec[];
  private readonly env: NodeJS.ProcessEnv;
  private readonly python: string;
  private readonly powershell: string;
  private readonly spawnImpl: typeof spawn;
  private readonly log: (message: string) => void;
  private readonly startWaitMs: number;
  private readonly stopWaitMs: number;
  private readonly children = new Map<string, ChildProcess>();
  private readonly lastErrors = new Map<string, string>();
  /** 人工在页面点了“停止”的守护：后台巡检不再自动拉起，直到再次启动/插件重载。 */
  private readonly suppressed = new Set<string>();
  private readonly lastAttemptAt = new Map<string, number>();

  constructor(options: LocalDaemonsOptions = {}) {
    this.root = path.resolve(options.root ?? process.env.AGENT_GATEWAY_LOCAL_ROOT ?? "C:\\workspace");
    this.specs = options.specs ?? defaultLocalSpecs(this.root);
    this.env = options.env ?? process.env;
    this.python = options.python ?? process.env.AGENT_GATEWAY_PYTHON ?? "python";
    // 绝对路径，不依赖宿主进程的 PATH（宿主由登录会话拉起，PATH 可能不含 WindowsPowerShell）。
    const systemRoot = this.env.SystemRoot ?? this.env.SYSTEMROOT ?? "C:\\Windows";
    this.powershell =
      options.powershell ??
      process.env.AGENT_GATEWAY_POWERSHELL ??
      path.join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
    this.spawnImpl = options.spawnImpl ?? spawn;
    this.log = options.log ?? (() => undefined);
    this.startWaitMs = options.startWaitMs ?? 20_000;
    this.stopWaitMs = options.stopWaitMs ?? 35_000;
  }

  private abs(rel: string): string {
    return path.isAbsolute(rel) ? rel : path.join(this.root, rel);
  }

  private statusPath(spec: LocalDaemonSpec): string {
    return path.join(this.abs(spec.cwd), spec.statusFile);
  }

  private readStatus(spec: LocalDaemonSpec): RawStatus | null {
    try {
      const raw = fs.readFileSync(this.statusPath(spec), "utf8");
      const doc = JSON.parse(raw) as unknown;
      return typeof doc === "object" && doc !== null ? (doc as RawStatus) : null;
    } catch {
      return null;
    }
  }

  private isConfigured(spec: LocalDaemonSpec): boolean {
    for (const rel of spec.requiredFiles ?? []) {
      if (!fs.existsSync(this.abs(rel))) return false;
    }
    for (const key of spec.requiredEnv ?? []) {
      if (!this.env[key]) return false;
    }
    return true;
  }

  private viewOf(spec: LocalDaemonSpec): LocalDaemonView {
    const status = this.readStatus(spec);
    const pid = typeof status?.pid === "number" ? status.pid : null;
    const alive = pid !== null && isPidAlive(pid);
    const stamp = Date.parse(status?.lastBeat ?? status?.at ?? "");
    const fresh = alive && Math.abs(Date.now()-stamp) < 180000;
    const configured = this.isConfigured(spec);
    const lastError = this.lastErrors.get(spec.id) ?? null;
    let state: LocalDaemonView["state"];
    if (!configured) state = "not_configured";
    else if (alive && !fresh) state = "error";
    else if (alive) state = "running";
    else if (lastError) state = "error";
    else state = "stopped";
    return {
      id: spec.id,
      label: spec.label,
      kind: spec.kind,
      script: spec.script,
      configured,
      configureHint: configured ? null : (spec.configureHint ?? "缺少配置"),
      running: alive && fresh,
      pid: alive ? pid : null,
      state,
      connected: fresh && status?.connected === true,
      ready: fresh && status?.ready === true,
      busy: Number(status?.busy ?? 0) + (status?.approvals ?? 0),
      assigned: typeof status?.assigned === "number" ? status.assigned : null,
      lastBeat: typeof status?.lastBeat === "string" ? status.lastBeat : null,
      lastPoll: typeof status?.lastPoll === "string" ? status.lastPoll : null,
      statusAt: typeof status?.at === "string" ? status.at : null,
      lastOutcome: typeof status?.lastOutcome === "string" ? status.lastOutcome : null,
      errorType: typeof status?.errorType === "string" ? status.errorType : null,
      lastError,
    };
  }

  list(): LocalDaemonView[] {
    return this.specs.map((spec) => this.viewOf(spec));
  }

  private find(id: string): LocalDaemonSpec | null {
    return this.specs.find((spec) => spec.id === id) ?? null;
  }

  /** 直接把某个守护拉起来（幂等：已经在跑就不重复起）。 */
  private operations = new Map<string, Promise<LocalDaemonView>>();
  private closing = false;
  private serialize(id:string, op:()=>Promise<LocalDaemonView>):Promise<LocalDaemonView> {
    const previous = this.operations.get(id);
    const next = previous ? previous.then(op,op) : op();
    this.operations.set(id,next);
    const clear = () => { if(this.operations.get(id)===next) this.operations.delete(id); };
    void next.then(clear,clear);
    return next;
  }

  private starts = new Map<string,Promise<LocalDaemonView>>();
  start(id:string):Promise<LocalDaemonView> {
    const existing=this.starts.get(id);
    if(existing && existing===this.operations.get(id)) return existing;
    const pending=this.serialize(id,()=>this.startOne(id));
    this.starts.set(id,pending);
    const clear=()=>{if(this.starts.get(id)===pending)this.starts.delete(id);};
    void pending.then(clear,clear);
    return pending;
  }

  private async startOne(id: string): Promise<LocalDaemonView> {
    const spec = this.find(id);
    if (!spec) throw new Error(`未知守护: ${id}`);
    if (!this.isConfigured(spec)) return this.viewOf(spec);
    const current = this.viewOf(spec);
    if (this.closing) return current;
    if (current.pid || this.children.has(id)) {
      this.suppressed.delete(spec.id);
      return current;
    }
    this.lastErrors.delete(spec.id);
    this.suppressed.delete(spec.id);
    this.lastAttemptAt.set(spec.id, Date.now());

    this.archiveStopRequest(spec);
    const cwd = this.abs(spec.cwd);
    let child: ChildProcess;
    try {
      if (spec.mode === "codex") {
        // 直接跑 connect.ps1 Listen（它解密 DPAPI 令牌后同步执行 python listener.py）：
        // 比再套一层 start.ps1 → Start-Process 少一个隐藏窗口，也让失败输出落到日志里可诊断。
        this.archiveStopRequest(spec);
        const logPath = path.join(cwd, "listener-start.log");
        let logFd: number | null = null;
        try {
          logFd = fs.openSync(logPath, "a");
        } catch {
          logFd = null;
        }
        const psEnv = this.windowsPowerShellEnv();
        child = this.spawnImpl(
          this.powershell,
          ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", this.abs(spec.script), "Listen"],
          logFd === null
            ? { cwd, env: psEnv, windowsHide: true, stdio: "ignore" }
            : { cwd, env: psEnv, windowsHide: true, stdio: ["ignore", logFd, logFd] },
        );
        if (logFd !== null) {
          try {
            fs.closeSync(logFd);
          } catch {
            // child 已拿到句柄
          }
        }
      } else {
        const argv = spec.argv ?? [this.abs(spec.script)];
        child = this.spawnImpl(spec.command ?? this.python, argv, {
          cwd,
          env: this.childEnv(spec.id),
          windowsHide: true,
          stdio: "ignore",
        });
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.lastErrors.set(spec.id, `启动失败：${message}`);
      this.log(`[agent-gateway] local daemon ${spec.id} spawn failed: ${message}`);
      return this.viewOf(spec);
    }
    child.on("error", (err) => {
      this.lastErrors.set(spec.id, `进程错误：${err.message}`);
      this.log(`[agent-gateway] local daemon ${spec.id} error: ${err.message}`);
    });
    child.on("exit", (code) => {
      if (code !== null && code !== 0) {
        this.lastErrors.set(spec.id, `进程退出（退出码 ${code}）`);
      }
      if (this.children.get(spec.id) === child) this.children.delete(spec.id);
    });
    this.children.set(spec.id, child);

    // codex 的 start.ps1 起完隐藏进程就返回（退出码 0），所以不能等子进程退出；
    // 统一轮询状态文件里的 pid 是否真的活着。
    const deadline = Date.now() + this.startWaitMs;
    while (Date.now() < deadline) {
      await sleep(400);
      const v = this.viewOf(spec);
      if (v.running) {
        this.log(`[agent-gateway] local daemon ${spec.id} running pid=${v.pid}`);
        return v;
      }
    }
    if (!this.lastErrors.has(spec.id)) {
      const tail = spec.mode === "codex" ? this.logTail(path.join(cwd, "listener-start.log")) : "";
      this.lastErrors.set(
        spec.id,
        `已拉起，但状态文件未出现存活进程${tail ? `（${tail}）` : "（请查看日志）"}`,
      );
    }
    this.log(`[agent-gateway] local daemon ${spec.id} did not come up in ${this.startWaitMs}ms`);
    return this.viewOf(spec);
  }

  private logTail(file: string): string {
    try {
      const text = fs.readFileSync(file, "utf8").trim();
      if (!text) return "";
      return text.slice(-200).replace(/\s+/g, " ");
    } catch {
      return "";
    }
  }

  /** codex 的 PowerShell 子进程环境：去掉宿主可能带来的 PSModulePath。
   *  宿主（Electron）环境里的 PSModulePath 可能指向别的 PowerShell 版本，Windows PowerShell 5.1
   *  加载不了内置模块（ConvertTo-SecureString 报 module could not be loaded）；删掉即用系统默认。 */
  private childEnv(id:string):NodeJS.ProcessEnv {
    const env = {...this.env};
    for (const key of Object.keys(env)) {
      if (id !== "doubao" && /^(AGENT_GATEWAY_TOKEN$|DOUBAO_)/i.test(key)) delete env[key];
    }
    return env;
  }
  private windowsPowerShellEnv(): NodeJS.ProcessEnv {
    const env = this.childEnv("codex");
    for (const key of Object.keys(env)) {
      if (key.toLowerCase() === "psmodulepath") delete env[key];
    }
    return env;
  }

  private archiveStopRequest(spec: LocalDaemonSpec): void {
    const stopPath = path.join(this.abs(spec.cwd), "stop.request");
    if (fs.existsSync(stopPath)) {
      try {
        fs.renameSync(stopPath, `${stopPath}.${Date.now()}.old`);
      } catch {
        // 归档失败不阻塞启动
      }
    }
  }

  stop(id:string, options:{byUser?:boolean}={}):Promise<LocalDaemonView> {
    return this.serialize(id,()=>this.stopOne(id,options.byUser));
  }

  private async stopOne(id:string, byUser=false):Promise<LocalDaemonView> {
    const spec=this.find(id);
    if(!spec) throw new Error("未知守护: "+id);
    const view=this.viewOf(spec);
    if(view.busy && view.pid) {
      this.lastErrors.set(id,"执行或审批中，暂不停止");
      return this.viewOf(spec);
    }
    if(byUser) this.suppressed.add(id);
    if(!view.pid) return view;
    const child=this.children.get(id);
    // Only injected test commands use an owned ChildProcess handle. Never signal a PID from disk.
    if(spec.command && child && child.pid===view.pid) {
      await new Promise<void>(resolve=>{
        child.once("close",()=>resolve());
        if(!child.kill()) resolve();
      });
    }
    else fs.writeFileSync(path.join(this.abs(spec.cwd),"stop.request"),"");
    const end=Date.now()+this.stopWaitMs;
    while(Date.now()<end && isPidAlive(view.pid)) await sleep(300);
    if(isPidAlive(view.pid)) {
      this.lastErrors.set(id,"等待守护自行退出，未强制终止");
    } else {
      if(this.children.get(id)===child) this.children.delete(id);
      this.lastErrors.delete(id);
    }
    return this.viewOf(spec);
  }

  restart(id:string):Promise<LocalDaemonView> {
    return this.serialize(id,async()=>{
      const stopped=await this.stopOne(id);
      return stopped.pid ? stopped : this.startOne(id);
    });
  }

  /**
   * 后台巡检（插件每 15 秒调一次）：已配置、不在跑、不是人工停的守护自动补起。
   * 解决两种情形：宿主重载时旧实例还在收尾（新实例看到“在跑”没重启，随后它停了）；
   * 以及守护意外退出（崩溃、被误杀）。同一守护 30 秒内不重复尝试。
   */
  async tick(): Promise<void> {
    for (const spec of this.specs) {
      if (!this.isConfigured(spec)) continue;
      if (this.suppressed.has(spec.id)) continue;
      if (this.closing || this.operations.has(spec.id) || this.viewOf(spec).pid) continue;
      const last = this.lastAttemptAt.get(spec.id) ?? 0;
      if (Date.now() - last < 30_000) continue;
      try {
        await this.start(spec.id);
      } catch (err) {
        this.log(`[agent-gateway] local daemon ${spec.id} tick start failed: ${String(err)}`);
      }
    }
  }

  /** 插件加载时：把已配置、当前不在跑的守护全部拉起。 */
  async autostart(): Promise<LocalDaemonView[]> {
    for (const spec of this.specs) {
      if (!this.isConfigured(spec)) continue;
      try {
        await this.start(spec.id);
      } catch (err) {
        this.lastErrors.set(spec.id, `自动启动失败：${String(err)}`);
        this.log(`[agent-gateway] local daemon ${spec.id} autostart failed: ${String(err)}`);
      }
    }
    return this.list();
  }

  /** 插件卸载时（方案甲）：宿主停止，守护一起停。 */
  async stopAll(): Promise<void> {
    this.closing=true;
    await Promise.all(this.specs.map(async spec=>{
      try {
        await this.stop(spec.id);
      } catch (err) {
        this.log(`[agent-gateway] local daemon ${spec.id} stop failed: ${String(err)}`);
      }
    }));
  }
}
