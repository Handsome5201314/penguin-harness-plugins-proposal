# Extending Company Mode to external AI tools

**A plugin contribution proposal for PenguinHarness**

Public review package: **<https://github.com/Handsome5201314/penguin-harness-plugins-proposal>**

## About the author

I'm **Shuaishuai Li** (李帅帅 / Alan Li), a pediatric resident physician at a tertiary hospital in
Beijing and an AI product founder. My personal site is **<https://xiaozhiserver.cloud/>**; my
GitHub handle is **[Handsome5201314](https://github.com/Handsome5201314)**.

I build practical AI tools from clinical and educational workflows and document the process in
public ("Build in Public"): pediatric pocket references, clinical AI scales, patient-facing
tools, and more recently **AI New Youth OPC**, a small company run with penguin agents. I care
about tools that an individual developer or a single clinician can actually run, own and
iterate on.

## Why these plugins, and why Company Mode

PenguinHarness already turns a Project's agents into a company ("Company Mode"). In daily use I
hit one boundary again and again: **the company ends at the installation**. People and AI tools
outside it — a WorkBuddy or Codex subscription, a teammate's Claude Code, an outside
collaborator's own assistant — could not easily take part.

I built three native plugins around that boundary. Together they let an agent company **bring
in external AI tools, bring in model subscriptions, and bring in outside collaborators and
their AIs** — which matters most to individual developers, who rarely work inside one vendor's
walled garden.

| # | Plugin (local name, version) | What it does | Role in Company Mode |
| --- | --- | --- | --- |
| 1 | **Company Control Console** (`opc-company-gateway`, 3.11.0) | Registers external executors (WorkBuddy, Codex, Claude Code, …), pairs each with a one-time code, issues per-executor bearer tokens (stored as SHA-256), dispatches native tickets with lease / claim / return, enforces budget and circuit-breaker checks, and requires owner confirmation before starting paid work. Includes a workbench for organization, tickets, company cards, personal entry and onboarding. | Lets external AI tools join the company with a scoped identity and take real work through the same ticket and acceptance flow as internal agents. |
| 2 | **Model Access** (`workbuddy-model-hub`, 0.1.0) | Brings WorkBuddy CN / international subscriptions into a Project: account pool with priority and automatic failover, per-model credit multipliers read from the official model catalog, per-model image-input switches, manual daily check-in, and a local OpenAI-compatible proxy on `127.0.0.1` that syncs the catalog into the Project model table. Reads local WorkBuddy login state read-only; tokens never leave the server or appear in responses. | Lowers the cost of entry for individual developers who already pay for a model subscription, without building another billing system. |
| 3 | **Project Collaboration** (`opc-project-share` 0.3.0 + `project-collab` 0.4.0) | A multi-user project space (Docker app, Python / Starlette / SQLite) with activity, plans (board / list / gantt / calendar), tasks, files and read-only share links. Each member can attach their own AI through a scoped MCP endpoint (Streamable HTTP, per-person token, no destructive tools). The entry plugin opens it from the App Center. | Lets people outside the PenguinHarness installation — and their own AIs — work on a company project without access to the company's tickets, files or internal agents. |

All three are built on PenguinHarness' native plugin model (server module + workbench for the
first two; entry plugin + standalone app for the third), not as forks of the host. They run
daily on my own instance.

### Scope snapshot

| Folder | Files (source) | Approx. lines | Notes |
| --- | --- | --- | --- |
| `source/opc-company-gateway/` | 85 | ~30,800 | TypeScript + React workbench; largest part is the domain store and workbench UI |
| `source/workbuddy-model-hub/` | 26 | ~10,700 | TypeScript + React workbench; includes WorkBuddy CN/international adapters and local chat proxy |
| `source/opc-project-share/` | 6 | ~210 | Thin entry plugin that opens the collaboration app |
| `source/project-collab/` | 14 | ~3,000 | Python app, static front end, tests, sanitized compose example |

## What is in this package

- `screenshots/` — three App Center icons and four UI screenshots (gateway home, model access
  overview, collaboration share dialog, collaboration tab in the gateway).
- `source/` — sanitized source snapshot of all three plugins.
- `README.md` — package contents and sanitization notes.

**Sanitization:** internal domains, absolute local paths, server IP addresses, SSH / tunnel
configuration, deployment scripts, credential-bearing files and personal contact details were
removed or replaced; large UI background images and unit tests were omitted. The full working
tree is available on request or in a follow-up PR.

## Maturity and what I am asking for

The code is **working software, but not upstream-ready**. Concretely:

- Comments, UI strings and error messages are largely Chinese; the repository works in English.
- Package names, folder layout, wording and defaults are specific to my installation; some
  paths and URLs are placeholders after sanitization.
- It has not been through the repository's quality gates (test layout, changelog pairs with
  zh/en entries, prettier / typecheck, plugin versioning, RFC process).
- The snapshot is MIT; upstream packages are Apache-2.0.

**Questions for the maintainers**

1. Is external-AI / "bring your own agent" onboarding interesting as part of **Company Mode**?
   If so, which plugin should come first?
2. Which route do you prefer: a PR into `plugins/*`, an entry in the plugin index with a
   GitHub Release (as described in `plugins/README.md`), or a separate community repository?
3. For Model Access: is local, read-only WorkBuddy account-pool integration acceptable, or
   should that be kept as an external plugin / separate repo?
4. Should I write a design RFC under `rfcs/` before any code PR?

**What I can commit to as a contributor**

- Split the work into focused, reviewable PRs and follow `.github/CONTRIBUTING.md` (English
  code/comments, tests, changelog pair, green CI, one topic per PR).
- Start with whichever plugin the maintainers find most useful, and adapt it to the repo's
  naming, packaging and Apache-2.0 licensing.
- Keep a human in the loop — this is my own work, not an automated PR; I'd like to become a
  long-term contributor to the project.

## Screenshots

| File | Shows |
| --- | --- |
| `01-company-console-icon.png` | App Center icon: 公司总控台 (Company Control Console) |
| `02-model-access-icon.png` | App Center icon: 模型接入 (Model Access) |
| `03-project-collab-icon.png` | App Center icon: 协作项目 (Project Collaboration) |
| `04-company-console-home.jpg` | Company Control Console home: pending decisions, active work, pixel office |
| `05-model-access-overview.jpg` | Model Access overview: Codex subscription + WorkBuddy, both connected |
| `06-project-collab-share-dialog.jpg` | Sharing a company project into Project Collaboration |
| `07-project-collab-gateway-tab.jpg` | Collaboration tab inside Company Control Console |

## Contact

- GitHub: <https://github.com/Handsome5201314>
- Personal site: <https://xiaozhiserver.cloud/>
- Email: 494559683@qq.com
- Location: Beijing, China

---

## 中文摘要（附）

我是**李帅帅（Alan Li）**，北京三甲医院儿科住院医生、AI 产品发起人，个人网站
<https://xiaozhiserver.cloud/>，GitHub [Handsome5201314](https://github.com/Handsome5201314)。我在
PenguinHarness 上搭了一个用智能体运转的小公司（AI 新青年 OPC），并做了三个原生插件：

1. **公司总控台**（`opc-company-gateway`）：让外部 AI 工具（WorkBuddy、Codex、Claude Code 等）通过一次性
   配对接入公司，以受审计的身份领取原生工单、回传成果、接受验收，并受预算与人工确认约束。
2. **模型接入**（`workbuddy-model-hub`）：把 WorkBuddy 国内版 / 国际版订阅接入 Project（账号池、积分倍率、
   图片开关、失败换号、手动签到、本机 OpenAI 兼容代理）。登录读取只读、本机，不把令牌回传页面。
3. **协作项目**（`opc-project-share` + `project-collab`）：多人项目空间，成员可接入自己的 AI（受限 MCP），
   也能把选定文件做成只读分享链接。

**诉求**：希望这些插件能并入**公司模式（Company Mode）**，支持外部 AI 工具加入，打通生态，让个人开发者
更容易把「自己的 AI」带进 PenguinHarness 的公司流程。附件的审阅包已脱敏（内部域名、路径、服务器 IP、部署
脚本、凭据与个人联系方式都已移除或替换），大图与单测未附。代码目前是可用但未达到上游标准的原型，我可以按
仓库规范拆成聚焦的 PR（英文、测试、changelog、Apache-2.0），想先请教维护者最值得先做哪一个、走哪条路径。
