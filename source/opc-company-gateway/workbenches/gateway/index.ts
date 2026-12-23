/**
 * Agent Gateway — the workbench module.
 *
 * `create` runs on every load of the workbench: it opens the loopback listener executors speak
 * to, keeps the gateway's own document in `state.json`, and answers the console's API. A reload
 * (an edit, a rollback) disposes the old listener through `effect` and opens a new one.
 */
import type { WorkbenchPackage } from "@prismshadow/penguin-server/plugin";
import { GatewayStore } from "./store.js";
import { GatewayServer } from "./server.js";
import { handleConsole } from "./console.js";
import { LocalDaemons } from "./local-daemons.js";
import { Personal } from "./personal.js";
// The public page is wired by the company plugin; naming it here keeps it in the checked build.
export { PublicShow } from "./public-show.js";
export { Tunnels, TUNNELS, readTunnels } from "./tunnels.js";

export default {
  modules: {
    Workbench: {
      create({ use, effect }) {
        const host = use.host;
        const store = new GatewayStore(host);
        const personal = new Personal(store);
        const server = new GatewayServer(store, () => store.dataDir);
        const daemons = new LocalDaemons({ log: (message) => store.log(message) });
        let disposed = false;
        let timer: ReturnType<typeof setInterval> | null = null;
        let daemonTimer: ReturnType<typeof setInterval> | null = null;

        void (async () => {
          try {
            await store.init();
            if (disposed) return;
            if(store.doc.settings.projectId==="default_project" && /[\\/]default_agent[\\/]/i.test(store.dataDir))personal.start();
            // Recovery comes before the listener: a workbench that was down while a lease ran
            // out must settle those assignments first, not serve a stale "in_progress".
            const recovered = await store.tick("gateway:load");
            if (recovered.changed) {
              store.log(
                `[agent-gateway] recovered on load: swept=${recovered.swept} runs=${recovered.reconciled}`,
              );
            }
            await server.start(store.doc.settings.port);
            if (disposed) {
              await server.stop();
              return;
            }
            // Leases, launch acknowledgements, approval windows and run reconciliation do not
            // wait for an executor to call in: the gateway keeps its own clock.
            timer = setInterval(() => {
              if (disposed) return;
              void store.tick().catch((err: unknown) => {
                store.log(`[agent-gateway] tick failed: ${String(err)}`);
              });
            }, 60_000);
            const info = server.info;
            store.log(
              `[agent-gateway] executor endpoint ${info.running ? info.baseUrl : "not listening"}${info.error ? ` (${info.error})` : ""}`,
            );
            // 本机执行器守护：插件随公司服务端加载时自动拉起（幂等，已在跑的不重复起），
            // 后台每 15 秒巡检一次，把意外掉线的补起来。设 AGENT_GATEWAY_LOCAL_DAEMONS=0 可关掉。
            if (process.env.AGENT_GATEWAY_LOCAL_DAEMONS !== "0") {
              void daemons.autostart();
              daemonTimer = setInterval(() => {
                if (disposed) return;
                void daemons.tick();
              }, 15_000);
            }
          } catch (err) {
            store.log(`[agent-gateway] start failed: ${String(err)}`);
          }
        })();

        effect(() => {
          disposed = true;
          personal.stop();
          if (timer !== null) clearInterval(timer);
          if (daemonTimer !== null) clearInterval(daemonTimer);
          void server.stop();
          // 方案甲：宿主停止（退出 / 重载）时，本机执行器守护一起停——服务端停了，执行器不假装在线。
          void daemons.stopAll();
        });

        return {
          api: {
            main: {
              async handle(req) {
                return await handleConsole(store, server, req, daemons, personal);
              },
            },
          },
        };
      },
    },
  },
} satisfies WorkbenchPackage;
