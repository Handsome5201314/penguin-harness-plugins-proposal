import { Component } from "@prismshadow/penguin-core/plugin";
import type { Plugin } from "@prismshadow/penguin-core/plugin";

/**
 * 模型接入（WorkBuddy Model Hub）— 参考 dsh-connect-workbuddy 的原生二次开发版本。
 *
 * 它是公司插件库里的原生服务端模块 + 工作台：账号池、目录刷新、积分倍率、
 * 逐模型图片输入开关、手动每日签到都保存在本机服务端。它不依赖 DeepSeek Harness
 * 运行时，也不假装能并入 DSH 的模型目录；做不到的部分在工作台和 docs 里如实写明。
 * Codex 订阅的界面也在这个工作台里，后台仍是 subscription-bridge 的 bridge 工作台。
 */
@Component({
  contributes: {
    "PluginLibraryModule.cards": [
      {
        id: "workbuddy-model-hub.card",
        title: "Model Access",
        titleZh: "模型接入",
        shortDescription:
          "One place for the company's models: the local Codex subscription plus the WorkBuddy account pool, with connection status, quotas, credit multipliers, image-input switches and manual daily check-in.",
        shortDescriptionZh:
          "公司模型的统一入口：本机 Codex 订阅，加上 WorkBuddy 国内版/国际版账号池；一页看连接状态、配额、积分倍率、图片输入开关与手动每日签到。",
        category: "productivity",
        icon: "icon.svg",
      },
    ],
    "PluginLibraryModule.workbenches": [
      { id: "workbuddy-model-hub.workbuddy", name: "workbuddy", path: "workbenches/workbuddy" },
    ],
  },
})
export class WorkbuddyModelHubPlugin {}

export default { modules: [WorkbuddyModelHubPlugin] } satisfies Plugin;
