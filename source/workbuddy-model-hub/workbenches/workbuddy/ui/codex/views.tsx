/**
 * Codex 订阅的三个页面：模型目录、配额读数、连接与边界。
 *
 * 只展示真实读数：本机 Codex 登录摘要（不含令牌与邮箱）、上游模型目录、限流窗口。
 * 原「接入总览」里的通道图、关键数字和能力对照都放在「连接与边界」。
 */
import { Badge, Callout, EmptyState, Icon, KvCard, LogList, SyncNotice, fmtTime } from "../components.js";
import type { Tone } from "../components.js";
import type { SyncState } from "../project-models.js";
import { connectionState, fmtContext, fmtDuration, fmtKind, fmtPlan, fmtWindow } from "./format.js";
import type { CodexModelDoc, QuotaWindowView, Snapshot } from "./types.js";
import type { CodexBusy, CodexEngine } from "./use-codex.js";

export interface CodexPageProps {
  engine: CodexEngine;
  snapshot: Snapshot;
}

/* ------------------------------------------------------------------ shared buttons */

function RereadButton({ busy, label, primary, onClick }: { busy: CodexBusy | null; label: string; primary: boolean; onClick: () => void }) {
  return (
    <button type="button" className={`wb-btn ${primary ? "wb-btn-primary" : "wb-btn-ghost"}`} onClick={onClick} disabled={busy !== null}>
      <Icon name="refresh" size={14} />
      {busy === "reload" ? "读取中…" : label}
    </button>
  );
}

function SyncButton({ snapshot, sync, primary, onClick }: { snapshot: Snapshot; sync: SyncState; primary: boolean; onClick: () => void }) {
  const syncing = sync.state === "syncing";
  return (
    <button
      type="button"
      className={`wb-btn ${primary ? "wb-btn-primary" : "wb-btn-ghost"}`}
      onClick={onClick}
      disabled={syncing || snapshot.models.length === 0 || !snapshot.bridge.running}
      title="把 Codex 模型目录写进 Project 模型库的 codex 分组；之后在智能体对话的模型选择器里就能选到"
    >
      <Icon name="sync" size={14} />
      {syncing ? "同步中…" : "同步到模型库"}
    </button>
  );
}

/* ------------------------------------------------------------------ models */

function ModelRow({ model }: { model: CodexModelDoc }) {
  return (
    <li className="cx-model-row">
      <div className="cx-model-main">
        <div className="cx-model-title">
          <span className="cx-model-name">{model.name}</span>
          <span className="cx-model-id wb-mono">{model.id}</span>
          {model.vision ? (
            <span className="wb-chip">
              <Icon name="eye" size={11} />
              视觉
            </span>
          ) : null}
        </div>
        {model.description ? <div className="cx-model-desc">{model.description}</div> : null}
        <div className="cx-model-meta">
          <span>
            <Icon name="bolt" size={11} /> 上下文 {fmtContext(model.contextWindow)}
          </span>
          <span>
            <Icon name="clock" size={11} /> 默认推理 {model.defaultEffort ?? "—"}
          </span>
        </div>
      </div>
      <div className="cx-efforts" aria-label="支持的推理档位">
        {model.reasoningEfforts.length === 0 ? (
          <span className="wb-muted-line">未声明推理档位</span>
        ) : (
          model.reasoningEfforts.map((effort) => (
            <span key={effort} className="cx-effort" data-default={effort === model.defaultEffort ? "true" : "false"}>
              {effort}
            </span>
          ))
        )}
      </div>
    </li>
  );
}

export function CodexModelsView({ engine, snapshot }: CodexPageProps) {
  const { models, catalog, auth, bridge } = snapshot;
  return (
    <section className="wb-page" aria-label="Codex 模型目录">
      <div className="wb-page-head">
        <div>
          <h1 className="wb-page-title">Codex 模型目录</h1>
          <p className="wb-page-sub">
            用本机 Codex 订阅读取上游可见的模型（名称、上下文、视觉输入与推理档位），并保留最近一次成功读数；同步时写入 Project 模型库的{" "}
            <code>codex</code> 分组。
          </p>
        </div>
        <div className="wb-page-actions">
          <RereadButton busy={engine.busy} label="刷新目录" primary onClick={engine.rereadLogin} />
          <SyncButton snapshot={snapshot} sync={engine.sync} primary={false} onClick={engine.syncModels} />
        </div>
      </div>

      <SyncNotice sync={engine.sync} />

      {catalog.lastError ? (
        <Callout tone="warn" icon="alert" title="最近一次目录读取失败">
          {catalog.lastError}
          {models.length > 0 ? " 下面仍显示上一次成功读取的目录。" : ""}
        </Callout>
      ) : null}

      <div className="wb-meta-row">
        <span className="wb-chip">
          <Icon name="clock" size={12} />
          上次读取 {fmtTime(catalog.lastFetchedAt)}
        </span>
        <span className="wb-chip">可见 {models.length} 个 · 隐藏模型已过滤</span>
        <span className="wb-chip">
          <Icon name="lock" size={12} />
          只读，不修改 Codex 客户端配置
        </span>
      </div>

      {models.length === 0 ? (
        <EmptyState
          icon="models"
          title={auth.connected ? "还没有读取到模型目录" : "还没有可用的 Codex 登录"}
          action={<RereadButton busy={engine.busy} label="重新读取登录与目录" primary onClick={engine.rereadLogin} />}
        >
          {auth.connected
            ? "点「刷新目录」重读上游模型列表；读取成功后会在这里列出每个模型的上下文、视觉与推理档位。"
            : "请先在公司电脑的 Codex 客户端登录 ChatGPT 账号，然后回到这里点「重新读取登录与目录」。"}
        </EmptyState>
      ) : (
        <ul className="cx-model-list">
          {models.map((model) => (
            <ModelRow key={model.id} model={model} />
          ))}
        </ul>
      )}

      <div className="wb-group">
        <div className="wb-group-head">
          <h2 className="wb-group-title">同步目标</h2>
          <span className="wb-inline-owner">Project 模型库</span>
        </div>
        <KvCard
          rows={[
            { label: "分组名", value: bridge.provider, mono: true },
            { label: "连接地址", value: bridge.baseUrl ?? "本机转发未运行", mono: true },
            { label: "客户端协议", value: "openai-responses", mono: true },
            { label: "占位密钥", value: `${bridge.apiKey}（只在本机校验，不是真实密钥）`, mono: true },
            { label: "上次请求", value: bridge.lastAt ? `${fmtTime(bridge.lastAt)} · ${bridge.lastModel ?? "—"}` : "还没有请求" },
          ]}
        />
      </div>
    </section>
  );
}

/* ------------------------------------------------------------------ quota */

const GAUGE_LENGTH = 2 * Math.PI * 34;

function QuotaGauge({ title, window }: { title: string; window: QuotaWindowView | null }) {
  if (!window) {
    return (
      <div className="cx-quota-card">
        <div className="cx-quota-head">
          <span className="cx-quota-title">{title}</span>
        </div>
        <div className="cx-quota-value">—</div>
        <div className="wb-muted-line">上游没有返回这个窗口的读数</div>
      </div>
    );
  }
  const used = Math.max(0, Math.min(100, window.usedPercent));
  const tone: Tone = used >= 90 ? "danger" : used >= 70 ? "warn" : "ok";
  return (
    <div className="cx-quota-card" data-tone={tone}>
      <div className="cx-quota-head">
        <span className="cx-quota-title">{title}</span>
        <span className="cx-quota-window">{fmtWindow(window.windowSeconds)}</span>
      </div>
      <div className="cx-quota-body">
        <svg className="cx-gauge" viewBox="0 0 80 80" role="img" aria-label={`${title}已用 ${window.usedPercent}%`}>
          <circle cx="40" cy="40" r="34" fill="none" stroke="currentColor" strokeOpacity="0.14" strokeWidth="8" />
          <circle
            cx="40"
            cy="40"
            r="34"
            fill="none"
            stroke="currentColor"
            strokeWidth="8"
            strokeLinecap={used > 0 ? "round" : "butt"}
            strokeDasharray={`${(used / 100) * GAUGE_LENGTH} ${GAUGE_LENGTH}`}
            transform="rotate(-90 40 40)"
          />
          <text x="40" y="45" textAnchor="middle" className="cx-gauge-text">
            {Math.round(used)}%
          </text>
        </svg>
        <dl className="cx-quota-facts">
          <div>
            <dt>已用</dt>
            <dd className="wb-mono">{window.usedPercent}%</dd>
          </div>
          <div>
            <dt>剩余</dt>
            <dd className="wb-mono">{100 - used}%</dd>
          </div>
          <div>
            <dt>重置时间</dt>
            <dd>{fmtTime(window.resetAt)}</dd>
          </div>
          <div>
            <dt>距重置</dt>
            <dd>{fmtDuration(window.resetAfterSeconds)}</dd>
          </div>
        </dl>
      </div>
    </div>
  );
}

function RefreshQuotaButton({ busy, label, onClick }: { busy: CodexBusy | null; label: string; onClick: () => void }) {
  return (
    <button type="button" className="wb-btn wb-btn-primary" onClick={onClick} disabled={busy !== null}>
      <Icon name="refresh" size={14} />
      {busy === "quota" ? "读取中…" : label}
    </button>
  );
}

export function CodexQuotaView({ engine, snapshot }: CodexPageProps) {
  const { quota, auth } = snapshot;
  return (
    <section className="wb-page" aria-label="Codex 配额读数">
      <div className="wb-page-head">
        <div>
          <h1 className="wb-page-title">Codex 配额读数</h1>
          <p className="wb-page-sub">
            当前套餐的两个限流窗口与重置时间，来自上游真实返回；不预测用量，也不会触发换号。邮箱与账号标识一律丢弃。
          </p>
        </div>
        {quota ? (
          <div className="wb-page-actions">
            <RefreshQuotaButton busy={engine.busy} label="刷新用量" onClick={engine.refreshQuota} />
          </div>
        ) : null}
      </div>

      {!quota ? (
        <EmptyState
          icon="quota"
          title="还没有读取过用量"
          action={<RefreshQuotaButton busy={engine.busy} label="读取用量" onClick={engine.refreshQuota} />}
        >
          点「读取用量」从 Codex 上游拉取当前套餐的限流窗口；读取失败时会如实显示原因，不会用示例数据填充。
        </EmptyState>
      ) : (
        <>
          {quota.error ? (
            <Callout tone="warn" icon="alert" title="最近一次用量读取失败">
              {quota.error}
            </Callout>
          ) : (
            <div className="wb-columns">
              <QuotaGauge title="短周期窗口" window={quota.primary} />
              <QuotaGauge title="长周期窗口" window={quota.secondary} />
            </div>
          )}
          <div className="wb-columns">
            <KvCard
              rows={[
                {
                  label: "套餐档位",
                  value: (
                    <>
                      {fmtPlan(quota.planType ?? auth.plan)}
                      {quota.planType ? <span className="cx-plan-code wb-mono"> {quota.planType}</span> : null}
                    </>
                  ),
                },
                {
                  label: "当前状态",
                  value:
                    quota.limitReached === true ? (
                      <Badge tone="danger">已达上限</Badge>
                    ) : quota.allowed === false ? (
                      <Badge tone="warn">暂不可用</Badge>
                    ) : quota.allowed === true ? (
                      <Badge tone="ok">允许请求</Badge>
                    ) : (
                      "—"
                    ),
                },
                {
                  label: "附加积分",
                  value:
                    quota.unlimited === true
                      ? "不限量"
                      : quota.hasCredits === true
                        ? "有附加积分"
                        : quota.hasCredits === false
                          ? "无附加积分（仅订阅额度）"
                          : "—",
                },
                { label: "读取时间", value: fmtTime(quota.fetchedAt) },
              ]}
            />
            <div className="cx-note">
              <div className="cx-note-title">读数怎么理解</div>
              <ul className="cx-note-list">
                <li>「已用」是上游返回的限流窗口使用百分比，达到 100% 时上游会拒绝请求（HTTP 429）。</li>
                <li>两个窗口通常分别对应短周期（约 5 小时）与长周期（约 7 天）限流；窗口长度以卡片上标注为准。</li>
                <li>重置时间和距重置都来自读取那一刻的上游返回，过一会儿请刷新再看。</li>
              </ul>
            </div>
          </div>
        </>
      )}
    </section>
  );
}

/* ------------------------------------------------------------------ connection, limits & logs */

/** 真实通道图：Codex 登录 → 本机转发 → Project 模型库，亮灭对应真实状态。 */
function ChannelDiagram({ snapshot, sync }: { snapshot: Snapshot; sync: SyncState }) {
  const { auth, bridge, models } = snapshot;
  const loginLive = auth.connected && !auth.expired;
  const libraryTone: Tone = sync.state === "error" ? "danger" : sync.state === "done" ? "ok" : sync.state === "syncing" ? "warn" : "muted";
  const libraryLabel =
    sync.state === "error" ? "同步失败" : sync.state === "done" ? `已同步 ${sync.count} 个` : sync.state === "syncing" ? "同步中…" : "待同步";
  const nodes: Array<{ key: string; title: string; sub: string; tone: Tone }> = [
    {
      key: "01",
      title: "Codex 订阅登录",
      sub: auth.connected ? `${fmtPlan(auth.plan)} · ${auth.expired ? "已过期" : "有效"}` : "未读取到登录",
      tone: loginLive ? "ok" : "danger",
    },
    {
      key: "02",
      title: "本机转发",
      sub: bridge.running ? `127.0.0.1:${bridge.port ?? "—"} · openai-responses` : "未运行",
      tone: bridge.running ? "ok" : "danger",
    },
    { key: "03", title: "Project 模型库", sub: `${libraryLabel} · 分组 ${bridge.provider}`, tone: libraryTone },
  ];
  return (
    <div className="cx-channel">
      <ol className="cx-nodes" aria-label="Codex 订阅接入模型库的三段通道">
        {nodes.map((node) => (
          <li key={node.key} className="cx-node" data-tone={node.tone}>
            <span className="cx-node-dot" aria-hidden="true" />
            <span className="cx-node-key">{node.key}</span>
            <span className="cx-node-title">{node.title}</span>
            <span className="cx-node-sub">{node.sub}</span>
          </li>
        ))}
      </ol>
      <div className="cx-channel-caption">
        <span>
          <Icon name="lock" size={12} /> 只读 ~/.codex/auth.json · 不写回 · 不显示令牌或邮箱
        </span>
        {models.length > 0 ? <span>目录可见 {models.length} 个模型</span> : null}
      </div>
    </div>
  );
}

export function CodexLimitsView({ engine, snapshot }: CodexPageProps) {
  const { auth, bridge, quota, catalog, capabilities, limitations } = snapshot;
  const state = connectionState(snapshot);
  const ported = capabilities.filter((cap) => cap.ported).length;
  const quotaSummary =
    quota && !quota.error
      ? `短周期 ${quota.primary ? `${quota.primary.usedPercent}%` : "—"} · 长周期 ${quota.secondary ? `${quota.secondary.usedPercent}%` : "—"}`
      : "用量读数暂不可用";
  return (
    <section className="wb-page" aria-label="Codex 连接与边界">
      <div className="wb-page-head">
        <div>
          <h1 className="wb-page-title">Codex 连接与边界</h1>
          <p className="wb-page-sub">
            把公司电脑上 Codex 客户端已登录的 ChatGPT 订阅，经只在本机监听的转发接成 <code>codex</code> 模型分组。登录文件只读，令牌与邮箱绝不进入页面、状态或日志。
          </p>
        </div>
        <div className="wb-page-actions">
          <RereadButton busy={engine.busy} label="重新读取登录" primary onClick={engine.rereadLogin} />
          <SyncButton snapshot={snapshot} sync={engine.sync} primary={false} onClick={engine.syncModels} />
        </div>
      </div>

      <Callout
        tone={state.tone}
        icon={state.tone === "ok" ? "check" : state.tone === "warn" ? "alert" : "off"}
        title={
          <>
            {state.label}
            {auth.connected && auth.plan ? <span className="wb-chip">{fmtPlan(auth.plan)}</span> : null}
            {catalog.state === "ok" ? <span className="wb-chip">目录 {catalog.count} 个模型</span> : null}
          </>
        }
      >
        {state.detail}
      </Callout>

      <SyncNotice sync={engine.sync} />

      <div className="wb-columns">
        <ChannelDiagram snapshot={snapshot} sync={engine.sync} />
        <div className="wb-group">
          <div className="cx-stats">
            <div className="cx-stat">
              <span className="cx-stat-value">{snapshot.models.length}</span>
              <span className="cx-stat-label">目录可见模型</span>
            </div>
            <div className="cx-stat">
              <span className="cx-stat-value">{bridge.requests}</span>
              <span className="cx-stat-label">已转发请求</span>
            </div>
            <div className="cx-stat">
              <span className="cx-stat-value">
                {ported}/{capabilities.length}
              </span>
              <span className="cx-stat-label">已实现能力</span>
            </div>
          </div>
          <KvCard
            rows={[
              { label: "登录有效期", value: auth.expiresAt ? `${fmtTime(auth.expiresAt)}${auth.expired ? "（已过期）" : ""}` : "—" },
              { label: "转发地址", value: bridge.baseUrl ?? "未运行", mono: true },
              { label: "模型分组", value: `${bridge.provider} · ${bridge.apiKey}`, mono: true },
              { label: "用量读数", value: quotaSummary },
              ...(bridge.lastError ? [{ label: "最近一次出错", value: bridge.lastError }] : []),
            ]}
          />
        </div>
      </div>

      <div className="wb-columns">
        <div className="wb-group">
          <div className="wb-group-head">
            <h2 className="wb-group-title">能力对照</h2>
            <span className="wb-inline-owner">
              已照搬 {ported} / {capabilities.length}
            </span>
          </div>
          <ul className="wb-capability-list">
            {capabilities.map((cap) => (
              <li key={cap.id} className="wb-capability-row">
                <div className="wb-capability-head">
                  <span className="wb-capability-title">{cap.title}</span>
                  <Badge tone={cap.ported ? "ok" : "muted"}>{cap.ported ? "已照搬" : "未照搬"}</Badge>
                </div>
                <div className="wb-capability-detail">{cap.detail}</div>
              </li>
            ))}
          </ul>
        </div>

        <div className="wb-group">
          <div className="wb-group-head">
            <h2 className="wb-group-title">边界约束</h2>
            <span className="wb-inline-owner">如实说明</span>
          </div>
          <ul className="wb-limit-list">
            {limitations.map((item) => (
              <li key={item.id} className="wb-limit-item">
                <div className="wb-limit-title">{item.title}</div>
                <div className="wb-limit-detail">{item.detail}</div>
              </li>
            ))}
          </ul>
        </div>
      </div>

      <div className="wb-group">
        <div className="wb-group-head">
          <h2 className="wb-group-title">Codex 操作记录</h2>
          <span className="wb-inline-owner">最新在前 · 不含令牌或邮箱</span>
          <button type="button" className="wb-btn wb-btn-ghost wb-btn-small" disabled={engine.busy !== null} onClick={engine.clearLogs}>
            清空
          </button>
        </div>
        <LogList
          rows={snapshot.logs.map((log) => ({ id: log.id, at: log.at, level: log.level, tag: fmtKind(log.kind), text: log.message }))}
          empty="还没有操作记录。读取登录、刷新目录、转发请求或用量失败时会在这里留痕。"
        />
      </div>
    </section>
  );
}
