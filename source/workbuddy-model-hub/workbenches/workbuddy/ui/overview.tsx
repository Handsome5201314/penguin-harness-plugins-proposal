/**
 * 总览：两路模型是否连得上、账号是否正常、转发是否在跑、各提供多少模型，以及要你动手的事。
 *
 * 待办和卡片都只根据服务端快照判断；一侧读不到时只说这一侧，不影响另一侧。
 */
import type { ReactNode } from "react";
import { connectionState, fmtPlan } from "./codex/format.js";
import type { CodexQuotaView } from "./codex/types.js";
import type { CodexEngine } from "./codex/use-codex.js";
import { Badge, Callout, Icon, KvCard, fmtTime } from "./components.js";
import type { IconName, Tone } from "./components.js";
import { TABS } from "./nav.js";
import type { TabKey } from "./nav.js";
import type { SyncState } from "./project-models.js";
import { EDITION_LABEL, EDITIONS } from "./types.js";
import type { AccountView, Snapshot as HubSnapshot } from "./types.js";
import type { HubEngine } from "./use-hub.js";

export interface Todo {
  id: string;
  tone: "warn" | "danger";
  title: string;
  text: string;
  /** 没有按钮可点的事（例如重启服务）为 null。 */
  action: { label: string; run: () => void; disabled: boolean } | null;
}

type Go = (tab: TabKey) => void;

/* ------------------------------------------------------------------ what needs the user */

function limitText(quota: CodexQuotaView): string {
  const full = [quota.primary, quota.secondary].flatMap((item) => (item && item.usedPercent >= 100 && item.resetAt ? [item.resetAt] : []));
  const reset = full.sort()[full.length - 1] ?? null;
  return `${fmtTime(quota.fetchedAt)} 读到的用量已达上限${reset ? `，${fmtTime(reset)} 重置` : ""}。重置前可以先用 WorkBuddy 的模型。`;
}

function codexTodos(codex: CodexEngine): Todo[] {
  const { snapshot, failure, sync, loading } = codex;
  const retry = { label: "重试", run: codex.reload, disabled: loading };
  if (!snapshot) {
    return failure ? [{ id: "codex-down", tone: "danger", title: "读不到 Codex 订阅的状态", text: `WorkBuddy 不受影响。原因：${failure}`, action: retry }] : [];
  }
  const { auth, bridge, catalog, quota, models } = snapshot;
  const reread = { label: "重新读取登录", run: codex.rereadLogin, disabled: codex.busy !== null };
  const rows: Todo[] = [];
  if (failure) rows.push({ id: "codex-failure", tone: "danger", title: "Codex 刚才的操作没有成功", text: failure, action: { ...retry, label: "重新读取" } });
  if (!auth.connected) {
    rows.push({ id: "codex-login", tone: "danger", title: "Codex 还没有登录", text: auth.error ?? "请在公司电脑上打开 Codex，登录 ChatGPT 账号。", action: reread });
  } else if (auth.expired) {
    rows.push({ id: "codex-expired", tone: "danger", title: "Codex 登录已过期", text: "请在公司电脑上打开 Codex 重新登录 ChatGPT 账号，再点「重新读取登录」。", action: reread });
  }
  if (!bridge.running) {
    rows.push({ id: "codex-proxy", tone: "danger", title: "Codex 的本机转发没有运行", text: `请重启公司服务。原因：${bridge.lastError ?? "服务没有说明"}`, action: null });
  }
  if (auth.connected && !auth.expired) {
    if (catalog.lastError) {
      rows.push({
        id: "codex-catalog",
        tone: "warn",
        title: "Codex 模型目录上次没有读成功",
        text: `${models.length > 0 ? "现在用的是上一次读到的目录。" : ""}原因：${catalog.lastError}`,
        action: { ...reread, label: "刷新目录" },
      });
    } else if (models.length === 0) {
      rows.push({ id: "codex-empty", tone: "warn", title: "Codex 模型目录还是空的", text: "读取一次目录后，模型才能被选用。", action: { ...reread, label: "刷新目录" } });
    }
    if (quota?.limitReached === true) {
      rows.push({
        id: "codex-quota",
        tone: "warn",
        title: "Codex 额度已用完",
        text: limitText(quota),
        action: { label: "刷新用量", run: codex.refreshQuota, disabled: codex.busy !== null },
      });
    }
  }
  if (sync.state === "error") {
    rows.push({ id: "codex-sync", tone: "warn", title: "Codex 模型没有写进模型库", text: sync.message, action: { label: "重新同步", run: codex.syncModels, disabled: false } });
  }
  return rows;
}

function isUsable(account: AccountView): boolean {
  return account.hasToken && (account.status === "active" || account.status === "idle");
}

function hubTodos(hub: HubEngine, go: Go): Todo[] {
  const { snapshot, failure, sync, loading } = hub;
  const retry = { label: "重试", run: hub.reload, disabled: loading };
  if (!snapshot) {
    return failure ? [{ id: "hub-down", tone: "danger", title: "读不到 WorkBuddy 的状态", text: `Codex 订阅不受影响。原因：${failure}`, action: retry }] : [];
  }
  const { accounts, chatProxy, catalog, local } = snapshot;
  const working = hub.busy !== null;
  const scan = { label: "重新扫描本机登录", run: hub.scanLocal, disabled: working };
  const openAccounts = { label: "去账号池", run: () => go("accounts"), disabled: false };
  const expired = accounts.filter((account) => account.status === "needs_login");
  const rows: Todo[] = [];
  if (failure) rows.push({ id: "hub-failure", tone: "danger", title: "WorkBuddy 刚才的操作没有成功", text: failure, action: { ...retry, label: "重新读取" } });
  if (accounts.length === 0) {
    rows.push({ id: "hub-none", tone: "danger", title: "WorkBuddy 还没有账号", text: "请在公司电脑上登录 WorkBuddy 客户端，再点「重新扫描本机登录」。", action: scan });
  } else if (expired.length > 0) {
    rows.push({
      id: "hub-login",
      tone: accounts.some(isUsable) ? "warn" : "danger",
      title: `${expired.length} 个 WorkBuddy 账号要重新登录`,
      text: `${expired.map((account) => `「${account.label}」`).join("、")}：请在 WorkBuddy 客户端重新登录，再点「重新扫描本机登录」。`,
      action: scan,
    });
  } else if (!accounts.some(isUsable)) {
    rows.push({ id: "hub-unusable", tone: "danger", title: "WorkBuddy 现在没有可用账号", text: "账号都被停用、没有令牌或正在冷却；冷却中的账号到时间会自动恢复。", action: openAccounts });
  }
  if (!chatProxy.running) {
    rows.push({ id: "hub-proxy", tone: "danger", title: "WorkBuddy 的本机转发没有运行", text: `请重启公司服务。原因：${chatProxy.lastError ?? "服务没有说明"}`, action: null });
  }
  for (const edition of EDITIONS) {
    if (!accounts.some((account) => account.edition === edition && isUsable(account))) continue;
    const view = catalog[edition];
    const refresh = { label: "刷新目录", run: () => hub.refreshCatalog(edition), disabled: working };
    if (view.state === "failed") {
      rows.push({
        id: `hub-catalog-${edition}`,
        tone: "warn",
        title: `WorkBuddy ${EDITION_LABEL[edition]}目录上次没有读成功`,
        text: `${view.modelCount > 0 ? "现在用的是上一次读到的目录。" : ""}原因：${view.lastError ?? "上游没有返回可用目录"}`,
        action: refresh,
      });
    } else if (view.modelCount === 0) {
      rows.push({ id: `hub-empty-${edition}`, tone: "warn", title: `WorkBuddy ${EDITION_LABEL[edition]}目录还是空的`, text: "刷新一次目录后，模型才能被选用。", action: refresh });
    }
  }
  if (local.errors.length > 0) {
    rows.push({ id: "hub-local", tone: "warn", title: "有 WorkBuddy 登录文件读不出来", text: local.errors.join("；"), action: openAccounts });
  }
  if (sync.state === "error") {
    rows.push({ id: "hub-sync", tone: "warn", title: "WorkBuddy 模型没有写进模型库", text: sync.message, action: { label: "重新同步", run: hub.syncModels, disabled: false } });
  }
  return rows;
}

/** 要用户处理的事，严重的在前。 */
export function todosOf(codex: CodexEngine, hub: HubEngine, go: Go): Todo[] {
  const rows = [...codexTodos(codex), ...hubTodos(hub, go)];
  return [...rows.filter((row) => row.tone === "danger"), ...rows.filter((row) => row.tone === "warn")];
}

/* ------------------------------------------------------------------ status words */

export interface Status {
  tone: Tone;
  label: string;
  detail: string;
}

const DOWN: Status = { tone: "danger", label: "读取失败", detail: "这一侧暂时读不到，原因和重试按钮在上方；另一侧照常可用。" };
const WAITING: Status = { tone: "muted", label: "读取中", detail: "正在读取状态…" };

export function codexStatus(codex: CodexEngine): Status {
  if (codex.snapshot) return connectionState(codex.snapshot);
  return codex.failure && !codex.loading ? DOWN : WAITING;
}

export function hubStatus(hub: HubEngine): Status {
  const { snapshot } = hub;
  if (!snapshot) return hub.failure && !hub.loading ? DOWN : WAITING;
  const usable = snapshot.accounts.filter(isUsable).length;
  if (snapshot.accounts.length === 0) return { tone: "danger", label: "没有账号", detail: "登录 WorkBuddy 客户端后会自动导入账号。" };
  if (usable === 0) return { tone: "danger", label: "没有可用账号", detail: `${snapshot.accounts.length} 个账号现在都不能用。` };
  if (!snapshot.chatProxy.running) return { tone: "warn", label: "转发未运行", detail: snapshot.chatProxy.lastError ?? "本机转发没有启动，请重启公司服务。" };
  if (snapshot.accounts.some((account) => account.status === "needs_login")) {
    return { tone: "warn", label: "部分账号失效", detail: `${usable} 个账号可用，其余账号要重新登录。` };
  }
  return { tone: "ok", label: "已连接", detail: `${usable} 个账号可以使用，请求经公司电脑本机转发。` };
}

function proxyText(proxy: { running: boolean; port: number | null; requests: number }): string {
  return proxy.running ? `运行中 · 端口 ${proxy.port ?? "—"} · 已转发 ${proxy.requests} 次` : "未运行";
}

function syncText(sync: SyncState): string {
  if (sync.state === "done") return `已写入 ${sync.count} 个，对话里可以直接选用`;
  if (sync.state === "syncing") return "正在写入…";
  if (sync.state === "error") return "没有写入，原因见上方";
  return "还没有同步";
}

/* ------------------------------------------------------------------ cards */

function EngineCard({
  icon,
  title,
  status,
  tabs,
  go,
  actions,
  children,
}: {
  icon: IconName;
  title: string;
  status: Status;
  tabs: TabKey[];
  go: Go;
  actions: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="wb-engine" aria-label={title}>
      <div className="wb-engine-head">
        <span className="wb-engine-icon" aria-hidden="true">
          <Icon name={icon} size={18} />
        </span>
        <h2 className="wb-engine-title">{title}</h2>
        <Badge tone={status.tone}>{status.label}</Badge>
      </div>
      <p className="wb-engine-detail">{status.detail}</p>
      {children}
      {actions ? <div className="wb-engine-actions">{actions}</div> : null}
      <div className="wb-engine-links">
        {tabs.map((tab) => (
          <button key={tab} type="button" className="wb-link-btn" onClick={() => go(tab)}>
            {TABS[tab].label} →
          </button>
        ))}
      </div>
    </section>
  );
}

function CodexCard({ codex, go }: { codex: CodexEngine; go: Go }) {
  const { snapshot, busy, sync } = codex;
  const quota = snapshot?.quota ?? null;
  return (
    <EngineCard
      icon="bolt"
      title="Codex 订阅"
      status={codexStatus(codex)}
      tabs={["codex-models", "codex-quota", "codex-limits"]}
      go={go}
      actions={
        snapshot ? (
          <>
            <button type="button" className="wb-btn" onClick={codex.rereadLogin} disabled={busy !== null}>
              <Icon name="refresh" size={14} />
              {busy === "reload" ? "读取中…" : "重新读取登录"}
            </button>
            <button
              type="button"
              className="wb-btn"
              onClick={codex.syncModels}
              disabled={sync.state === "syncing" || snapshot.models.length === 0 || !snapshot.bridge.running}
            >
              <Icon name="sync" size={14} />
              {sync.state === "syncing" ? "同步中…" : "同步到模型库"}
            </button>
          </>
        ) : null
      }
    >
      {snapshot ? (
        <KvCard
          rows={[
            {
              label: "订阅登录",
              value: snapshot.auth.connected
                ? `${fmtPlan(snapshot.auth.plan)}${snapshot.auth.expiresAt ? ` · ${snapshot.auth.expired ? "已于" : "有效到"} ${fmtTime(snapshot.auth.expiresAt)}${snapshot.auth.expired ? " 过期" : ""}` : ""}`
                : "未登录",
            },
            { label: "提供模型", value: `${snapshot.models.length} 个 · ${fmtTime(snapshot.catalog.lastFetchedAt)} 读取` },
            { label: "模型库", value: syncText(sync) },
            { label: "本机转发", value: proxyText(snapshot.bridge) },
            {
              label: "已用额度",
              value:
                quota && !quota.error
                  ? `短周期 ${quota.primary ? `${quota.primary.usedPercent}%` : "—"} · 长周期 ${quota.secondary ? `${quota.secondary.usedPercent}%` : "—"}`
                  : quota?.error
                    ? "上次没有读成功"
                    : "还没有读取",
            },
          ]}
        />
      ) : null}
    </EngineCard>
  );
}

function activeAccounts(snapshot: HubSnapshot): string {
  return EDITIONS.map((edition) => {
    const active = snapshot.accounts.find((account) => account.id === snapshot.activeByEdition[edition]);
    return `${EDITION_LABEL[edition]}${active ? `「${active.label}」` : "未指定"}`;
  }).join(" · ");
}

function HubCard({ hub, go }: { hub: HubEngine; go: Go }) {
  const { snapshot, busy, sync } = hub;
  return (
    <EngineCard
      icon="accounts"
      title="WorkBuddy"
      status={hubStatus(hub)}
      tabs={["models", "accounts", "checkin", "settings"]}
      go={go}
      actions={
        snapshot ? (
          <>
            <button type="button" className="wb-btn" onClick={hub.scanLocal} disabled={busy !== null}>
              <Icon name="refresh" size={14} />
              {busy === "scan-local" ? "扫描中…" : "重新扫描本机登录"}
            </button>
            <button
              type="button"
              className="wb-btn"
              onClick={hub.syncModels}
              disabled={sync.state === "syncing" || snapshot.models.length === 0 || !snapshot.chatProxy.running}
            >
              <Icon name="sync" size={14} />
              {sync.state === "syncing" ? "同步中…" : "同步到模型库"}
            </button>
          </>
        ) : null
      }
    >
      {snapshot ? (
        <KvCard
          rows={[
            { label: "账号", value: `共 ${snapshot.accounts.length} 个，${snapshot.accounts.filter(isUsable).length} 个可用` },
            { label: "当前账号", value: activeAccounts(snapshot) },
            { label: "提供模型", value: EDITIONS.map((edition) => `${EDITION_LABEL[edition]} ${snapshot.catalog[edition].modelCount} 个`).join(" · ") },
            { label: "模型库", value: syncText(sync) },
            { label: "本机转发", value: proxyText(snapshot.chatProxy) },
            { label: "今日签到", value: `${snapshot.counts.checkedInToday} / ${snapshot.accounts.length} 个账号已签到` },
            ...(snapshot.chatProxy.running && snapshot.chatProxy.lastError ? [{ label: "最近一次出错", value: snapshot.chatProxy.lastError }] : []),
          ]}
        />
      ) : null}
    </EngineCard>
  );
}

/* ------------------------------------------------------------------ page */

export function OverviewView({ codex, hub, todos, go }: { codex: CodexEngine; hub: HubEngine; todos: Todo[]; go: Go }) {
  const waiting = codex.loading || hub.loading;
  const bothRead = codex.snapshot !== null && hub.snapshot !== null;
  return (
    <section className="wb-page" aria-label="总览">
      <div className="wb-page-head">
        <div>
          <h1 className="wb-page-title">模型接入总览</h1>
          <p className="wb-page-sub">公司用的模型有两个来源：Codex 订阅和 WorkBuddy 账号。它们各自运行，一边出问题不影响另一边。</p>
        </div>
      </div>

      {todos.length > 0 ? (
        <div className="wb-group">
          <div className="wb-group-head">
            <h2 className="wb-group-title">需要你处理</h2>
            <span className="wb-inline-owner">{todos.length} 件</span>
          </div>
          <ul className="wb-todo-list">
            {todos.map((todo) => (
              <li key={todo.id} className="wb-todo" data-tone={todo.tone}>
                <span className="wb-todo-icon" aria-hidden="true">
                  <Icon name="alert" size={16} />
                </span>
                <div className="wb-todo-body">
                  <div className="wb-todo-title">{todo.title}</div>
                  <div className="wb-todo-text">{todo.text}</div>
                </div>
                {todo.action ? (
                  <button type="button" className="wb-btn wb-btn-small" onClick={todo.action.run} disabled={todo.action.disabled}>
                    {todo.action.label}
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
        </div>
      ) : bothRead ? (
        <Callout tone="ok" icon="check" title="两路模型都正常，没有需要你处理的事" />
      ) : waiting ? (
        <Callout tone="muted" title="正在读取两边的状态…" />
      ) : null}

      <div className="wb-columns">
        <CodexCard codex={codex} go={go} />
        <HubCard hub={hub} go={go} />
      </div>
    </section>
  );
}
