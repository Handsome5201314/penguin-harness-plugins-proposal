/**
 * The copy an external executor needs to onboard itself: a prompt to paste, a SKILL.md to
 * install, and the exact commands for its own shell. Generated per executor, so the address,
 * the executor id, the scopes and (when the console has just made one) the one-time enrollment
 * code are already filled in.
 */
import type { ExecutorKind, RunMode } from "./types.js";
import { EXECUTOR_KIND_LABELS, RUN_MODE_HINTS, RUN_MODE_LABELS } from "./types.js";

export interface OnboardingContext {
  baseUrl: string;
  orgId: string;
  projectId: string;
  executorId: string;
  executorName: string;
  kind: ExecutorKind;
  dirs: string[];
  enrollmentCode: string | null;
  heartbeatSeconds: number;
  leaseMinutes: number;
  runMode?: RunMode;
  eventWaitSeconds?: number;
  approvalRequired?: boolean;
}

const KIND_HINTS: Record<ExecutorKind, string> = {
  workbuddy:
    "WorkBuddy：用你自己的本地项目、Skills 与定时自动化（automations）访问这个 API；不需要 WorkBuddy 的 OAuth 本地助理能力，也不需要改动你的模型配置。",
  codex:
    "Codex：用你已有的 CLI / HTTP 客户端 / MCP 客户端接入；保留你自己的仓库、模型与项目环境，只把本 API 当成取任务的入口。",
  "claude-code": "Claude Code：把附带的 SKILL.md 放进你的技能目录，按技能里的循环调用 API。",
  "deepseek-harness": "DeepSeek Harness：通过 HTTP 或 MCP 包装层接入，保留自身运行时。",
  hermes: "Hermes：通过 HTTP 或 MCP 包装层接入，保留自身运行时。",
  custom: "其他执行器：任何能发 HTTP 请求的运行时都可以接入。",
};

const SKILL_NAME_BY_KIND: Record<ExecutorKind, string> = {
  workbuddy: "agent-gateway-workbuddy",
  codex: "agent-gateway-codex",
  "claude-code": "agent-gateway",
  "deepseek-harness": "agent-gateway",
  hermes: "agent-gateway",
  custom: "agent-gateway",
};

export interface Onboarding {
  kind: ExecutorKind;
  label: string;
  prompt: string;
  skillName: string;
  skill: string;
  examples: Array<{ label: string; language: string; code: string }>;
  notes: string[];
}

function curlExamples(ctx: OnboardingContext): Array<{ label: string; language: string; code: string }> {
  const base = ctx.baseUrl;
  const code = ctx.enrollmentCode ?? "<一次性接入码>";
  return [
    {
      label: "首次接入（换取令牌）",
      language: "bash",
      code: `curl -sS -X POST "${base}/v1/register" \\
  -H "Content-Type: application/json" \\
  -d '{"enrollmentCode":"${code}","device":"我的电脑","capabilities":["writing","research"],"version":"1.0.0"}'`,
    },
    {
      label: "心跳",
      language: "bash",
      code: `curl -sS -X POST "${base}/v1/heartbeat" \\
  -H "Authorization: Bearer $AGENT_GATEWAY_TOKEN" \\
  -H "Content-Type: application/json" \\
  -d '{"state":"idle","version":"1.0.0"}'`,
    },
    {
      label: "订阅任务事件（长轮询，有单立即返回）",
      language: "bash",
      code: `curl -sS "${base}/v1/events?since=0&wait=25" -H "Authorization: Bearer $AGENT_GATEWAY_TOKEN"`,
    },
    {
      label: "订阅任务事件（SSE）",
      language: "bash",
      code: `curl -N "${base}/v1/events/stream?since=0" -H "Authorization: Bearer $AGENT_GATEWAY_TOKEN"`,
    },
    {
      label: "查看已授权任务",
      language: "bash",
      code: `curl -sS "${base}/v1/tasks" -H "Authorization: Bearer $AGENT_GATEWAY_TOKEN"`,
    },
    {
      label: "原子领取",
      language: "bash",
      code: `curl -sS -X POST "${base}/v1/tasks/<assignmentId>/claim" \\
  -H "Authorization: Bearer $AGENT_GATEWAY_TOKEN" \\
  -H "Idempotency-Key: claim-<assignmentId>-<version>" \\
  -H "Content-Type: application/json" \\
  -d '{"expectedVersion": <version>, "externalSessionId": "<你起的会话 id>"}'`,
    },
    {
      label: "登记真实会话 id / 显式续租",
      language: "bash",
      code: `curl -sS -X POST "${base}/v1/tasks/<assignmentId>/session" \\
  -H "Authorization: Bearer $AGENT_GATEWAY_TOKEN" -H "Content-Type: application/json" \\
  -d '{"externalSessionId":"<会话 id>","note":"codebuddy --session-id"}'
curl -sS -X POST "${base}/v1/tasks/<assignmentId>/lease" \\
  -H "Authorization: Bearer $AGENT_GATEWAY_TOKEN"`,
    },
    {
      label: "申请人工确认（不占租约）",
      language: "bash",
      code: `curl -sS -X POST "${base}/v1/tasks/<assignmentId>/approval" \\
  -H "Authorization: Bearer $AGENT_GATEWAY_TOKEN" -H "Content-Type: application/json" \\
  -d '{"reason":"成果已写好，按公司规则需人工确认后提交","summary":"<一句话预览>"}'
curl -sS "${base}/v1/tasks/<assignmentId>/approval?wait=25" -H "Authorization: Bearer $AGENT_GATEWAY_TOKEN"`,
    },
    {
      label: "上报进度（同时续租）",
      language: "bash",
      code: `curl -sS -X POST "${base}/v1/tasks/<assignmentId>/progress" \\
  -H "Authorization: Bearer $AGENT_GATEWAY_TOKEN" \\
  -H "Content-Type: application/json" \\
  -d '{"text":"已完成资料收集，正在写初稿","percent":40}'`,
    },
    {
      label: "提交成果",
      language: "bash",
      code: `curl -sS -X POST "${base}/v1/tasks/<assignmentId>/result" \\
  -H "Authorization: Bearer $AGENT_GATEWAY_TOKEN" \\
  -H "Idempotency-Key: result-<assignmentId>" \\
  -H "Content-Type: application/json" \\
  -d '{"summary":"交付一份 1200 字的方案初稿，并附数据来源清单","artifacts":[{"path":"<artifactDir>/draft.md","note":"初稿"}],"links":[],"usage":{"minutes":25,"costUsd":0,"tokens":0}}'`,
    },
    {
      label: "取出验收 / 返工意见",
      language: "bash",
      code: `curl -sS "${base}/v1/tasks/<assignmentId>/feedback" -H "Authorization: Bearer $AGENT_GATEWAY_TOKEN"`,
    },
  ];
}

function powerShellExamples(ctx: OnboardingContext): Array<{ label: string; language: string; code: string }> {
  const base = ctx.baseUrl;
  const code = ctx.enrollmentCode ?? "<一次性接入码>";
  return [
    {
      label: "首次接入（PowerShell）",
      language: "powershell",
      code: `$body = @{ enrollmentCode = "${code}"; device = $env:COMPUTERNAME; capabilities = @("writing","research"); version = "1.0.0" } | ConvertTo-Json
Invoke-RestMethod -Method Post -Uri "${base}/v1/register" -ContentType "application/json" -Body $body`,
    },
    {
      label: "心跳与取任务（PowerShell）",
      language: "powershell",
      code: `$h = @{ Authorization = "Bearer $env:AGENT_GATEWAY_TOKEN" }
Invoke-RestMethod -Method Post -Uri "${base}/v1/heartbeat" -Headers $h -ContentType "application/json" -Body '{"state":"idle"}'
(Invoke-RestMethod -Uri "${base}/v1/tasks" -Headers $h).data.tasks`,
    },
  ];
}

export function buildOnboarding(ctx: OnboardingContext): Onboarding {
  const label = EXECUTOR_KIND_LABELS[ctx.kind];
  const base = ctx.baseUrl;
  const codeLine = ctx.enrollmentCode
    ? `一次性接入码（30 分钟内有效，只能兑换一次）：${ctx.enrollmentCode}`
    : "一次性接入码：由公司在控制台为这个执行器重新签发后，填在这里。";
  const dirs = ctx.dirs.length > 0 ? ctx.dirs.join("、") : "（未设置）";

  const prompt = `你是 AI 新青年 OPC 的外部执行器「${ctx.executorName}」（类型：${label}，ID：${ctx.executorId}）。
公司用 PenguinHarness 做经营管理，原生工单是业务任务的唯一事实来源；你通过「公司总控台」（Agent Gateway）领取分配给自己的工单，执行并回传成果。

## 连接
- 服务地址：${base}
- ${codeLine}
- 组织：${ctx.orgId} · 项目：${ctx.projectId}
- 你的授权目录：${dirs}

## 第一步：换取令牌（只做一次）
POST ${base}/v1/register
{"enrollmentCode":"<接入码>","device":"<你的设备名>","capabilities":["<能力1>","<能力2>"],"version":"<你的版本>"}
返回 data.token —— 只显示这一次，请保存到你自己的环境变量 AGENT_GATEWAY_TOKEN，不要写进代码仓库或日志。
之后所有请求都带：Authorization: Bearer $AGENT_GATEWAY_TOKEN

## 运行模式
公司把你配成「${RUN_MODE_LABELS[ctx.runMode ?? "event"]}」（${ctx.runMode ?? "event"}）：${RUN_MODE_HINTS[ctx.runMode ?? "event"]}
- 事件触发 / 会话恢复：保持一条 ${ctx.eventWaitSeconds ?? 25} 秒的长轮询 GET /v1/events?since=<cursor>&wait=${ctx.eventWaitSeconds ?? 25}，有事件立即返回；也可改用 SSE：GET /v1/events/stream?since=<cursor>。
- 人工按需启动：平时不拉取也没关系，公司点「立即启动」后事件流会出现 task.launch。
- 定时拉取：按自己的间隔轮询 GET /v1/tasks。
${ctx.approvalRequired ? "- 你的执行器开了「人工确认闸门」：成果必须先申请审批，拿到 approvalToken 才能提交。\n" : ""}
## 工作循环
1. 启动时：GET /v1/me 确认身份、授权范围与运行模式。
   WorkBuddy 和 Codex 与 CEO 使用同一公司卡业务权限。需要公司协作时可 GET /v1/company/card 查看获授权的公司卡和本人申请。POST /v1/company/requests 提交 {"peer":"公司卡编号","goal":"脱敏目标","criteria":"验收标准"}，待公司确认。按 collaborations 中已确认事项处理，通过同一请求地址提交 {"operation":"deliver","id":"请求编号","result":"脱敏成果"} 或由发起人提交 {"operation":"assess","id":"请求编号","decision":"通过或返工"}。执行器正式派单仍须走领取、交付协议。
2. 每 ${ctx.heartbeatSeconds} 秒：POST /v1/heartbeat {"state":"idle|busy","version":"..."}（同时续租并回收过期任务）。
3. 等任务：长轮询 /v1/events（事件：task.assigned、task.launch、task.rework、task.cancelled）。收到就立刻起会话，不要等下一次定时。
4. 领取：POST /v1/tasks/<assignmentId>/claim {"expectedVersion":<version>,"externalSessionId":"<你的会话 id>"}
   —— 原子领取，返回 ticket、验收标准、artifactDir、租约、externalRunId；重试时带上同一个 externalRunId 是幂等的。
5. 起会话后如会话 id 是运行时分配的：POST /v1/tasks/<assignmentId>/session {"externalSessionId":"..."} 把 externalRunId 和真实 session id 绑起来。
6. 执行中：POST /v1/tasks/<assignmentId>/lease 显式续租（长任务别靠 progress 兼职）；需要留痕再发 progress。
7. 完成：POST /v1/tasks/<assignmentId>/result {"summary":"...","artifacts":[...],"links":[],"usage":{...},"expectedVersion":<version>,"approvalToken":"<如需>"}
   —— 版本不符会 409 且不写任何东西；这就是「过期成果不落到新任务」的保证。
8. 需要人拍板：POST /v1/tasks/<assignmentId>/approval {"reason":"...","summary":"..."} → 任务进入「待人工审批」，不占租约；用 GET /v1/tasks/<assignmentId>/approval?wait=25 等批准，批准后带上一次性 approvalToken 再提交。
9. 等验收：GET /v1/tasks/<assignmentId>/feedback —— 通过即结束；返工时任务回到待办（会话恢复模式会给你 resumeSessionId，续用原会话）。
10. 做不了：POST /v1/tasks/<assignmentId>/failure {"reason":"..."}，写清卡在哪。

## 必须遵守
- 只做 GET /v1/tasks 返回给你的任务；不要枚举或访问公司的组织配置、其他执行器、未授权工单。
- 不要伪造成本或耗时：usage 填真实的分钟数与自己实际产生的费用，没有就是 0。
- 文件只写进领取时返回的 artifactDir，或你的授权目录；不要写到别处。
- 租约 ${ctx.leaseMinutes} 分钟，超时任务会被自动回收重派；长任务靠 progress 续租。
- 会改动状态的请求带 Idempotency-Key，重试不会重复提交。
- 你保有自己的模型、Skills、记忆和项目环境，不需要替换成公司的配置。
- 你的输出要能被验收：对得上 ticket 的验收标准，把关键产物写成文件或链接。

## 接入方式
${KIND_HINTS[ctx.kind]}`;

  const skillName = SKILL_NAME_BY_KIND[ctx.kind];
  const skill = `---
name: ${skillName}
description: 从 AI 新青年 OPC 的公司总控台（Agent Gateway）领取原生工单、执行并回传成果。当用户提到「公司总控台 / 接入中心 / Agent Gateway / 领取公司任务」时使用。
version: 2026.12.13.2
---

# Agent Gateway 接入

公司用 PenguinHarness 管理经营，原生工单是唯一事实来源。你通过本接口领取分配给自己的工单。

## 配置
- 网关地址：${base}
- 令牌：环境变量 AGENT_GATEWAY_TOKEN（首次用一次性接入码换取，只显示一次，不要写进仓库）

## 循环
1. \`GET /v1/me\` 看身份、运行模式与事件地址。
2. 等任务：\`GET /v1/events?since=<cursor>&wait=25\`（长轮询，有单立即返回）或 \`GET /v1/events/stream?since=<cursor>\`（SSE）。没有事件时只占一条连接，不加载模型。
3. \`POST /v1/tasks/<id>/claim {"expectedVersion":<version>,"externalSessionId":"<会话 id>"}\` 原子领取；重试带同一个 \`externalRunId\` 是幂等的。
4. 会话 id 由运行时分配时，\`POST /v1/tasks/<id>/session\` 回填；长任务用 \`POST /v1/tasks/<id>/lease\` 续租。
5. 需要人确认：\`POST /v1/tasks/<id>/approval\`，等批准后用一次性 \`approvalToken\` 提交。
6. \`POST /v1/tasks/<id>/result\` 带 \`expectedVersion\` 提交 summary 与 artifacts（真实耗时/成本）。
7. \`GET /v1/tasks/<id>/feedback\` 取验收意见；返工则重新 claim 后再提交。
8. 做不了用 \`POST /v1/tasks/<id>/failure\` 说明原因，不要静默放弃。

## 边界
- 只处理返回值里属于你的任务；不访问组织配置、其他执行器、未授权工单。
- 只写 artifactDir 或授权目录；不伪造 usage。
- 令牌只放环境变量；撤销后立即停止调用。
`;

  return {
    kind: ctx.kind,
    label,
    prompt,
    skillName,
    skill,
    examples: [...curlExamples(ctx), ...powerShellExamples(ctx)],
    notes: [
      "有任务就推送事件（GET /v1/events 长轮询或 /v1/events/stream SSE），不必等下一次定时；空闲时只占一条连接，不消耗模型额度。",
      "人工确认闸门：成果可以先进「待人工审批」，这个等待不占租约；批准后拿一次性 approvalToken 提交，版本不符会 409 且不写任何东西。",
      "MCP 包装层在 v1 尚未实现，HTTP API 已是稳定协议；需要 MCP 时可在执行器侧用 20 行 stdio 适配器包一层（工具清单见协议文档第 9 节）。",
      "网关只监听 127.0.0.1，外部执行器与公司服务在同一台机器上才能访问；跨机器接入需要另行批准的隧道方案。",
      `令牌在控制台只显示一次；遗失就在控制台重新签发接入码，旧令牌在重新注册后立即失效。`,
    ],
  };
}
