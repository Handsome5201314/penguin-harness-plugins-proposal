import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { Button } from "@prismshadow/penguin-ui";
import { Failure, Loading } from "./components.js";
import { apiGet } from "./api.js";
import { orgPath } from "./organization.js";
import { autoDispatchTarget, dispatchHelp } from "./collaboration.js";
import { Network,useConnections } from "./connections.js";
import { Office } from "./views/office.js";
import { Showcase } from "./views/showcase.js";
import { HomeView, useHome } from "./views/home.js";
import { urgent } from "./views/focus.js";
import { OrganizationView } from "./views/organization.js";
import { ExecutorsView } from "./views/executors.js";
import { DaemonsView } from "./views/daemons.js";
import { CompanyView } from "./views/company.js";
import { PersonalView } from "./views/personal.js";
import { TasksView } from "./views/tasks.js";
import type { TaskFilter } from "./views/tasks.js";
import { BillingView } from "./views/billing.js";
import { ActivityView } from "./views/activity.js";
import { OnboardingView } from "./views/onboarding.js";
import { CapabilityView } from "./views/capability.js";
import { SchedulingView } from "./views/scheduling.js";
import { BusinessView } from "./views/business.js";
import { SettingsView } from "./views/settings.js";
import { CollabView } from "./views/collab.js";
import { ProjectPages } from "./pm/app.js";
import { Finder, Lens } from "./finder.js";
import type { Hit } from "./finder.js";
import type { AssignmentRow, ExecutorView, NativeTicket, StatusBody } from "./types.js";

type ViewKey =
  | "office"
  | "home"
  | "organization"
  | "executors"
  | "daemons"
  | "company"
  | "personal"
  | "tasks"
  | "activity"
  | "billing"
  | "onboarding"
  | "capability"
  | "scheduling"
  | "business"
  | "settings"
  | PmKey
  | "collab";
type PmKey = "dashboard" | "projects" | "board" | "gantt" | "approvals" | "costs";
const PM: readonly string[] = ["dashboard", "projects", "board", "gantt", "approvals", "costs"];

const VIEWS: Array<{ key: ViewKey; label: string; hint: string }> = [
  { key: "home", label: "指挥台", hint: "等你处理的事与正在推进的工作" },
  { key: "office", label:"数字办公室", hint:"谁在干活、谁在等你、谁卡住了" },
  { key: "company", label: "公司卡与授权", hint: "员工、外聘专家与可见范围" },
  { key: "organization", label: "组织与工具", hint: "岗位负责、工具执行、交付核对" },
  { key: "executors", label: "执行器管理", hint: "注册、授权与心跳" },
  { key: "personal", label: "协作申请与配对", hint: "个人智能体配对与公司协作请求" },
  { key: "daemons", label: "本机守护", hint: "执行器常驻进程：自动拉起、状态与启停" },
  { key: "dashboard", label: "总览", hint: "公司所有项目的一页总览" },
  { key: "projects", label: "项目", hint: "项目的创建、负责人、预算与状态" },
  { key: "board", label: "看板", hint: "按项目或跨项目查看任务" },
  { key: "gantt", label: "甘特图", hint: "时间线、依赖、里程碑与延期" },
  { key: "approvals", label: "阻塞与审批", hint: "项目的阻塞、预算和计划变更" },
  { key: "costs", label: "成本", hint: "预算、实际与预计成本" },
  { key: "collab", label: "协作项目", hint: "分享给外面的人一起做，成果收回公司工单" },
  { key: "tasks", label: "任务中心", hint: "领取、验收与返工" },
  { key: "activity", label: "运行动态", hint: "对话运行与工具调用" },
  { key: "billing", label: "账单", hint: "自报用量与核对" },
  { key: "onboarding", label: "接入指引", hint: "协议、提示词与自检" },
  { key: "capability", label: "组织能力", hint: "成功率与分配建议" },
  { key: "scheduling", label: "智能调度", hint: "授权能力、预算、熔断与路由" },
  { key: "business", label: "经营闭环", hint: "目标拆解、交付、成本、收入与复盘" },
  { key: "settings", label: "审计与设置", hint: "留痕、成本与停用" },
];

/** Six places instead of twenty-two; the pages of one place are its segments, in this order. */
const GROUPS: Array<{ label: string; views: ViewKey[] }> = [
  { label: "指挥台", views: ["home"] },
  { label: "办公室", views: ["office"] },
  { label: "项目", views: ["dashboard", "projects", "board", "gantt", "approvals", "costs", "collab"] },
  { label: "工单", views: ["tasks", "business", "activity", "organization", "company"] },
  { label: "入口", views: ["executors", "personal", "onboarding", "daemons", "capability", "scheduling"] },
  { label: "设置", views: ["settings", "billing"] },
];
const labelOf = (key: ViewKey): string => VIEWS.find((v) => v.key === key)!.label;

interface Toast {
  id: number;
  message: string;
  tone: "ok" | "error";
}

const GLYPHS: Record<string, string> = {
  指挥台: "M2 8.5 8 3l6 5.5M4 7.5V13h3V9.5h2V13h3V7.5",
  办公室: "M2 14V5h5v9M7 14V2h7v12M1 14h14M9 5h3M9 8h3M9 11h3",
  项目: "M2 4h4l1.5 2H14v7H2Z",
  工单: "M3 4.5h10M3 8h10M3 11.5h6",
  入口: "M8 8.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5ZM2.8 13.5c0-2.3 2.3-4 5.2-4s5.2 1.7 5.2 4",
  设置: "M2 5h7M12.6 5H14M2 11h1.4M7 11h7M10.8 6.8a1.8 1.8 0 1 0 0-3.6 1.8 1.8 0 0 0 0 3.6ZM5.2 12.8a1.8 1.8 0 1 0 0-3.6 1.8 1.8 0 0 0 0 3.6Z",
};

/** A row of choices with one thumb that slides to the chosen one. */
function Thumb({ at, className, label, children }: { at: string; className: string; label: string; children: ReactNode }) {
  const row = useRef<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    const e = row.current;
    if (!e) return;
    const place = (): void => {
      const on = e.querySelector<HTMLElement>("[data-on=true]");
      e.style.setProperty("--x", (on?.offsetLeft ?? 0) + "px");
      e.style.setProperty("--w", (on?.offsetWidth ?? 0) + "px");
    };
    place();
    const on = e.querySelector<HTMLElement>("[data-on=true]");
    if (on && e.scrollWidth > e.clientWidth) e.scrollLeft = on.offsetLeft - (e.clientWidth - on.offsetWidth) / 2;
    // The thumb slides only between choices, not into its first place.
    const ready = requestAnimationFrame(() => e.setAttribute("data-ready", ""));
    const watch = new ResizeObserver(place);
    watch.observe(e);
    return () => { cancelAnimationFrame(ready); watch.disconnect(); };
  }, [at]);
  return <div ref={row} className={"thumb " + className} role="group" aria-label={label}>{children}</div>;
}

/** `/board`, or `/project/<id>` for one project's own page, which belongs to the projects tab. */
function placeOf(raw: string): { view: ViewKey; at: string } | null {
  let at = raw.replace(/^#?\/?/, "/");
  try { at = decodeURIComponent(at); } catch { return null; }
  if (/^\/project\/[A-Za-z0-9_-]+$/.test(at)) return { view: "projects", at };
  const found = VIEWS.find((view) => at.split("?")[0] === `/${view.key}`);
  return found ? { view: found.key, at } : null;
}
const hashPlace = (): { view: ViewKey; at: string } => placeOf(location.hash) ?? { view: "home", at: "/home" };

function App() {
  const connections=useConnections();
  const home=useHome();
  const [status, setStatus] = useState<StatusBody | null>(null);
  const [executors, setExecutors] = useState<ExecutorView[]>([]);
  const [assignments, setAssignments] = useState<AssignmentRow[]>([]);
  const [tickets, setTickets] = useState<NativeTicket[]>([]);
  const [ticketsError, setTicketsError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [place, setPlace] = useState(hashPlace);
  const view = place.view;
  const [taskFilter, setTaskFilter] = useState<TaskFilter>("all");
  const [creatingExecutor, setCreatingExecutor] = useState(false);
  const [suggestion, setSuggestion] = useState<{kind: string; name: string} | null>(null);
  const [creatingAssignment, setCreatingAssignment] = useState(false);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [onboard, setOnboard] = useState<{ executorId: string | null; code: string | null }>({
    executorId: null,
    code: null,
  });
  const [toasts, setToasts] = useState<Toast[]>([]);
  const toastSeq = useRef(0);
  const [finding, setFinding] = useState(false), [person, setPerson] = useState("");

  const notify = useCallback((message: string, tone: "ok" | "error" = "ok") => {
    toastSeq.current += 1;
    const id = toastSeq.current;
    setToasts((current) => [...current.slice(-3), { id, message, tone }]);
    setTimeout(() => setToasts((current) => current.filter((item) => item.id !== id)), 5000);
  }, []);

  const attempted=useRef(new Set<string>());
  useEffect(()=>{
    if (!status || error || ticketsError || document.visibilityState!=="visible") return;
    for (const row of assignments) {
      const c=row.collaboration;
      if (!c || attempted.current.has(c.key)) continue;
      const key="agw-help:"+row.id;
      let saved:string|null=null;
      try { saved=sessionStorage.getItem(key); } catch { continue; }
      const helperId=autoDispatchTarget(row,executors,row.helperId??"",saved,document.visibilityState==="visible");
      if (!helperId) continue;
      attempted.current.add(c.key);
      void dispatchHelp(status.settings,row,helperId,true).then(()=>{
        notify("已按本单授权派发 WorkBuddy 协作子单。");
        try { sessionStorage.removeItem(key); } catch { /* already linked on the server */ }
      }).catch(()=>notify("自动协作未完成，请在任务中心核对子单并续派。","error"));
    }
  },[assignments,executors,status,error,ticketsError,notify]);

  const refresh = useCallback(async () => {
    try {
      const [statusBody, executorBody, assignmentBody, ticketBody] = await Promise.all([
        apiGet<StatusBody>("/status"),
        apiGet<{ ok: true; executors: ExecutorView[] }>("/executors"),
        apiGet<{ ok: true; assignments: AssignmentRow[] }>("/assignments"),
        apiGet<{ ok: true; tickets: NativeTicket[]; error: string | null }>("/tickets"),
      ]);
      setStatus(statusBody);
      setExecutors(executorBody.executors);
      setAssignments(assignmentBody.assignments);
      setTickets(ticketBody.tickets);
      setTicketsError(ticketBody.error);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, []);

  useEffect(() => {
    void refresh();
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") void refresh();
    }, 6000);
    const onVisible = (): void => {
      if (document.visibilityState === "visible") void refresh();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [refresh]);

  useEffect(() => {
    const onHash = (): void => {
      const next = hashPlace();
      setDetailId(null);
      setPlace(next);
      if (window.parent !== window) window.parent.postMessage({ type: "penguin:location", at: next.at }, location.origin);
    };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  useEffect(() => {
    const onMessage = (event: MessageEvent): void => {
      if (event.source !== window.parent || event.origin !== location.origin) return;
      const data: unknown = event.data;
      if (typeof data !== "object" || data === null) return;
      const record = data as Record<string, unknown>;
      if (record.type !== "penguin:location" || typeof record.at !== "string") return;
      const next = placeOf(record.at);
      if (next) { setDetailId(null); setPlace(next); }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);

  const go = useCallback((next: ViewKey, id: string | null = null, at = `/${next}`) => {
    setDetailId(id);
    setPlace({ view: next, at });
    document.querySelector(".agw-main")?.scrollTo(0,0);
    history.replaceState(null, "", `#${at}`);
    try {
      if (window.parent !== window) {
        window.parent.postMessage({ type: "penguin:location", at }, location.origin);
      }
    } catch {
      // a stand-alone page has no parent to tell
    }
  }, []);

  useEffect(() => {
    document.querySelector(".agw-main")?.scrollTo(0,0);
    window.scrollTo(0,0);
  }, [view]);

  /** The project pages name their own places. */
  const goProject = useCallback((at: string) => {
    const next = placeOf(at);
    if (next) go(next.view, null, next.at);
  }, [go]);
  const openFromProject = useCallback((next: "tasks" | "collab", id?: string) => go(next, id ?? null), [go]);
  const signs = (home.data?.inbox ?? []).filter((item) => item.kind === "plan" || item.kind === "collab").length;

  const openTasks = useCallback(
    (filter: string) => {
      setTaskFilter((filter as TaskFilter) ?? "all");
      go("tasks");
    },
    [go],
  );

  const pages = useMemo(() => GROUPS.flatMap((g) => g.views.map((key): Hit => ({
    key, group: "页面", title: labelOf(key), note: VIEWS.find((v) => v.key === key)!.hint, run: () => go(key),
  }))), [go]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      const typing = event.target instanceof HTMLElement && event.target.matches("input,textarea,select,[contenteditable]");
      if (!((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") && !(event.key === "/" && !typing)) return;
      if (document.querySelector("[aria-modal=true]")) return;
      event.preventDefault();
      event.stopPropagation();
      setFinding(true);
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, []);
  const openTicket = useCallback((id: string) => {
    if (!status) return;
    const to = orgPath(status.settings) + "/tickets?ticket=" + encodeURIComponent(id);
    if (window.parent === window) location.assign(to);
    else window.parent.postMessage({ type: "penguin:navigate", to }, location.origin);
  }, [status]);

  if (!status && !error) {
    return (
      <div className="agw-shell agw-shell-centered">
        <Loading label="正在读取公司总控台" />
      </div>
    );
  }
  if (!status) {
    return (
      <div className="agw-shell agw-shell-centered">
        <Failure message={error ?? "未知错误"} onRetry={() => void refresh()} />
      </div>
    );
  }

  const network=<Network connections={connections} executors={executors.filter(e=>e.status!=="revoked")} pair={()=>go("personal")} inspect={id=>go("executors",id)} stopped={status.settings.emergencyStop} stale={!!error}/>;
  const group = GROUPS.find((g) => g.views.includes(view))!;
  return (
    <div className="agw-shell">
      <header className="bar">
        <div className="bar-brand">
          <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M3 5.4h4.2a2.6 2.6 0 0 1 2.6 2.6v4a2.6 2.6 0 0 0 2.6 2.6H17M3 10h14M3 14.6h2.6M14.4 5.4H17" /></svg>
          <b>公司总控台</b>
        </div>
        <nav aria-label="主导航">
          <Thumb at={group.label} className="bar-nav" label="主导航">
            {GROUPS.map((item) => {
              const n = item.label === "指挥台" ? (home.data?.inbox ?? []).filter(urgent).length : item.label === "项目" ? signs : 0;
              return (
                <button key={item.label} type="button" data-on={item === group} aria-current={item === group ? "page" : undefined} onClick={() => go(item.views[0]!)}>
                  <svg viewBox="0 0 16 16" aria-hidden="true"><path d={GLYPHS[item.label]} /></svg>
                  <span>{item.label}</span>
                  {n > 0 && <em aria-label={`${n} 件事等你处理`}>{n}</em>}
                </button>
              );
            })}
          </Thumb>
        </nav>
        <div className="bar-end">
          <span className="bar-live" data-off={!status.gateway.running} title={`v${status.app.version} · 协议 ${status.app.protocol} · ${status.gateway.running ? `监听 ${status.gateway.port}` : "监听未启动"}`}>{status.gateway.running ? "运行中" : "监听未启动"}</span>
          <button type="button" className="bar-find" aria-label="搜索" title="搜索（Ctrl + K）" onClick={() => setFinding(true)}><Lens /><span>搜索</span><kbd>Ctrl K</kbd></button>
        </div>
      </header>

      <main className="agw-main">
        {group.views.length > 1 && <div className="place">
          <h2>{group.label}</h2>
          <Thumb at={view} className="agw-tabs" label="页面">
            {group.views.map((key) => (
              <button key={key} type="button" title={VIEWS.find((v) => v.key === key)!.hint} data-on={view === key} aria-pressed={view === key} onClick={() => go(key)}>{labelOf(key)}</button>
            ))}
          </Thumb>
        </div>}
        {error && (
          <div className="agw-banner" role="alert">
            读取数据失败：{error}
            <Button size="xs" variant="secondary" type="button" onClick={() => void refresh()}>
              重试
            </Button>
          </div>
        )}

        {PM.includes(view) && <ProjectPages at={place} go={goProject} open={openFromProject} />}
        {view === "collab" && <CollabView initial={detailId} notify={notify} onProject={(id) => goProject(`/project/${id}`)} />}
        {view === "office" && (
          <Office settings={status.settings} home={home} notify={notify} go={go} pick={person} onPick={setPerson}
            onTask={(id) => { setTaskFilter("all"); go("tasks", id); }} onRequest={(ticket) => go("personal", ticket)} />
        )}
        {view === "home" && (
          <HomeView home={home} network={network} settings={status.settings} notify={notify}
            onTask={(id) => { setTaskFilter("all"); go("tasks", id); }} onRequest={(ticket) => go("personal", ticket)} />
        )}

        {view === "organization" && (
          <OrganizationView connections={connections} onPair={ticket=>go("personal",ticket)} network={network} status={status} executors={executors} assignments={assignments}
            tickets={tickets} ticketsError={ticketsError} stale={!!error}
            onExecutor={(id) => go("executors",id)}
            onTask={(id) => { setTaskFilter("all"); go("tasks",id); }}
            onNewTask={() => { openTasks("all"); setCreatingAssignment(true); }}
            onConnect={(kind,name) => {
              go("executors");
              setSuggestion({kind,name});
              setCreatingExecutor(true);
            }}
            onManage={() => go("executors")} />
        )}

        {view === "executors" && (
          <ExecutorsView onPersonal={(name)=>{setCreatingExecutor(false);setSuggestion(null);go("personal",name?"add:"+name:null)}}
            initialId={detailId}
            suggestion={suggestion}
            status={status}
            executors={executors}
            onRefresh={refresh}
            notify={notify}
            creating={creatingExecutor}
            onCreatingChange={(open) => {
              if (!open) setSuggestion(null);
              setCreatingExecutor(open);
            }}
            onOnboard={(executorId, code) => {
              setOnboard({ executorId, code });
              go("onboarding");
            }}
          />
        )}

        {view === "daemons" && <DaemonsView notify={notify} />}
        {view === "company" && <CompanyView network={network} />}
        {view === "personal" && <PersonalView focus={detailId} settings={status.settings} />}

        {view === "tasks" && (
          <TasksView
            initialId={detailId}
            status={status}
            assignments={assignments}
            executors={executors}
            tickets={tickets}
            ticketsError={ticketsError}
            filter={taskFilter}
            onFilterChange={setTaskFilter}
            onRefresh={refresh}
            notify={notify}
            creating={creatingAssignment}
            onCreatingChange={setCreatingAssignment}
          />
        )}

        {view === "activity" && <ActivityView executors={executors} />}

        {view === "billing" && <BillingView notify={notify} />}

        {view === "onboarding" && (
          <OnboardingView onPersonal={()=>go("personal")}
            status={status}
            executors={executors}
            initialExecutorId={onboard.executorId}
            initialCode={onboard.code}
            onRefresh={refresh}
            notify={notify}
          />
        )}

        {view === "capability" && (
          <CapabilityView
            executors={executors}
            assignments={assignments}
            onOpenExecutors={() => go("executors")}
          />
        )}

        {view === "scheduling" && (
          <SchedulingView
            executors={executors}
            tickets={tickets}
            onRefresh={refresh}
            notify={notify}
          />
        )}

        {view === "business" && <BusinessView onRefresh={refresh} notify={notify} />}

        {view === "settings" && <SettingsView status={status} onRefresh={refresh} notify={notify} />}
      </main>

      {finding && <Finder pages={pages} tickets={tickets} onPerson={(id) => { setPerson(id); go("office"); }} onTicket={openTicket} onClose={() => setFinding(false)} />}
      <div className="agw-toasts" aria-live="polite" aria-atomic="false">
        {toasts.map((toast) => (
          <div key={toast.id} className={`agw-toast agw-toast-${toast.tone}`}>
            {toast.message}
          </div>
        ))}
      </div>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(/^#\/?show$/.test(location.hash) ? <Showcase load={() => apiGet("/showcase")} /> : <App />);
