# 服务接口

页面只通过这一个挂载点访问服务端：

```
/api/projects/:projectId/agents/:agentId/workbenches/workbuddy/api/…
```

所有回答都是 JSON。成功 `{ ok: true, … }`；失败 `{ ok: false, error: { code, message, hint, details } }`（`hint` / `details` 可能为 `null`）。
访问令牌只保存在服务端状态里，**不会**出现在任何响应、日志或错误信息中。

## 快照与本机登录自动同步

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/snapshot`（或空路径） | `{ snapshot }`：设置、账号（`hasToken` 而非令牌）、当前账号、模型、目录状态、日志、换号记录、能力表、限制清单、本机登录扫描摘要、计数 |

`GET /snapshot` 会先只读扫描本机 WorkBuddy 登录文件并同步到账号池（同一工作台实例 8 秒内重复请求走缓存）；`POST /refresh` 与 `POST /checkin` 在开始前也会按同一节流同步一次。所有成功响应里的 `snapshot` 字段都带有最新一次扫描摘要。

本机登录扫描来源：

- `~/.workbuddy/auth/*.info`
- Windows：`%LOCALAPPDATA%/CodeBuddyExtension/Data/Public/auth/*.info`、`%APPDATA%/CodeBuddyExtension/Data/Public/auth/*.info`
- macOS：`~/Library/Application Support/CodeBuddyExtension/Data/Public/auth/*.info`
- Linux：`$XDG_CONFIG_HOME`（默认 `~/.config`）与 `$XDG_DATA_HOME`（默认 `~/.local/share`）下的 `CodeBuddyExtension/Data/Public/auth/*.info`
- 可选环境变量 `WORKBUDDY_AUTH_FILE` 指定单个登录文件、`WORKBUDDY_APP_EXECUTABLE` 指定 WorkBuddy 客户端可执行文件

Windows 新版客户端把 `accessToken` / `refreshToken` / `domain` / `uid` / `uin` / `enterpriseId` / `nickname` 等存成
`{$wbEncrypted: 1, envelope}`。服务端以 `ELECTRON_RUN_AS_NODE=1` 启动本机 WorkBuddy 客户端可执行文件，
调用它自己的 `electron_browser_workbuddy_storage.loggerGet()` 取得 `atRestSecretKey`，
再按字段 AAD 做 AES-256-GCM 解密（密钥哈希 SHA-256、keyId 为密钥哈希 SHA-256 的前 16 位十六进制）。
登录文件只读，不写回、不修改。

`Snapshot` 主要字段：

- `settings: { endpoints: { cn, intl }, timeoutMs, autoSwitch }`；`endpoints` 是用户填写的**自定义**地址，留空表示自动使用内置官方接口
- `accounts[]: { id, label, edition, priority, enabled, hasToken, status: active|idle|cooldown|needs_login|disabled, isActive, cooldownUntil, lastCheckedAt, lastError, addedAt, checkIn, source: manual|local, sourceId, nickname, uin, uid, domain, tokenExpiresAt, lastRefreshAt }`
- `models[]: { key, edition, id, name, creditMultiplier: number|null, imageSupported: boolean|null, imageEnabled, imageOverride, accountId, accountLabel, updatedAt }`
- `catalog: { cn, intl }: { state: never_fetched|ok|failed, lastFetchedAt, lastError, lastAccountId, lastAccountLabel, lastHttpStatus, modelCount }`
- `local: { scannedAt: string|null, detected, imported, errors: string[] }`（本机登录扫描摘要，`errors` 只包含不含令牌的文件级提示）
- `chatProxy: { running, port: number|null, baseUrl: string|null, provider, apiKey, requests, failovers, lastAt, lastModel, lastAccountLabel, lastError, legacyBridgeUrl }`（本地回环聊天代理状态；`GET /snapshot` 会先等代理监听就绪）
- `capabilities[]: { id, label, state: ready|not_configured|not_applicable, detail }`
- `limitations[]: { id, title, detail }`

## 重新扫描本机登录

| 方法 | 路径 | 请求 | 回答 |
| --- | --- | --- | --- |
| POST | `/desktop/scan` | `{ includeDismissed?: boolean }`（默认 false；查询串 `?includeDismissed=true` 亦可） | `{ scan: { scannedAt, supported, detected, added, updated, skippedDismissed, errors }, snapshot }` |

- 强制立即扫描本机 WorkBuddy 登录文件并同步账号池：
  - 新账号以 `source: "local"`、`id: "local-<sourceId>"` 加入并自动设为该版本当前账号（若该版本还没有可用当前账号）；
  - 已存在的本机账号更新令牌与账号信息（`nickname` / `uin` / `uid` / `domain` / `enterpriseId` / `tokenExpiresAt` / `lastRefreshAt`），保留用户改过的标签、优先级、启用状态和签到记录；
  - 令牌变化时清除 `needs_login` / 冷却 / 上次错误。
- `includeDismissed: true` 会清空已移除账号的忽略列表并把它们重新导入；被移除的本机账号默认记录在 `dismissedSources`，自动扫描不会再加回来。
- 同一个 `sourceId` 多份文件（live 文件名 `workbuddy-desktop.info` / `workbuddy-desktop-ai.info` 优先，其次 `lastRefreshTime`、再其次 `expiresAt`）只保留最新一条；同一账号出现在不同版本时按版本分开。
- `errors` 只给出文件名与通用原因（例如「加密字段解密失败」），绝不包含令牌或解密后的内容。

## 设置（自定义上游地址）

| 方法 | 路径 | 请求 | 回答 |
| --- | --- | --- | --- |
| POST | `/settings` | `{ endpoints?: { cn?: { catalogUrl, checkInUrl }, intl?: { catalogUrl, checkInUrl } }, timeoutMs?, autoSwitch? }` | `{ snapshot }` |

- 地址**留空表示自动使用内置 WorkBuddy 官方接口**（按账号版本与 `domain` 自动选择区域）；非空必须是 `http://` 或 `https://` 完整地址且不含用户名/密码，否则 400 `bad_url`。
- 某个版本的 `catalogUrl` 改变时（自定义 ↔ 自动或更换自定义地址），会清掉该版本旧地址留下的模型，并把目录状态设为 `never_fetched`。
- `timeoutMs` 限制在 1000–60000。

## 账号池

| 方法 | 路径 | 请求 | 回答 |
| --- | --- | --- | --- |
| POST | `/accounts` | `{ id?, label, edition: cn\|intl, priority?, token?, clearToken? }` | `{ id, snapshot }`；400 `label_required` / `bad_edition` / `too_many_accounts`（上限 24）；404 `no_account` |
| POST | `/accounts/:id/toggle` | `{ enabled?: boolean }` | `{ snapshot }`；404 `no_account` |
| POST | `/accounts/:id/activate` | — | `{ snapshot }`；404 `no_account`、409 `disabled` / `needs_login` / `cooldown` |
| DELETE | `/accounts/:id` | — | `{ snapshot }`；404 `no_account` |

- 手动新增的账号 `source: "manual"`；访问令牌最多保存 8192 字符。新账号默认启用；某个版本没有当前账号时自动选优先级最靠前的可用账号。
- 更新账号时 `token` 非空会替换令牌并清除 `needs_login` / 冷却状态；`clearToken: true` 清空令牌。
- 移除本机登录导入的账号（`source: "local"`）时，它的 `sourceId` 会记入 `dismissedSources`，自动扫描不再导入，直到调用 `/desktop/scan { includeDismissed: true }`。
- 移除账号时清掉它的令牌与签到记录；最近一次目录读数保留到下次刷新（日志会注明）。

## 模型图片输入开关

| 方法 | 路径 | 请求 | 回答 |
| --- | --- | --- | --- |
| POST | `/models/image` | `{ edition, modelId, enabled: boolean }` | `{ snapshot }`；400 `bad_model` / `bad_toggle`；404 `no_model` |

本地覆盖按 `${edition}:${modelId}` 保存；没有覆盖时默认跟随上游「不支持图片」为关闭，其余为开启。

## 刷新目录与积分倍率

| 方法 | 路径 | 请求 | 回答 |
| --- | --- | --- | --- |
| POST | `/refresh` | `{ edition: cn\|intl }` | `{ refreshed: { edition, count, accountLabel, switched }, snapshot }` |

失败码：

- 409 `busy`：该版本正在刷新；
- 400 `no_account`：没有可用账号（未启用 / 需要重新登录 / 冷却中 / 自动换号关闭且当前账号不可用）；
- 502 `refresh_failed`：上游失败。`error.hint` 按原因给出提示；失败不会清除上一次成功的模型目录。

内置官方接口（`endpoints[edition].catalogUrl` 为空时）：

- 国内版：`GET https://copilot.tencent.com/v3/config`，失败回退 `GET https://copilot.tencent.com/v2/enterprises/personal/models`；
- 国际版：`GET https://www.workbuddy.ai/v3/config`（`domain` 以 `codebuddy.ai` 结尾时为 `https://www.codebuddy.ai/v3/config`），分别以 CLI 渠道 UA `CLI/2.63.2 CodeBuddy/2.63.2` 与 App 渠道 UA `WorkBuddy/5.8.3` 读取后合并（CLI 优先，App 独有模型追加）；
- 请求头：`Authorization: Bearer <token>`、`Accept: application/json`、账号身份头（`X-User-Id`、`X-Enterprise-Id` + `X-Tenant-Id` 仅在两者都有时一起发送、`X-Domain`）；国内版带 `Origin` / `Referer: https://www.codebuddy.cn/` 与 `User-Agent: WorkBuddy/5.8.3 WorkBuddy/5.8.3 CLI/2.161.0`；国际版带 `X-Product: SaaS`、`X-Requested-With: XMLHttpRequest`；
- 响应信封 `{ code, msg, data }`：`code !== 0` 视为失败（认证/限流类错误可触发换号）；
- 目录解析：`data.models`（或数组/`models`/`items`/`list`/`entries`/`results`）；跳过 `disabled === true`、`maxInputTokens <= 0`、`maxOutputTokens <= 0` 的条目；`agents[name="cli"].models` 存在时按该清单顺序输出并去掉路由模型 `auto` / `default-model`；倍率读取 `credits`（如 `"x0.11"`、`"x0.79 credits"`）或常见倍率别名字段；图片支持读取 `disabledMultimodal === true ? false : supportsImages`（或 `supportsImage` / `vision` / `capabilities` 等别名）。

自定义目录地址（`endpoints[edition].catalogUrl` 非空时）：用 `GET` 加 `Authorization: Bearer <token>` 请求该地址，按通用字段别名解析，并同样识别 `{ code !== 0 }` 信封错误。通用目录形状：模型数组、`{ models }`、`{ items }`、`{ list }`、`{ entries }`、`{ results }`、`{ data: [] }`、`{ data: { models } }` 等；单次最多保留 500 个模型。

自动换号：候选账号按「当前账号优先 → 优先级数字小在前 → 添加时间早在前」排序；账号级失败（401/403、429、其他 HTTP 错误、网络错误、超时、信封认证/限流/服务端错误）会切到下一个候选，并在 `switches` 与 `logs` 里记录从谁换到谁及原因。解析/结构/超限失败不换号。

## 手动每日签到

| 方法 | 路径 | 请求 | 回答 |
| --- | --- | --- | --- |
| POST | `/checkin` | `{ accountId }` 或 `{ edition: cn\|intl, autoSwitch?: boolean }` | `{ already, accountId, accountLabel, message?, reward?, switched?, snapshot }` |

- 指定 `accountId`：只给这个账号签到，不换号；今天已经成功过会返回 `already: true`，不再请求上游。
- 指定 `edition`：从该版本当前账号开始（可换号，受设置里的 `autoSwitch` 控制）；账号级失败会换下一个可用账号。今天已经签到的账号会直接返回 `already: true`。
- 失败码：400 `no_account`；409 `busy` / `disabled` / `needs_login`；404 `no_account`；502 `checkin_failed`。
- `endpoints[edition].checkInUrl` 为空时使用内置官方签到接口：`POST {billingBase}/v2/billing/meter/daily-checkin`，国内版 `billingBase` 为 `https://www.codebuddy.cn`，国际版为对应官网域名（`https://www.workbuddy.ai` 或 `https://www.codebuddy.ai`）；请求体 `{}`，带 `Authorization`、`Accept`、`Content-Type: application/json`、`User-Agent: WorkBuddy/5.8.3`、`X-Requested-With: XMLHttpRequest`、`X-CodeBuddy-Request: 1`、`Accept-Language: zh-CN`、`Origin` / `Referer` 与身份头。
- 自定义签到地址非空时，改为 `POST` 到该地址（带 `Authorization: Bearer <token>`，请求体 `{}`）。
- 响应里 `code !== 0`、`ok: false` 或 `success: false` 视为失败；成功时返回的 `credit` / `credits` / `reward` / `points` / `amount` / `credit_num` 等数字会记为奖励，否则显示「—」。
- 不会创建定时任务或后台自动签到；本服务端也不会主动调用签到接口。

## 其他

| 方法 | 路径 | 回答 |
| --- | --- | --- |
| GET | `/logs?limit=50` | `{ logs }`（上限 120） |
| GET | `/limitations` | `{ limitations }` |

## 本地聊天代理（工作台服务端模块自带，不在上面 `/api` 挂载点下）

工作台服务端模块加载时会在 `127.0.0.1` 启动一个 OpenAI Chat Completions 兼容代理（默认端口 7385，被占用时依次尝试 7385–7409；环境变量 `WORKBUDDY_HUB_PROXY_PORT` 可指定起始端口，`WORKBUDDY_LEGACY_BRIDGE_URL` 可覆盖旧桥地址，默认 `http://127.0.0.1:7370`）。只监听回环地址；除 `/health` 外都需要 `Authorization: Bearer wb-hub-local`（兼容旧占位 `wb-local`）。

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/health` | 免鉴权健康检查 |
| GET | `/v1/models` | 目录里去重后的模型 id 列表（OpenAI `list` 形状） |
| POST | `/v1/chat/completions` | 对话请求；支持 `stream: true`（SSE）与 `stream: false`（聚合为 `chat.completion`）；`/models`、`/chat/completions` 为别名 |

- 模型选择：按 `doc.models` 查找拥有该模型 id 的版本（有当前可用账号的版本优先，其次国内版→国际版）；没有匹配版本返回 404，选定版本没有可用账号返回 503。
- 账号选择：与刷新/签到一致，当前账号优先 → 优先级 → 添加时间；自动换号关闭时只使用当前账号。账号级失败（认证/限流/服务端/其它）会写状态并自动换号，`auth` 标记 `needs_login`，`rate` 冷却 5 分钟；请求内容/渠道类失败不换号。
- 上游：`POST https://copilot.tencent.com/v2/chat/completions`（国内版）；国际版按 `domain` 使用 `https://www.workbuddy.ai` 或 `https://www.codebuddy.ai`，带 WorkBuddy CLI 风格请求头与账号令牌。
- 请求体规范化：强制 `stream: true`；`developer` 角色改为 `system`；缺少 system 消息时补默认系统提示；命中禁用开头时加中性头；对象形式的 `tool_choice` 转为字符串（`none` / `auto` / `required` / 函数名）；规范化工具 JSON Schema（tuple `items`、布尔 `exclusiveMinimum/Maximum`、`required` 字符串/去重、外部 `$ref`、surrogate pattern）；图片开关关闭时把图片 part 替换为文本提示。渠道限制 11128 时对同一账号依次做保守兜底重试。
- 响应：流式把上游 SSE 原样转发并补 `data: [DONE]\n\n`；非流式聚合 `content`、`reasoning_content`、`tool_calls`、`usage` 和 `finish_reason`。
- 旧模型 `workbuddy-cli` 原样转交给 `WORKBUDDY_LEGACY_BRIDGE_URL/v1/chat/completions`（带 `Authorization: Bearer wb-local`），让旧 CLI 桥配置继续可用。
- 不读取或返回任何账号令牌；上游错误信息截断后返回。不提供令牌自动刷新。

## Project 模型库同步（页面在浏览器里调用宿主 API）

「模型目录」页面加载后（代理运行且目录有模型时）自动、或点击「同步到模型库」手动执行，使用同源 cookie 调用宿主：

1. `GET /api/projects/:projectId/models` 读取现有模型表；
2. 非 `workbuddy` 行按字段重建（`provider`、`modelId`、`displayName`、`contextWindow`、`clientType`、`vision`、`maxTokens`、`fastMode`、`pricing`；省略 `apiKey`/`baseUrl`/`discount` 以保留原值），保留旧 `workbuddy-cli` 行；
3. 把工作台目录里的模型按 id 去重后作为 `workbuddy` 行加入（`displayName: 模型名`，`vision: 图片输入开启`），有变化时 `PUT /api/projects/:projectId/models { models }`（不带 `defaultModel` / `visionModel` / `toolModels` / `providers`，保留原设置）；
4. 若分组 provider 的 `baseUrl` 不等于当前代理地址、`clientType` 不是 `openai-chat` 或没有密钥，则 `PUT /api/projects/:projectId/models/providers/workbuddy { apiKey: "wb-hub-local", baseUrl, clientType: "openai-chat" }`。
