import { Component } from "@prismshadow/penguin-core/plugin";
import type { Plugin } from "@prismshadow/penguin-core/plugin";

/**
 * Agent Gateway — the company's door for external agents.
 *
 * The package is one workbench (`gateway`) that carries the whole app: a console for
 * registering external executors, handing them native PenguinHarness tickets and
 * collecting what they deliver. The server side of the workbench owns the executor
 * protocol (a loopback listener with its own credentials), the app keeps only the
 * mapping and run records, and native tickets stay the single source of truth.
 */
@Component({
  contributes: {
    "PluginLibraryModule.cards": [
      {
        id: "agent-gateway.card",
        title: "Agent Gateway",
        titleZh: "公司总控台",
        shortDescription:
          "Bring your own agent: register external executors, give them native tickets, collect and review results.",
        shortDescriptionZh:
          "外部智能体统一接入：注册执行器、分发原生工单、回收成果并验收返工。",
        category: "productivity",
        icon: "icon.svg",
      },
    ],
    "PluginLibraryModule.workbenches": [
      { id: "agent-gateway.gateway", name: "gateway", path: "workbenches/gateway" },
    ],
  },
})
export class AgentGatewayPlugin {}

export default { modules: [AgentGatewayPlugin] } satisfies Plugin;
