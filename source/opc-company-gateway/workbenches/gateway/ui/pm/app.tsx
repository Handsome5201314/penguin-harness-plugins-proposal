/**
 * The project pages inside the company console: one data load, and the writes every screen shares.
 * The console owns the navigation and the address; these pages get their place from it.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { Button, Toaster, toastError, toastSuccess } from "@prismshadow/penguin-ui";
import {
  apiGet,
  apiSend,
  createTicket,
  currentActor,
  framePlacement,
  gatewayAct,
  gatewayAssignments,
  gatewayDispatch,
  gatewayExecutors,
  gatewayStatus,
  moveTicket,
  blockTicket,
  opsInventory,
  progressTicket,
  readFinance,
  unblockTicket,
  updateTicket,
} from "./api.js";
import type { GatewayAssignment, GatewayExecutor, GatewayStatus, FinanceResponse, OpsInventory } from "./api.js";
import { ErrorPanel, Loading } from "./components.js";
import { errorText } from "./components.js";
import type { Settings, Snapshot } from "./types.js";
import { Dashboard } from "./views/dashboard.js";
import { Projects } from "./views/projects.js";
import { Board } from "./views/board.js";
import { Gantt } from "./views/gantt.js";
import { Approvals } from "./views/approvals.js";
import { Costs } from "./views/costs.js";
import { ProjectWorkspace } from "./views/project.js";
import { SettingsPanel } from "./views/settings.js";

export type ViewKey = "dashboard" | "projects" | "board" | "gantt" | "approvals" | "costs" | "project";

export interface AppCtx {
  snap: Snapshot;
  actor: string;
  placement: { projectId: string; agentId: string } | null;
  reload: () => Promise<void>;
  /** Run a write, tell the person what happened, then reload the snapshot. */
  perform: (work: () => Promise<unknown>, doneText?: string) => Promise<boolean>;
  hub: {
    createProject: (payload: Record<string, unknown>) => Promise<unknown>;
    patchProject: (id: string, payload: Record<string, unknown>) => Promise<unknown>;
    createMilestone: (payload: Record<string, unknown>) => Promise<unknown>;
    patchMilestone: (id: string, payload: Record<string, unknown>) => Promise<unknown>;
    deleteMilestone: (id: string) => Promise<unknown>;
    savePlan: (ticketId: string, payload: Record<string, unknown>) => Promise<unknown>;
    unplan: (ticketId: string) => Promise<unknown>;
    createApproval: (payload: Record<string, unknown>) => Promise<unknown>;
    decide: (id: string, decision: "approve" | "reject", note: string) => Promise<unknown>;
    createBlocker: (payload: Record<string, unknown>) => Promise<unknown>;
    resolveBlocker: (id: string, text: string) => Promise<unknown>;
    noteBlocker: (id: string, text: string) => Promise<unknown>;
    addCost: (payload: Record<string, unknown>) => Promise<unknown>;
    deleteCost: (id: string) => Promise<unknown>;
    addLink: (payload: Record<string, unknown>) => Promise<unknown>;
    removeLink: (id: string) => Promise<unknown>;
    saveSettings: (payload: Record<string, unknown>) => Promise<unknown>;
    setRole: (principal: string, role: string) => Promise<unknown>;
    importOpsProjects: (projects: Array<Record<string, unknown>>) => Promise<unknown>;
    syncFinance: (payload: Record<string, unknown>) => Promise<unknown>;
  };
  org: {
    createTicket: (payload: Record<string, unknown>) => Promise<{ ticketId: string }>;
    move: (ticketId: string, status: string, reason: string) => Promise<void>;
    block: (ticketId: string, reason: string, by: string) => Promise<void>;
    unblock: (ticketId: string) => Promise<void>;
    update: (ticketId: string, payload: Record<string, unknown>) => Promise<void>;
    progress: (ticketId: string, text: string) => Promise<void>;
    finance: (period: string) => Promise<FinanceResponse>;
  } | null;
  gateway: {
    status: GatewayStatus | null;
    executors: GatewayExecutor[];
    assignments: GatewayAssignment[];
    error: string | null;
    refresh: () => Promise<void>;
    dispatch: (ticketId: string, executorId: string, note: string) => Promise<unknown>;
    act: (assignmentId: string, action: "accept" | "rework" | "cancel" | "approve" | "launch" | "recover", payload: Record<string, unknown>) => Promise<unknown>;
  };
  ops: { inventory: OpsInventory | null; error: string | null; refresh: () => Promise<void> };
  names: Map<string, string>;
  places: { projectId: string; at: string };
  go: (at: string) => void;
  /** Another page of the console. */
  open: (view: "tasks" | "collab", id?: string) => void;
}

const Ctx = createContext<AppCtx | null>(null);

export function useApp(): AppCtx {
  const value = useContext(Ctx);
  if (!value) throw new Error("App context is missing");
  return value;
}

const NAV: Array<{ key: ViewKey; label: string; hint: string }> = [
  { key: "dashboard", label: "项目总览", hint: "公司所有项目的一页总览" },
  { key: "projects", label: "项目", hint: "项目的创建、负责人、预算与状态" },
  { key: "board", label: "项目看板", hint: "按项目或跨项目查看任务" },
  { key: "gantt", label: "甘特图与里程碑", hint: "时间线、依赖与延期" },
  { key: "approvals", label: "阻塞与审批", hint: "登记项目的阻塞、预算和计划变更；等你处理的都会出现在公司总控台" },
  { key: "costs", label: "项目成本中心", hint: "预算、实际与预计成本" },
];

/** Every place the page can be: the modules, and one project's workspace. */
const KNOWN_VIEWS: readonly ViewKey[] = [...NAV.map((item) => item.key), "project"];

export interface PagePlace { at: string }
function parsePlace(raw: string): { view: ViewKey; projectId: string } {
  const match = /^\/([a-z]+)(?:\/([A-Za-z0-9_-]+))?/.exec(raw);
  const key = (match?.[1] ?? "dashboard") as ViewKey;
  return { view: KNOWN_VIEWS.includes(key) ? key : "dashboard", projectId: match?.[2] ?? "" };
}

export function ProjectPages({ at, go, open }: { at: PagePlace; go: (at: string) => void; open: AppCtx["open"] }) {
  const [snap, setSnap] = useState<Snapshot | null>(null);
  const [failure, setFailure] = useState<{ message: string; hint: string | null } | null>(null);
  const [actor, setActor] = useState("");
  const [actorError, setActorError] = useState<string | null>(null);
  const place = useMemo(() => parsePlace(at.at), [at]);
  const [gateway, setGateway] = useState<{ status: GatewayStatus | null; executors: GatewayExecutor[]; assignments: GatewayAssignment[]; error: string | null }>({
    status: null,
    executors: [],
    assignments: [],
    error: null,
  });
  const [ops, setOps] = useState<{ inventory: OpsInventory | null; error: string | null }>({ inventory: null, error: null });
  const [settingsOpen, setSettingsOpen] = useState(false);
  const placement = useMemo(() => framePlacement(), []);
  const placementRef = useRef(placement);
  placementRef.current = placement;

  const reload = useCallback(async () => {
    try {
      const next = await apiGet<Snapshot>("/snapshot");
      setSnap(next);
      setFailure(null);
    } catch (err) {
      setFailure({ message: errorText(err), hint: null });
    }
  }, []);

  const refreshGateway = useCallback(async () => {
    const at = placementRef.current;
    if (!at) {
      setGateway({ status: null, executors: [], assignments: [], error: "这个页面不在应用窗口里，无法访问公司总控台。" });
      return;
    }
    try {
      const [status, executors, assignments] = await Promise.all([
        gatewayStatus(at),
        gatewayExecutors(at),
        gatewayAssignments(at),
      ]);
      setGateway({ status, executors, assignments, error: null });
    } catch (err) {
      setGateway({ status: null, executors: [], assignments: [], error: errorText(err) });
    }
  }, []);

  const refreshOps = useCallback(async () => {
    const at = placementRef.current;
    if (!at) {
      setOps({ inventory: null, error: "这个页面不在应用窗口里，无法访问运维中心。" });
      return;
    }
    try {
      setOps({ inventory: await opsInventory(at), error: null });
    } catch (err) {
      setOps({ inventory: null, error: errorText(err) });
    }
  }, []);

  const loadActor = useCallback(async () => {
    setActorError(null);
    try {
      setActor(await currentActor());
    } catch (err) {
      setActorError(errorText(err));
    }
  }, []);

  useEffect(() => {
    void reload();
    void loadActor();
  }, [reload, loadActor]);

  useEffect(() => {
    void refreshGateway();
    void refreshOps();
  }, [refreshGateway, refreshOps]);

  const perform = useCallback(
    async (work: () => Promise<unknown>, doneText?: string) => {
      try {
        await work();
        if (doneText) toastSuccess(doneText);
        await reload();
        return true;
      } catch (err) {
        toastError(errorText(err));
        return false;
      }
    },
    [reload],
  );

  const names = useMemo(() => {
    const map = new Map<string, string>();
    for (const employee of snap?.chart ?? []) map.set(`agent:${employee.agentId}`, employee.name);
    map.set("user:admin", "董事长");
    return map;
  }, [snap]);

  const ctx = useMemo<AppCtx | null>(() => {
    if (!snap) return null;
    const seat = placement;
    const settings: Settings = snap.settings;
    const need = (): { projectId: string; agentId: string } => {
      if (!seat) throw new Error("这个页面不在应用窗口里，无法调用原生与网关接口。");
      return seat;
    };
    return {
      snap,
      actor: actor || "user:admin",
      placement: seat,
      reload,
      perform,
      names,
      places: { projectId: place.projectId, at: at.at },
      go,
      open,
      hub: {
        createProject: (payload) => apiSend("/projects", { ...payload, actor }),
        patchProject: (id, payload) => apiSend(`/projects/${id}`, { ...payload, actor }, "PATCH"),
        createMilestone: (payload) => apiSend("/milestones", { ...payload, actor }),
        patchMilestone: (id, payload) => apiSend(`/milestones/${id}`, { ...payload, actor }, "PATCH"),
        deleteMilestone: (id) => apiSend(`/milestones/${id}`, { actor }, "DELETE"),
        savePlan: (ticketId, payload) => apiSend(`/tasks/${ticketId}`, { ...payload, actor }, "PUT"),
        unplan: (ticketId) => apiSend(`/tasks/${ticketId}`, { actor }, "DELETE"),
        createApproval: (payload) => apiSend("/approvals", { ...payload, actor }),
        decide: (id, decision, note) => apiSend(`/approvals/${id}/decide`, { decision, note, actor }),
        createBlocker: (payload) => apiSend("/blockers", { ...payload, actor }),
        resolveBlocker: (id, text) => apiSend(`/blockers/${id}/resolve`, { text, actor }),
        noteBlocker: (id, text) => apiSend(`/blockers/${id}/note`, { text, actor }),
        addCost: (payload) => apiSend("/costs", { ...payload, actor }),
        deleteCost: (id) => apiSend(`/costs/${id}`, { actor }, "DELETE"),
        addLink: (payload) => apiSend("/links", { ...payload, actor }),
        removeLink: (id) => apiSend(`/links/${id}`, { actor }, "DELETE"),
        saveSettings: (payload) => apiSend("/settings", { ...payload, actor }),
        setRole: (principal, role) => apiSend("/settings/roles", { principal, role, actor }),
        importOpsProjects: (projects) => apiSend("/import/ops-projects", { projects, actor }),
        syncFinance: (payload) => apiSend("/costs/finance-snapshot", { ...payload, actor }),
      },
      org: seat
        ? {
            createTicket: (payload) => createTicket(seat, settings, payload),
            move: (ticketId, status, reason) => moveTicket(seat, settings, ticketId, status, reason),
            block: (ticketId, reason, by) => blockTicket(seat, settings, ticketId, reason, by),
            unblock: (ticketId) => unblockTicket(seat, settings, ticketId),
            update: (ticketId, payload) => updateTicket(seat, settings, ticketId, payload),
            progress: (ticketId, text) => progressTicket(seat, settings, ticketId, text),
            finance: (period) => readFinance(seat, settings, period),
          }
        : null,
      gateway: {
        ...gateway,
        refresh: refreshGateway,
        dispatch: async (ticketId, executorId, note) => {
          const found = need();
          const result = await gatewayDispatch(found, { ticketId, executorId, note, actor });
          await refreshGateway();
          return result;
        },
        act: async (assignmentId, action, payload) => {
          const found = need();
          const result = await gatewayAct(found, assignmentId, action, { ...payload, actor });
          await refreshGateway();
          return result;
        },
      },
      ops: { ...ops, refresh: refreshOps },
    };
  }, [snap, actor, at, place, placement, reload, perform, names, go, open, gateway, ops, refreshGateway, refreshOps]);

  // Once there is data, a failed refresh keeps it on screen and says so above it.
  if (failure && !snap) return <ErrorPanel message={failure.message} hint={failure.hint} onRetry={() => void reload()} />;
  if (!ctx) return <Loading label="正在读取公司与项目的真实数据…" />;
  if (!actor && actorError) return <ErrorPanel message={`无法确认当前用户：${actorError}`} onRetry={() => void loadActor()} />;
  if (!actor) return <Loading label="正在确认当前用户…" />;

  const view = place.view === "project" && !place.projectId ? "projects" : place.view;
  const wide = view === "board" || view === "gantt";
  const openProject =
    view === "project" ? (ctx.snap.projects.find((item) => item.id === place.projectId) ?? null) : null;

  return (
    <Ctx.Provider value={ctx}>
      <div className="pm-app">
        <div className={`pm-main${wide ? " is-wide" : ""}`}>
          <header className="pm-topbar">
            <div className="pm-topbar-title">
              <h1 className="pm-h1">
                {openProject?.name ?? NAV.find((item) => item.key === view)?.label ?? "项目总览"}
              </h1>
              <p className="pm-caption">
                {openProject
                  ? `${openProject.code} · ${openProject.businessLine || "未分业务线"} · 项目工作区`
                  : NAV.find((item) => item.key === view)?.hint}
              </p>
            </div>
            <div className="pm-topbar-actions">
              <Button variant="secondary" size="sm" onClick={() => void Promise.all([reload(), refreshGateway(), refreshOps()])}>
                刷新
              </Button>
              <Button variant="primary" size="sm" onClick={() => go("/projects?new=1")}>
                新建项目
              </Button>
              <Button variant="ghost" size="sm" onClick={() => setSettingsOpen(true)}>
                项目设置
              </Button>
            </div>
          </header>

          {failure ? (
            <p className="pm-notice" data-tone="danger" role="alert">
              刷新失败，下面是上一次读到的数据：{failure.message}{" "}
              <button type="button" className="pm-link" onClick={() => void reload()}>
                重试
              </button>
            </p>
          ) : null}

          {ctx.snap.native.error ? (
            <p className="pm-notice" role="status">
              组织工单暂时读不到：{ctx.snap.native.error}
            </p>
          ) : null}

          {view === "dashboard" ? <Dashboard /> : null}
          {view === "projects" ? <Projects /> : null}
          {view === "board" ? <Board /> : null}
          {view === "gantt" ? <Gantt /> : null}
          {view === "approvals" ? <Approvals /> : null}
          {view === "costs" ? <Costs /> : null}
          {view === "project" ? <ProjectWorkspace key={place.projectId} projectId={place.projectId} /> : null}
        </div>
      </div>
      <SettingsPanel open={settingsOpen} onClose={() => setSettingsOpen(false)} />
      <Toaster />
    </Ctx.Provider>
  );
}

export function useNames(): Map<string, string> {
  return useApp().names;
}

export type { ReactNode };
