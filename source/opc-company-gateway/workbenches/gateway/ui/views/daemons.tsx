import { useCallback, useEffect, useState } from "react";
import { Button } from "@prismshadow/penguin-ui";
import { apiGet, apiSend } from "../api.js";
import { Empty, Failure, Loading, Panel, StatusBadge } from "../components.js";
import { clockOf, relTime } from "../format.js";
import type { StatusStyle } from "../format.js";

interface LocalDaemonView {
  id: string;
  label: string;
  kind: string;
  script: string;
  configured: boolean;
  configureHint: string | null;
  running: boolean;
  pid: number | null;
  state: "running" | "stopped" | "not_configured" | "error";
  connected: boolean | null;
  ready: boolean | null;
  busy: number | null;
  assigned: number | null;
  lastBeat: string | null;
  lastPoll: string | null;
  statusAt: string | null;
  lastOutcome: string | null;
  errorType: string | null;
  lastError: string | null;
}

interface LocalDaemonsBody {
  ok: true;
  available: boolean;
  root: string | null;
  daemons: LocalDaemonView[];
}

interface ActionBody {
  ok: true;
  daemon: LocalDaemonView;
  daemons: LocalDaemonView[];
}

const DAEMON_STATE: Record<LocalDaemonView["state"], StatusStyle> = {
  running: { label: "运行中", tone: "success" },
  stopped: { label: "已停止", tone: "neutral" },
  not_configured: { label: "未配置", tone: "attention" },
  error: { label: "异常", tone: "danger" },
};

export function DaemonsView({
  notify,
}: {
  notify: (message: string, tone?: "ok" | "error") => void;
}) {
  const [body, setBody] = useState<LocalDaemonsBody | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await apiGet<LocalDaemonsBody>("/local-daemons");
      setBody(res);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, []);

  useEffect(() => {
    void load();
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") void load();
    }, 6000);
    return () => clearInterval(timer);
  }, [load]);

  const act = useCallback(
    async (id: string, action: "start" | "stop" | "restart") => {
      setBusyId(id);
      try {
        const res = await apiSend<ActionBody>(`/local-daemons/${id}/${action}`, {});
        setBody((prev) => (prev ? { ...prev, daemons: res.daemons } : prev));
        const label = res.daemon.label;
        if (res.daemon.lastError) notify(res.daemon.lastError, "error");
        else if (action === "start") notify(res.daemon.running ? `${label} 已启动` : `${label} 未能启动，请查看状态`, res.daemon.running ? "ok" : "error");
        else if (action === "stop") notify(res.daemon.running ? `${label} 仍在停止中` : `${label} 已停止`);
        else notify(res.daemon.running ? `${label} 已重启` : `${label} 未能重启`, res.daemon.running ? "ok" : "error");
      } catch (err) {
        notify(err instanceof Error ? err.message : String(err), "error");
      } finally {
        setBusyId(null);
        void load();
      }
    },
    [load, notify],
  );

  if (!body && !error) return <Loading label="正在读取本机守护" />;
  if (!body) return <Failure message={error ?? "未知错误"} onRetry={() => void load()} />;

  return (
    <div className="agw-view">
      <header className="agw-view-head">
        <div>
          <h1 className="agw-view-title">本机执行器守护</h1>
          <p className="agw-view-sub">
            随公司服务端加载自动拉起，由公司总控台统一托管：插件加载即启动，宿主停止时一起停，意外掉线 15 秒内自动补起。
          </p>
        </div>
        <Button size="sm" variant="secondary" type="button" onClick={() => void load()}>
          刷新
        </Button>
      </header>

      {!body.available && (
        <div className="agw-banner" role="alert">
          本机守护模块未启用（插件后端未加载 LocalDaemons）。
        </div>
      )}

      <Panel
        title="守护进程"
        description={`守护脚本根目录：${body.root ?? "—"} · 页面点“停止”的守护在下次插件加载前不会被自动拉起。`}
      >
        {body.daemons.length === 0 ? (
          <Empty title="没有守护" description="本机执行器守护为空。" />
        ) : (
          <div className="agw-table-wrap">
            <table className="agw-table">
              <thead>
                <tr>
                  <th scope="col">守护</th>
                  <th scope="col">状态</th>
                  <th scope="col">最近心跳</th>
                  <th scope="col">最近长轮询</th>
                  <th scope="col">当前</th>
                  <th scope="col">操作</th>
                </tr>
              </thead>
              <tbody>
                {body.daemons.map((daemon) => {
                  const busy = busyId === daemon.id;
                  const badge = DAEMON_STATE[daemon.state] ?? { label: daemon.state, tone: "neutral" as const };
                  const offlineInfo = daemon.state === "not_configured";
                  return (
                    <tr key={daemon.id}>
                      <td>
                        <div>{daemon.label}</div>
                        <div className="agw-subtle">{daemon.script}</div>
                      </td>
                      <td>
                        <StatusBadge tone={badge.tone} label={badge.label} />
                        {daemon.pid !== null && <div className="agw-subtle">pid {daemon.pid}</div>}
                        {daemon.lastError && <div className="agw-subtle">{daemon.lastError}</div>}
                        {daemon.configureHint && <div className="agw-subtle">{daemon.configureHint}</div>}
                      </td>
                      <td>
                        {!offlineInfo && daemon.lastBeat ? (
                          <>
                            <div>{relTime(daemon.lastBeat)}</div>
                            <div className="agw-subtle">{clockOf(daemon.lastBeat)}</div>
                          </>
                        ) : (
                          "—"
                        )}
                      </td>
                      <td>
                        {!offlineInfo && daemon.lastPoll ? (
                          <>
                            <div>{relTime(daemon.lastPoll)}</div>
                            <div className="agw-subtle">{clockOf(daemon.lastPoll)}</div>
                          </>
                        ) : (
                          "—"
                        )}
                      </td>
                      <td>
                        {offlineInfo
                          ? "—"
                          : daemon.running
                            ? `${daemon.connected === false ? "重连中" : "在线"}${daemon.busy ? ` · 忙 ${daemon.busy}` : ""}${daemon.assigned ? ` · 待办 ${daemon.assigned}` : ""}`
                            : "—"}
                      </td>
                      <td className="agw-row-actions">
                        {daemon.configured && !daemon.pid && (
                          <Button size="xs" variant="secondary" type="button" disabled={busy || Boolean(daemon.pid && daemon.busy)} onClick={() => void act(daemon.id, "start")}>
                            启动
                          </Button>
                        )}
                        {daemon.pid !== null && (
                          <>
                            <Button size="xs" variant="ghost" type="button" disabled={busy || Boolean(daemon.pid && daemon.busy)} onClick={() => void act(daemon.id, "restart")}>
                              重启
                            </Button>
                            <Button size="xs" variant="danger" type="button" disabled={busy || Boolean(daemon.pid && daemon.busy)} onClick={() => void act(daemon.id, "stop")}>
                              停止
                            </Button>
                          </>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
    </div>
  );
}
