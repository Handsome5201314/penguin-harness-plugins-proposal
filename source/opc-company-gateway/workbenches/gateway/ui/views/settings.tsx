import { useEffect, useMemo, useState } from "react";
import { Badge, Button, Input, Select, Switch, Textarea } from "@prismshadow/penguin-ui";
import { Confirm, Empty, Failure, Field, Panel, useNow } from "../components.js";
import { apiGet, apiSend } from "../api.js";
import { AUDIT_KINDS, RUN_MODE_HINTS, RUN_MODE_LABELS, clockOf } from "../format.js";
import type { AuditEntry, Settings, StatusBody } from "../types.js";

const MODE_OPTIONS = ["event", "manual", "session-resume", "schedule"];

/** The pages that people outside this computer can reach. */
const PUBLIC_WAYS = [
  { id: "show", key: "showcasePublic", name: "对外展示页", hint: "打开后，任何人都能看到办公室的实时画面。只有岗位名、工作类别和数量，没有工单、客户和金额，也不能操作公司。" },
  { id: "personal", key: "personalPublic", name: "小豆、Dot 的入口", hint: "已配对的个人助手从这里进来。关闭后它们暂时连不上，配对不会丢。" },
  { id: "ward03", key: "ward03Public", name: "哔哔医院", hint: "网页游戏。打开后任何人都能玩，游戏程序由公司服务一起启动和停止。" },
  { id: "octop", key: "octopPublic", name: "Octop", hint: "你电脑上的 Octop，外面打开需要登录。关闭后只能在这台电脑上用，小智设备也会连不上。" },
] as const;
const TUNNEL_STATES = { off: ["已关闭", "neutral"], connecting: ["连接中", "attention"], online: ["已连上", "success"], waiting: ["等待重连", "danger"] } as const;

interface FormState {
  orgId: string;
  ticketRoot: string;
  port: string;
  heartbeatSeconds: string;
  offlineAfterSeconds: string;
  leaseMinutes: string;
  taskTimeoutMinutes: string;
  maxConcurrentPerExecutor: string;
  costCapUsdPerDay: string;
  workspaceRoots: string;
  ceoAgentId: string;
  ceoNotifyEnabled: boolean;
  ceoNotifyThrottleMinutes: string;
  ceoActivityWakesPerDay: string;
  defaultRunMode: string;
  approvalTimeoutMinutes: string;
  eventWaitSeconds: string;
}

function formFrom(settings: Settings): FormState {
  return {
    orgId: settings.orgId,
    ticketRoot: settings.ticketRoot,
    port: String(settings.port),
    heartbeatSeconds: String(settings.heartbeatSeconds),
    offlineAfterSeconds: String(settings.offlineAfterSeconds),
    leaseMinutes: String(settings.leaseMinutes),
    taskTimeoutMinutes: String(settings.taskTimeoutMinutes),
    maxConcurrentPerExecutor: String(settings.maxConcurrentPerExecutor),
    costCapUsdPerDay: String(settings.costCapUsdPerDay),
    workspaceRoots: settings.workspaceRoots.join("\n"),
    ceoAgentId: settings.ceoAgentId,
    ceoNotifyEnabled: settings.ceoNotifyEnabled,
    ceoNotifyThrottleMinutes: String(settings.ceoNotifyThrottleMinutes),
    ceoActivityWakesPerDay: String(settings.ceoActivityWakesPerDay),
    defaultRunMode: settings.defaultRunMode,
    approvalTimeoutMinutes: String(settings.approvalTimeoutMinutes),
    eventWaitSeconds: String(settings.eventWaitSeconds),
  };
}

export function SettingsView({
  status,
  onRefresh,
  notify,
}: {
  status: StatusBody;
  onRefresh: () => Promise<void>;
  notify: (message: string, tone?: "ok" | "error") => void;
}) {
  useNow(60_000);
  const [kind, setKind] = useState("");
  const [entries, setEntries] = useState<AuditEntry[] | null>(null);
  const [auditError, setAuditError] = useState<string | null>(null);
  const [form, setForm] = useState<FormState>(() => formFrom(status.settings));
  const [saving, setSaving] = useState(false);
  const [confirmStop, setConfirmStop] = useState(false);
  const [restoreText, setRestoreText] = useState("");
  const [confirmRestore, setConfirmRestore] = useState(false);
  const [busyRestore, setBusyRestore] = useState(false);

  useEffect(() => {
    setForm(formFrom(status.settings));
  }, [status.settings]);

  const loadAudit = async (): Promise<void> => {
    setAuditError(null);
    try {
      const query = kind ? `?kind=${encodeURIComponent(kind)}&limit=150` : "?limit=150";
      const body = await apiGet<{ ok: true; entries: AuditEntry[] }>(`/audit${query}`);
      setEntries(body.entries);
    } catch (err) {
      setAuditError(err instanceof Error ? err.message : String(err));
    }
  };

  useEffect(() => {
    void loadAudit();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kind]);

  const dirty = useMemo(() => JSON.stringify(formFrom(status.settings)) !== JSON.stringify(form), [form, status.settings]);

  const save = async (): Promise<void> => {
    setSaving(true);
    try {
      await apiSend(
        "/settings",
        {
          orgId: form.orgId.trim(),
          ticketRoot: form.ticketRoot.trim(),
          port: Number(form.port),
          heartbeatSeconds: Number(form.heartbeatSeconds),
          offlineAfterSeconds: Number(form.offlineAfterSeconds),
          leaseMinutes: Number(form.leaseMinutes),
          taskTimeoutMinutes: Number(form.taskTimeoutMinutes),
          maxConcurrentPerExecutor: Number(form.maxConcurrentPerExecutor),
          costCapUsdPerDay: Number(form.costCapUsdPerDay),
          workspaceRoots: form.workspaceRoots
            .split(/\r?\n/)
            .map((line) => line.trim())
            .filter(Boolean),
          ceoAgentId: form.ceoAgentId.trim(),
          ceoNotifyEnabled: form.ceoNotifyEnabled,
          ceoNotifyThrottleMinutes: Number(form.ceoNotifyThrottleMinutes),
          ceoActivityWakesPerDay: Number(form.ceoActivityWakesPerDay),
          defaultRunMode: form.defaultRunMode,
          approvalTimeoutMinutes: Number(form.approvalTimeoutMinutes),
          eventWaitSeconds: Number(form.eventWaitSeconds),
          actor: "user:console",
        },
        "PATCH",
      );
      await onRefresh();
      notify("设置已保存。");
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), "error");
    } finally {
      setSaving(false);
    }
  };

  const toggleEmergency = async (stop: boolean): Promise<void> => {
    try {
      await apiSend("/emergency", { stop, actor: "user:console" });
      await onRefresh();
      notify(stop ? "已紧急停用外部执行。" : "已恢复外部执行。");
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), "error");
    } finally {
      setConfirmStop(false);
    }
  };

  const restore = async (): Promise<void> => {
    setBusyRestore(true);
    try {
      const parsed: unknown = JSON.parse(restoreText);
      const record = typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>) : {};
      const doc = record.doc ?? parsed;
      await apiSend("/restore", { doc, actor: "user:console" });
      await onRefresh();
      setRestoreText("");
      setConfirmRestore(false);
      notify("已从备份恢复。");
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), "error");
    } finally {
      setBusyRestore(false);
    }
  };

  const togglePublic = async (way: (typeof PUBLIC_WAYS)[number], on: boolean): Promise<void> => {
    try {
      await apiSend("/settings", { [way.key]: on, actor: "user:console" }, "PATCH");
      await onRefresh();
      notify(`${way.name}${on ? "已打开" : "已关闭"}，最多 15 秒后生效。`);
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), "error");
    }
  };

  const update = <K extends keyof FormState>(key: K, value: FormState[K]): void => {
    setForm((current) => ({ ...current, [key]: value }));
  };

  return (
    <div className="agw-view">
      <header className="agw-view-head">
        <div>
          <h1 className="agw-view-title">审计与设置</h1>
          <p className="agw-view-sub">所有调用、权限变更与任务生命周期都可追溯；成本与心跳在这里设上限。</p>
        </div>
        {status.settings.emergencyStop ? (
          <Badge tone="danger" variant="solid">
            外部执行已停用
          </Badge>
        ) : (
          <Badge tone="neutral" variant="outline">
            外部执行正常
          </Badge>
        )}
      </header>

      <div className="agw-grid agw-grid-side">
        <div className="agw-stack">
          <Panel title="公网入口" description="由公司服务连接和重连，服务停止时一起断开。开关最多 15 秒后生效。">
            {PUBLIC_WAYS.map((way) => {
              const tunnel = status.tunnels.find((t) => t.id === way.id), on = status.settings[way.key];
              const [label, tone] = TUNNEL_STATES[tunnel?.state ?? "off"];
              return (
                <label className="agw-switch-row" key={way.id}>
                  <Switch checked={on} onChange={(checked: boolean) => void togglePublic(way, checked)} />
                  <span>
                    {way.name} <Badge tone={tone}>{label}</Badge>
                    <span className="agw-hint">{way.hint}</span>
                    {tunnel && <span className="agw-hint">网址：<a href={tunnel.address} target="_blank" rel="noreferrer">{tunnel.address}</a></span>}
                    {tunnel?.note && <span className="agw-hint">{tunnel.note}</span>}
                  </span>
                </label>
              );
            })}
          </Panel>

        <Panel
          title="审计记录"
          description="身份、执行器、任务、设置与 CEO 唤醒都在这里。"
          action={
            <div className="agw-inline-actions agw-nowrap">
              <Select
                aria-label="筛选类型"
                size="sm"
                value={kind}
                onChange={(event) => setKind(event.target.value)}
              >
                <option value="">全部类型</option>
                {Object.entries(AUDIT_KINDS).map(([key, label]) => (
                  <option key={key} value={key}>
                    {label}
                  </option>
                ))}
              </Select>
              <Button size="xs" variant="ghost" type="button" onClick={() => void loadAudit()}>
                刷新
              </Button>
            </div>
          }
        >
          {auditError && <Failure message={auditError} onRetry={() => void loadAudit()} />}
          {!auditError && entries === null && <p className="agw-muted">加载中…</p>}
          {!auditError && entries !== null && entries.length === 0 && (
            <Empty title="还没有审计记录" description="外部调用、权限变更与验收动作都会记录。" />
          )}
          {!auditError && entries !== null && entries.length > 0 && (
            <div className="agw-table-wrap agw-table-scroll">
              <table className="agw-table agw-table-dense">
                <thead>
                  <tr>
                    <th scope="col">时间</th>
                    <th scope="col">类型</th>
                    <th scope="col">动作</th>
                    <th scope="col">对象</th>
                    <th scope="col">说明</th>
                  </tr>
                </thead>
                <tbody>
                  {entries.map((entry, index) => (
                    <tr key={`${entry.at}-${index}`}>
                      <td className="agw-subtle agw-nowrap">{clockOf(entry.at)}</td>
                      <td className="agw-nowrap">{AUDIT_KINDS[entry.kind] ?? entry.kind}</td>
                      <td className="agw-mono">{entry.action}</td>
                      <td className="agw-mono agw-subtle">{entry.target || entry.actor}</td>
                      <td className="agw-audit-detail">{entry.detail}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Panel>
        </div>

        <div className="agw-stack">
          <Panel
            title="执行参数"
            description="改端口会让监听重启；其余参数下一次请求生效。"
            action={
              <Button variant="primary" size="sm" type="button" loading={saving} disabled={!dirty} onClick={() => void save()}>
                保存
              </Button>
            }
          >
            <div className="agw-form">
              <div className="agw-form-row">
                <Field label="组织 ID">
                  <Input value={form.orgId} onChange={(event) => update("orgId", event.target.value)} />
                </Field>
                <Field label="监听端口" hint="只监听 127.0.0.1。">
                  <Input
                    type="number"
                    min={1024}
                    max={65535}
                    value={form.port}
                    onChange={(event) => update("port", event.target.value)}
                  />
                </Field>
              </div>
              <Field
                label="工单根目录"
                hint={`留空则自动推导（当前：${status.orgDir ?? "未找到"}）。`}
              >
                <Input
                  value={form.ticketRoot}
                  onChange={(event) => update("ticketRoot", event.target.value)}
                  placeholder="例如：C:\…\projects\default_project\organizations\co_ai_opc"
                />
              </Field>
              <div className="agw-form-row">
                <Field label="心跳周期（秒）">
                  <Input
                    type="number"
                    min={15}
                    value={form.heartbeatSeconds}
                    onChange={(event) => update("heartbeatSeconds", event.target.value)}
                  />
                </Field>
                <Field label="离线判定（秒）">
                  <Input
                    type="number"
                    min={30}
                    value={form.offlineAfterSeconds}
                    onChange={(event) => update("offlineAfterSeconds", event.target.value)}
                  />
                </Field>
              </div>
              <div className="agw-form-row">
                <Field label="租约（分钟）">
                  <Input
                    type="number"
                    min={1}
                    value={form.leaseMinutes}
                    onChange={(event) => update("leaseMinutes", event.target.value)}
                  />
                </Field>
                <Field label="任务超时（分钟）">
                  <Input
                    type="number"
                    min={5}
                    value={form.taskTimeoutMinutes}
                    onChange={(event) => update("taskTimeoutMinutes", event.target.value)}
                  />
                </Field>
              </div>
              <div className="agw-form-row">
                <Field label="并发上限">
                  <Input
                    type="number"
                    min={1}
                    max={20}
                    value={form.maxConcurrentPerExecutor}
                    onChange={(event) => update("maxConcurrentPerExecutor", event.target.value)}
                  />
                </Field>
                <Field label="每日成本上限（美元）" hint="0 = 不限制；只统计执行器上报的用量。">
                  <Input
                    type="number"
                    min={0}
                    step={0.5}
                    value={form.costCapUsdPerDay}
                    onChange={(event) => update("costCapUsdPerDay", event.target.value)}
                  />
                </Field>
              </div>
              <div className="agw-form-row">
                <Field
                  label="新执行器默认启动模式"
                  hint={RUN_MODE_HINTS[form.defaultRunMode] ?? "新建执行器时预选；每个执行器可单独改。"}
                >
                  <Select
                    value={form.defaultRunMode}
                    onChange={(event) => update("defaultRunMode", event.target.value)}
                  >
                    {MODE_OPTIONS.map((option) => (
                      <option key={option} value={option}>
                        {RUN_MODE_LABELS[option] ?? option}
                      </option>
                    ))}
                  </Select>
                </Field>
                <Field label="审批等待上限（分钟）" hint="执行器等待人工批准的最长时间；等待期间不占租约、不跑任务超时。">
                  <Input
                    type="number"
                    min={5}
                    max={10080}
                    value={form.approvalTimeoutMinutes}
                    onChange={(event) => update("approvalTimeoutMinutes", event.target.value)}
                  />
                </Field>
              </div>
              <Field label="事件长轮询（秒）" hint="执行器 GET /v1/events 单次最长等待；0 表示有事件才返回，无事件立即返回。">
                <Input
                  type="number"
                  min={0}
                  max={55}
                  value={form.eventWaitSeconds}
                  onChange={(event) => update("eventWaitSeconds", event.target.value)}
                />
              </Field>
              <Field label="授权根目录" hint="每行一个；执行器的授权目录必须落在这里面。">
                <Textarea
                  rows={3}
                  value={form.workspaceRoots}
                  onChange={(event) => update("workspaceRoots", event.target.value)}
                />
              </Field>
              <div className="agw-form-row">
                <Field label="CEO Agent ID">
                  <Input value={form.ceoAgentId} onChange={(event) => update("ceoAgentId", event.target.value)} />
                </Field>
                <Field label="唤醒节流（分钟）">
                  <Input
                    type="number"
                    min={1}
                    value={form.ceoNotifyThrottleMinutes}
                    onChange={(event) => update("ceoNotifyThrottleMinutes", event.target.value)}
                  />
                </Field>
                <Field label="运行动态每日唤醒上限（次）">
                  <Input
                    type="number"
                    min={0}
                    max={48}
                    value={form.ceoActivityWakesPerDay}
                    onChange={(event) => update("ceoActivityWakesPerDay", event.target.value)}
                  />
                </Field>
              </div>
              <label className="agw-switch-row">
                <Switch
                  checked={form.ceoNotifyEnabled}
                  onChange={(checked: boolean) => update("ceoNotifyEnabled", checked)}
                />
                <span>
                  成果提交后唤醒 CEO 验收
                  <span className="agw-hint">默认关闭，避免不必要的 Token 消耗；同一成果只唤醒一次。</span>
                </span>
              </label>
            </div>
          </Panel>

          <Panel
            title="紧急停用"
            description="立刻停止外部执行：所有执行器请求返回 503，任务与记录都保留。"
            className="agw-panel-danger"
          >
            <div className="agw-inline-actions">
              {status.settings.emergencyStop ? (
                <Button variant="primary" type="button" size="sm" onClick={() => void toggleEmergency(false)}>
                  恢复外部执行
                </Button>
              ) : (
                <Button type="button" size="sm" variant="danger" onClick={() => setConfirmStop(true)}>
                  紧急停用外部执行
                </Button>
              )}
              <span className="agw-muted">停用不影响原生组织与工单，只停外部拉取。</span>
            </div>
          </Panel>

          <Panel title="维护" description="备份含令牌哈希与运行记录，请当敏感文件保管。">
            <dl className="agw-kv">
              <div className="agw-kv-row">
                <dt>版本</dt>
                <dd>
                  {status.app.name} {status.app.version} · 协议 v{status.app.protocol}
                </dd>
              </div>
              <div className="agw-kv-row">
                <dt>数据目录</dt>
                <dd className="agw-mono agw-wrap">{status.dataDir}</dd>
              </div>
              <div className="agw-kv-row">
                <dt>组织目录</dt>
                <dd className="agw-mono agw-wrap">{status.orgDir ?? "未找到"}</dd>
              </div>
            </dl>
            <div className="agw-inline-actions">
              <a className="agw-link-button" href="../api/backup" download="agent-gateway-backup.json">
                下载备份
              </a>
              <span className="agw-muted">回滚代码请用工作台的「历史 → 恢复」。</span>
            </div>
            <details className="agw-details">
              <summary>从备份恢复</summary>
              <p className="agw-hint">粘贴备份 JSON（或其中的 doc 对象）。恢复会整体替换执行器、任务与设置。</p>
              <Textarea
                rows={4}
                value={restoreText}
                onChange={(event) => setRestoreText(event.target.value)}
                placeholder='{"doc":{…}}'
              />
              <div className="agw-inline-actions">
                <Button
                  size="sm"
                  variant="secondary"
                  type="button"
                  disabled={restoreText.trim().length === 0}
                  onClick={() => setConfirmRestore(true)}
                >
                  恢复
                </Button>
              </div>
            </details>
          </Panel>
        </div>
      </div>

      <Confirm
        open={confirmStop}
        title="紧急停用外部执行？"
        description="所有外部执行器会立刻收到 503，正在执行的任务保留记录但无法上报。恢复后才能继续领取。"
        confirmLabel="立即停用"
        confirmVariant="danger"
        onConfirm={() => void toggleEmergency(true)}
        onClose={() => setConfirmStop(false)}
      />
      <Confirm
        open={confirmRestore}
        title="用备份覆盖当前数据？"
        description="当前的执行器、任务与设置会被替换，当前记录不会保留。"
        confirmLabel="恢复"
        confirmVariant="danger"
        busy={busyRestore}
        onConfirm={() => void restore()}
        onClose={() => setConfirmRestore(false)}
      />
    </div>
  );
}
