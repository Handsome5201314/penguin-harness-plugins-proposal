/**
 * The model channels: two apps whose local forwarders carry the Codex and WorkBuddy models.
 * The host loads an app only when something asks for it, so after a restart both forwarders
 * stayed down until somebody opened the page. The company asks once at start, the same
 * read the page itself makes, and asks again until the forwarder says that it runs.
 */
export const CHANNELS = [
  { id: "bridge", name: "Codex 模型通道", running: (s: Snapshot) => s.bridge?.running === true, why: (s: Snapshot) => s.bridge?.lastError },
  { id: "workbuddy", name: "WorkBuddy 模型通道", running: (s: Snapshot) => s.chatProxy?.running === true, why: (s: Snapshot) => s.chatProxy?.lastError },
] as const;
interface Forwarder { running?: boolean; lastError?: string | null }
interface Snapshot { bridge?: Forwarder; chatProxy?: Forwarder }
/** Asks the host for the app's snapshot; `off` means that the app was turned off or removed. */
export type AskChannel = (id: string) => Promise<{ off: boolean; status: number; body: unknown }>;

/** How long a start may take (the host compiles the app first) before it is worth telling the user. */
const PATIENCE = 120_000;
const AGAIN = 60_000;

interface Row { state: "starting" | "running" | "off"; asking: boolean; next: number; reason: string | null }

export class ModelChannels {
  private readonly rows = new Map<string, Row>(CHANNELS.map((c) => [c.id, { state: "starting", asking: false, next: 0, reason: null }]));
  private readonly since: number;
  private stopped = false;
  constructor(private readonly ask: AskChannel, private readonly log: (msg: string) => void, private readonly now: () => number = Date.now) {
    this.since = now();
  }

  stop(): void { this.stopped = true; }

  /** Called with the company's own 15-second round; does nothing once both have answered. */
  async sync(): Promise<void> {
    await Promise.all(CHANNELS.map(async (channel) => {
      const row = this.rows.get(channel.id)!;
      if (this.stopped || row.state !== "starting" || row.asking || this.now() < row.next) return;
      row.asking = true;
      let reason: string;
      try {
        const answer = await this.ask(channel.id);
        if (this.stopped) return;
        const snapshot = ((answer.body as { snapshot?: Snapshot } | null)?.snapshot ?? {}) as Snapshot;
        if (answer.off) { row.state = "off"; row.reason = null; this.log(`${channel.name}：应用已停用，不启动`); return; }
        if (answer.status === 200 && channel.running(snapshot)) { row.state = "running"; row.reason = null; this.log(`${channel.name}已启动`); return; }
        reason = answer.status === 200 ? String(channel.why(snapshot) || "应用打开了，但本机转发没有运行").slice(0, 200) : `应用打不开（HTTP ${answer.status}）`;
      } catch {
        reason = "平台暂时没有回应";
      } finally { row.asking = false; }
      // Early refusals are the host still starting: ask again on the next round, later once a minute.
      row.next = this.now() - this.since < AGAIN ? 0 : this.now() + AGAIN;
      if (row.reason !== reason) this.log(`${channel.name}还没启动：${reason}`);
      row.reason = reason;
    }));
  }

  /** Channels that should run and still do not, once a normal start would be over. */
  down(): { id: string; name: string; reason: string; since: string }[] {
    if (this.now() - this.since < PATIENCE) return [];
    return CHANNELS.flatMap((c) => {
      const row = this.rows.get(c.id)!;
      return row.state === "starting" ? [{ id: c.id, name: c.name, reason: row.reason ?? "超过两分钟没有回应", since: new Date(this.since).toISOString() }] : [];
    });
  }
}
