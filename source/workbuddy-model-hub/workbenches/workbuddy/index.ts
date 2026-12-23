/**
 * WorkBuddy 模型接入 — 工作台服务端模块入口。
 *
 * 模块随公司插件库加载；状态只保存在宿主交给这个工作台的 state.json 里，
 * 页面只通过 `api.main` 访问，不直接接触凭据或上游地址。
 */
import type { WorkbenchPackage } from "@prismshadow/penguin-server/plugin";
import { handleApi, rescanLocalLogin } from "./api.js";
import type { HubRuntime } from "./api.js";
import { startChatProxy } from "./chat-proxy.js";
import { HubStore } from "./store.js";

export default {
  modules: {
    Workbench: {
      create({ use, effect }) {
        const store = new HubStore(use.host);
        const runtime: HubRuntime = {
          refreshing: new Set(),
          checkingIn: new Set(),
          lastLocalScanAt: 0,
          localScan: null,
          scanningLocal: false,
          chatProxy: null,
        };
        const proxy = startChatProxy(store, (force) => rescanLocalLogin(store, runtime, force));
        runtime.chatProxy = proxy;
        effect(() => {
          void proxy.close();
        });
        return {
          api: {
            main: {
              async handle(req) {
                return await handleApi(store, runtime, req);
              },
            },
          },
        };
      },
    },
  },
} satisfies WorkbenchPackage;
