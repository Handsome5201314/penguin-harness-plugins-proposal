/**
 * The showcase for people outside the company. It listens on this computer only, answers five fixed
 * addresses, takes no input and knows no login: there is nothing behind it to reach. A reverse proxy may
 * publish `/show/` from this port; nothing else of the company answers here.
 */
import { createServer, type Server } from "node:http";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { showcase } from "./showcase.js";
import type { GatewayStore } from "./store.js";

export const SHOW_PORT = 17370;
const FILES: Record<string, [string, string]> = {
  "/show/": ["index.html", "text/html; charset=utf-8"], "/show/app.js": ["app.js", "text/javascript; charset=utf-8"],
  "/show/scene.css": ["scene.css", "text/css; charset=utf-8"], "/show/hq.jpg": ["hq.jpg", "image/jpeg"],
};
/** Any number of onlookers cost one look at the office in this time. */
const SHARED_MS = 3000;

export class PublicShow {
  private http: Server | null = null;
  private look: { at: number; body: Promise<string> } | null = null;

  constructor(private readonly store: GatewayStore, private readonly root: string, private readonly port = SHOW_PORT) {}

  get running(): boolean { return this.http?.listening === true; }

  /** Follows the owner's switch. */
  sync(): void {
    if (!this.store.doc.settings.showcasePublic) this.stop();
    else if (!this.http) this.start();
  }
  stop(): void {
    this.http?.close();
    this.http?.closeAllConnections();
    this.http = null;
  }

  private state(): Promise<string> {
    if (!this.look || Date.now() - this.look.at > SHARED_MS) {
      const office = this.store.office;
      this.look = { at: Date.now(), body: (async () => {
        if (!office) throw Error("closed");
        return JSON.stringify(showcase(await office.view(true), (await this.store.tickets()).tickets));
      })() };
    }
    return this.look.body;
  }

  private start(): void {
    const http = createServer({ requestTimeout: 10_000, headersTimeout: 8000, maxHeaderSize: 8192 }, (req, res) => {
      const path = (req.url ?? "").split("?")[0]!, file = Object.hasOwn(FILES, path) ? FILES[path]! : null;
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("Referrer-Policy", "no-referrer");
      res.setHeader("X-Robots-Tag", "noindex");
      res.setHeader("Content-Security-Policy", "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
      const end = (status: number, type: string, body: string | Buffer, keep = "no-store"): void => {
        res.writeHead(status, { "content-type": type, "cache-control": keep });
        res.end(req.method === "HEAD" ? undefined : body);
      };
      if (req.method !== "GET" && req.method !== "HEAD") return end(405, "text/plain", "");
      if (path === "/show/state")
        return void this.state().then((body) => end(200, "application/json; charset=utf-8", body), () => end(503, "application/json", "{}"));
      if (!file) return end(404, "text/plain", "");
      try { end(200, file[1], readFileSync(join(this.root, file[0])), "public, max-age=300"); } catch { end(404, "text/plain", ""); }
    });
    http.maxConnections = 128;
    http.on("error", () => { this.store.log("展示页监听失败，请检查端口 " + this.port); if (this.http === http) this.http = null; });
    this.http = http;
    http.listen(this.port, "127.0.0.1");
  }
}
