/**
 * Octop's sandbox platform: a WSL system of its own ("cube-sandbox") in which every Octop user's agents run.
 * WSL ends a system about 25 seconds after its last session closed, so one quiet session has to stay open.
 *
 * The company opens that session when the platform does not answer and nobody holds one yet. It does not close
 * it again: a restart of the company service must not cut off agents that are working. Each user's own sandbox
 * pauses by itself after a few idle minutes; that is not decided here.
 */
import { execFile } from "node:child_process";
import { join } from "node:path";

const DISTRO = "cube-sandbox";
const HEALTH = "http://127.0.0.1:13000/health";
/** A cold start takes about 40 seconds, longer while the computer itself starts. */
const PATIENCE = 180_000;

export interface SandboxOptions {
  /** The switch: the empty file ops/octop-sandbox/enabled. */
  enabled: () => boolean;
  log: (message: string) => void;
  healthy?: () => Promise<boolean>;
  /** Is a session open that keeps the system running? */
  held?: () => Promise<boolean>;
  open?: () => void;
  now?: () => number;
}
export class SandboxPlatform {
  private readonly now: () => number;
  private downSince: number | null = null;
  private holding = false;
  private opened = 0;
  private next = 0;
  private busy = false;
  private closed = false;
  constructor(private readonly o: SandboxOptions) { this.now = o.now ?? Date.now; }

  stop(): void { this.closed = true; }

  /** Called with the company's own 15-second round. */
  async sync(): Promise<void> {
    if (this.closed || this.busy) return;
    if (!this.o.enabled()) { this.downSince = null; this.opened = 0; this.next = 0; return; }
    this.busy = true;
    try {
      if (await (this.o.healthy ?? healthy)()) {
        if (this.opened) this.o.log("Octop 沙箱底座已启动");
        this.downSince = null; this.opened = 0; this.next = 0;
        return;
      }
      this.downSince ??= this.now();
      // An open session means that it is starting, or that something inside is broken: a second one helps neither.
      this.holding = await (this.o.held ?? held)();
      if (this.holding || this.closed || this.now() < this.next) return;
      this.next = this.now() + Math.min(600_000, 30_000 * 2 ** this.opened++);
      (this.o.open ?? open)();
      this.o.log("正在启动 Octop 沙箱底座");
    } finally { this.busy = false; }
  }

  /** Set once a normal start would be over. */
  down(): { since: string; reason: string } | null {
    if (this.downSince === null || this.now() - this.downSince < PATIENCE) return null;
    return { since: new Date(this.downSince).toISOString(), reason: this.holding ? "底座系统开着，但里面的服务没有回应" : "底座系统启动后没有保持运行" };
  }
}

async function healthy(): Promise<boolean> {
  try { return (await fetch(HEALTH, { signal: AbortSignal.timeout(3000) })).ok; } catch { return false; }
}
/** When Windows cannot tell, assume yes: the owner is told soon enough, and sessions do not pile up. */
function held(): Promise<boolean> {
  const script = `if (Get-CimInstance Win32_Process -Filter "Name='wsl.exe'" -ErrorAction Stop | Where-Object { ([string]$_.CommandLine) -match '-d ${DISTRO} .*sleep infinity' }) { 'yes' } else { 'no' }`;
  return new Promise((done) => execFile(join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
    ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")], { windowsHide: true, timeout: 12_000 },
    (_error, out) => done(String(out).trim() !== "no")));
}
/**
 * Through a hidden PowerShell: wsl.exe started detached from here opens a terminal window on the owner's screen,
 * and started plainly it would end with the company service.
 */
function open(): void {
  const wsl = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "wsl.exe");
  execFile(join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
    ["-NoProfile", "-NonInteractive", "-Command", `Start-Process -FilePath '${wsl}' -ArgumentList '-d ${DISTRO} -u root -- sleep infinity' -WindowStyle Hidden`],
    { windowsHide: true, timeout: 20_000 }, () => undefined); // the next round sees whether anything answers
}
