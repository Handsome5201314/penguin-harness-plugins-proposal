/**
 * 模型接入 — 工作台页面外壳。
 *
 * 一个页面管两路模型：Codex 订阅（后台是 bridge 工作台）和 WorkBuddy（后台是本工作台）。
 * 只有一套导航；两路各自读取、各自报错，写 Project 模型表时排同一条队（见 project-models.ts）。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { CodexLimitsView, CodexModelsView, CodexQuotaView } from "./codex/views.js";
import { useCodex } from "./codex/use-codex.js";
import { Badge, EngineWaiting, Icon } from "./components.js";
import { GROUPS, TABS, tabOf } from "./nav.js";
import type { TabKey } from "./nav.js";
import { OverviewView, codexStatus, hubStatus, todosOf } from "./overview.js";
import { EDITION_LABEL, EDITIONS } from "./types.js";
import type { Edition } from "./types.js";
import { useHub } from "./use-hub.js";
import { AccountsView, CheckinView, CreditCapsule, ModelsView, SettingsView } from "./views.js";

const GROUP_LABEL = { home: "模型接入", codex: "Codex 订阅", workbuddy: "WorkBuddy" } as const;

function App() {
  const [tab, setTab] = useState<TabKey>(() => tabOf(window.location.hash) ?? "overview");
  const [edition, setEdition] = useState<Edition>("cn");
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const navRef = useRef<HTMLElement | null>(null);
  const codex = useCodex(setToast);
  const hub = useHub(setToast);

  useEffect(() => {
    const onHash = () => setTab(tabOf(window.location.hash) ?? "overview");
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), 4500);
    return () => clearTimeout(timer);
  }, [toast]);

  const go = useCallback((next: TabKey) => {
    setTab(next);
    history.replaceState(null, "", `#/${next}`);
  }, []);

  useEffect(() => {
    // 换页后回到顶部；窄屏的导航是横向滚动的，把当前项带进视野。
    window.scrollTo(0, 0);
    navRef.current?.querySelector('[aria-current="page"]')?.scrollIntoView({ block: "nearest", inline: "center" });
    if (window.parent === window) return;
    try {
      window.parent.postMessage({ type: "penguin:location", at: `/${tab}` }, window.location.origin);
    } catch {
      /* 独立打开时忽略 */
    }
  }, [tab]);

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (event.source !== window.parent || event.origin !== window.location.origin) return;
      const data = event.data as { type?: unknown; at?: unknown } | null;
      if (!data || data.type !== "penguin:location" || typeof data.at !== "string") return;
      const next = tabOf(data.at);
      if (next) setTab(next);
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);

  const activeModel = useMemo(() => {
    const models = hub.snapshot?.models.filter((model) => model.edition === edition) ?? [];
    return models.find((model) => model.key === selectedKey) ?? models[0] ?? null;
  }, [hub.snapshot, edition, selectedKey]);

  const todos = todosOf(codex, hub, go);
  const codexNow = codexStatus(codex);
  const hubNow = hubStatus(hub);
  const current = TABS[tab];
  const engine = current.group === "codex" ? codex : current.group === "workbuddy" ? hub : null;

  const countOf = (key: TabKey): number | null => {
    if (key === "overview") return todos.length > 0 ? todos.length : null;
    if (key === "codex-models") return codex.snapshot?.models.length ?? null;
    if (key === "models") return hub.snapshot?.counts.models ?? null;
    if (key === "accounts") return hub.snapshot?.accounts.length ?? null;
    if (key === "checkin") return hub.snapshot?.counts.checkedInToday ?? null;
    return null;
  };

  const tools = (): ReactNode => {
    if (current.group === "workbuddy") {
      const account = hub.snapshot?.accounts.find((row) => row.id === hub.snapshot?.activeByEdition[edition]);
      return (
        <>
          <div className="wb-edition-switch" role="tablist" aria-label="WorkBuddy 版本">
            {EDITIONS.map((item) => (
              <button key={item} type="button" role="tab" aria-selected={edition === item} className="wb-edition-btn" onClick={() => setEdition(item)}>
                {EDITION_LABEL[item]}
              </button>
            ))}
          </div>
          <div className="wb-top-capsule" title={account ? `当前账号：${account.label}` : "这个版本还没有当前账号"}>
            <CreditCapsule model={activeModel} compact />
          </div>
        </>
      );
    }
    const onCodex = current.group === "codex";
    const pending = codex.loading || codex.busy !== null || (!onCodex && (hub.loading || hub.busy !== null));
    return (
      <>
        {onCodex ? <Badge tone={codexNow.tone}>{codexNow.label}</Badge> : null}
        <button
          type="button"
          className="wb-btn wb-btn-ghost wb-btn-small"
          disabled={pending}
          onClick={() => {
            codex.reload();
            if (!onCodex) hub.reload();
          }}
        >
          <Icon name="refresh" size={12} />
          {pending ? "读取中…" : "刷新"}
        </button>
      </>
    );
  };

  const page = (): ReactNode => {
    if (current.group === "home") return <OverviewView codex={codex} hub={hub} todos={todos} go={go} />;

    if (current.group === "codex") {
      const snapshot = codex.snapshot;
      if (!snapshot) {
        return (
          <EngineWaiting
            name="Codex 订阅"
            failure={codex.failure}
            loading={codex.loading}
            advice="WorkBuddy 的页面照常可用。如果一直读不到，请确认后台工作台「订阅接入台」（bridge）仍然装着、没有报错。"
            onRetry={codex.reload}
          />
        );
      }
      if (tab === "codex-models") return <CodexModelsView engine={codex} snapshot={snapshot} />;
      if (tab === "codex-quota") return <CodexQuotaView engine={codex} snapshot={snapshot} />;
      return <CodexLimitsView engine={codex} snapshot={snapshot} />;
    }

    const snapshot = hub.snapshot;
    if (!snapshot) {
      return (
        <EngineWaiting
          name="WorkBuddy"
          failure={hub.failure}
          loading={hub.loading}
          advice="Codex 订阅的页面照常可用。如果一直读不到，请查看公司服务的日志。"
          onRetry={hub.reload}
        />
      );
    }
    if (tab === "models") {
      return (
        <ModelsView
          snapshot={snapshot}
          edition={edition}
          busy={hub.busy}
          selectedKey={selectedKey}
          syncState={hub.sync}
          onSelect={setSelectedKey}
          onRefresh={() => hub.refreshCatalog(edition)}
          onSyncModels={hub.syncModels}
          onToggleImage={hub.toggleImage}
          onGoAccounts={() => go("accounts")}
        />
      );
    }
    if (tab === "accounts") {
      return (
        <AccountsView
          snapshot={snapshot}
          edition={edition}
          busy={hub.busy}
          onSave={hub.saveAccount}
          onToggle={hub.toggleAccount}
          onActivate={hub.activateAccount}
          onRemove={hub.removeAccount}
          onScanLocal={hub.scanLocal}
        />
      );
    }
    if (tab === "checkin") {
      return (
        <CheckinView
          snapshot={snapshot}
          edition={edition}
          busy={hub.busy}
          onCheckinAccount={hub.checkinAccount}
          onCheckinActive={() => hub.checkinActive(edition)}
          onGoAccounts={() => go("accounts")}
        />
      );
    }
    return <SettingsView snapshot={snapshot} busy={hub.busy} onSave={hub.saveSettings} />;
  };

  return (
    <div className="wb-app">
      <nav ref={navRef} className="wb-rail" aria-label="主导航">
        <div className="wb-brand">
          <span className="wb-brand-mark" aria-hidden="true">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
              <path d="M8.700 3.500v5M15.300 3.500v5M5.500 8.500h13v3.200c0 3.500-2.700 5.800-6.500 5.800s-6.500-2.300-6.500-5.800zM12 17.500v3.500M9.400 12.600l1.900 1.900 3.500-3.600" />
            </svg>
          </span>
          <span className="wb-brand-text">
            <span className="wb-brand-name">模型接入</span>
            <span className="wb-brand-sub">Codex 订阅 · WorkBuddy</span>
          </span>
        </div>

        {GROUPS.map((group) => (
          <div key={group.key} className="wb-nav-group">
            {group.title ? <div className="wb-nav-title">{group.title}</div> : null}
            <ul className="wb-nav" aria-label={group.title ?? undefined}>
              {group.tabs.map((key) => (
                <li key={key}>
                  <button type="button" className="wb-nav-item" aria-current={tab === key ? "page" : undefined} onClick={() => go(key)} title={TABS[key].hint}>
                    <Icon name={TABS[key].icon} size={16} />
                    <span className="wb-nav-label">{TABS[key].label}</span>
                    <span className="wb-nav-count" data-alert={key === "overview" ? "true" : undefined}>
                      {countOf(key)}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        ))}

        <div className="wb-rail-foot">
          <div className="wb-rail-foot-row">
            <span className="wb-foot-dot" data-tone={codexNow.tone} aria-hidden="true" />
            Codex 订阅 · {codexNow.label}
          </div>
          <div className="wb-rail-foot-row">
            <span className="wb-foot-dot" data-tone={hubNow.tone} aria-hidden="true" />
            WorkBuddy · {hubNow.label}
          </div>
          <div className="wb-rail-foot-row is-muted">登录只读，不显示令牌</div>
        </div>
      </nav>

      <main className="wb-main" id="main">
        <header className="wb-top">
          <div className="wb-top-heading">
            <div className="wb-top-kicker">{GROUP_LABEL[current.group]}</div>
            <div className="wb-top-sub">{current.hint}</div>
          </div>
          <div className="wb-top-tools">{tools()}</div>
        </header>

        {engine?.snapshot && engine.failure ? (
          <div className="wb-failure" role="alert">
            <span className="wb-failure-icon" aria-hidden="true">
              <Icon name="alert" size={16} />
            </span>
            <div className="wb-failure-text">{engine.failure}</div>
            <button type="button" className="wb-btn wb-btn-ghost wb-btn-small" onClick={engine.reload} disabled={engine.loading}>
              重新读取
            </button>
          </div>
        ) : null}

        <div key={tab} className="wb-scroll">
          {page()}
        </div>

        {toast ? (
          <div className="wb-toast" role="status">
            <span className="wb-toast-dot" aria-hidden="true" />
            {toast}
          </div>
        ) : null}
      </main>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
