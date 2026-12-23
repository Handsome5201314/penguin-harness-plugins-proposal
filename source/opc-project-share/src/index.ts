import { Component } from "@prismshadow/penguin-core/plugin";
import type { Plugin } from "@prismshadow/penguin-core/plugin";
import { ProjectShareModule } from "./server.js";

/** 协作项目的入口图标。原来的「项目分享」已并入协作项目。 */
@Component({
  contributes: {
    "PluginLibraryModule.cards": [
      {
        id: "opc-project-share.card",
        title: "Shared Projects",
        titleZh: "协作项目",
        shortDescription: "Work on a project with people outside and their own AI, or send them one read-only link.",
        shortDescriptionZh: "和外面的人、各自的 AI 一起做项目，也能把文件做成只读链接发出去。",
        category: "productivity",
        icon: "icon.svg",
      },
    ],
  },
})
export class ProjectSharePlugin {}

export default { modules: [ProjectSharePlugin, ProjectShareModule] } satisfies Plugin;
