/** 应用中心的「协作项目」入口。协作项目本身是独立的 Docker 程序（apps/project-collab），这里只负责打开它，不转发任何请求。 */
import { Bind, Module, type ClassCtx } from "@prismshadow/penguin-core/plugin";
import { containedFile, uiFileResponse, type AppEnv } from "@prismshadow/penguin-server/plugin";
import { Hono } from "hono";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));

@Module({
  contributes: {
    "HttpModule.routes": [{ id: "OpcProjectShare.routes", prefix: "/api/project-share", auth: "user", order: 287 }],
    "WebModule.pages": [
      {
        id: "opc-project-share.page", key: "project-share", path: "/project-share", title: "Shared Projects", titleZh: "协作项目",
        nav: "none", admin: true, icon: "share-2", app: { order: 60 },
        renderer: { iframe: { src: "/api/project-share/ui/index.html", namespace: "project-share" } },
      },
    ],
    "SystemAppModule.apps": [{ id: "opc-project-share.app", app: "project-share" }],
  },
})
export class ProjectShareModule {
  @Bind("OpcProjectShare.routes") routes!: Hono<AppEnv>;

  setup(_ctx: ClassCtx) {
    const api = new Hono<AppEnv>();
    api.use("*", async (c, next) => {
      if (c.var.user.isAdmin !== true) return c.json({ error: { message: "只有管理员能从这里打开" } }, 403);
      await next();
    });
    api.get("/ui/*", async (c) => {
      const file = await containedFile(join(HERE, "ui"), c.req.path.split("/ui/")[1] ?? "");
      return file ? uiFileResponse(c, file) : c.notFound();
    });
    this.routes = api;
  }
}
