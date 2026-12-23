/**
 * WorkBuddy 的四个页面：模型目录、账号池、每日签到、连接与限制。
 *
 * 页面不编造数据：目录没刷新过、本机 WorkBuddy 还没登录、上游没给倍率时都显示空状态或「—」。
 */
import { useEffect, useRef, useState } from "react";
import type { ChangeEvent, FormEvent } from "react";
import type { AccountInput, SettingsInput } from "./api.js";
import { Badge, EmptyState, Icon, LogList, SyncNotice, fmtTime } from "./components.js";
import type { LogRow, Tone } from "./components.js";
import type { SyncState } from "./project-models.js";
import { EDITION_LABEL, EDITIONS } from "./types.js";
import type { AccountStatus, AccountView, CapabilityView, Edition, LogView, ModelView, Snapshot, SwitchView } from "./types.js";

/* ------------------------------------------------------------------ helpers */

function fmtMultiplier(value: number | null): string {
  if (value === null) return "—";
  const text = Number.isInteger(value) ? String(value) : String(Number(value.toFixed(2)));
  return `×${text}`;
}

function fmtReward(value: number | null): string {
  if (value === null) return "—";
  return String(value);
}

function statusMeta(status: AccountStatus): { label: string; tone: Tone } {
  switch (status) {
    case "active":
      return { label: "当前", tone: "ok" };
    case "idle":
      return { label: "可用", tone: "muted" };
    case "cooldown":
      return { label: "冷却中", tone: "warn" };
    case "needs_login":
      return { label: "需重新登录", tone: "danger" };
    case "disabled":
      return { label: "已停用", tone: "muted" };
    default:
      return { label: status, tone: "muted" };
  }
}

const LEVEL_TAG: Record<LogView["level"], string> = { success: "成功", error: "失败", warn: "注意", info: "记录" };

function logRows(logs: LogView[]): LogRow[] {
  return logs.map((log) => ({ id: log.id, at: log.at, level: log.level, tag: LEVEL_TAG[log.level], text: log.message, owner: log.accountLabel }));
}

/* ------------------------------------------------------------------ small components */

export function CreditCapsule({ model, compact = false }: { model: ModelView | null; compact?: boolean }) {
  return (
    <span
      className={`wb-capsule${compact ? " wb-capsule-compact" : ""}`}
      aria-label={model ? `只读积分胶囊：${model.name} 积分倍率 ${fmtMultiplier(model.creditMultiplier)}` : "只读积分胶囊：尚无模型读数"}
    >
      <span className="wb-capsule-lock" aria-hidden="true">
        <Icon name="lock" size={11} />
      </span>
      <span className="wb-capsule-kicker">只读</span>
      <span className="wb-capsule-value">
        {model ? `${model.name} · ${fmtMultiplier(model.creditMultiplier)}` : "积分 —"}
      </span>
    </span>
  );
}

function Toggle({ on, label, onChange, disabled = false }: { on: boolean; label: string; onChange: () => void; disabled?: boolean }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      className="wb-switch"
      data-on={on ? "true" : "false"}
      disabled={disabled}
      onClick={onChange}
    >
      <span className="wb-switch-knob" aria-hidden="true" />
    </button>
  );
}

/* ------------------------------------------------------------------ models view */

interface ModelsViewProps {
  snapshot: Snapshot;
  edition: Edition;
  busy: string | null;
  selectedKey: string | null;
  syncState: SyncState;
  onSelect: (key: string) => void;
  onRefresh: () => void;
  onSyncModels: () => void;
  onToggleImage: (model: ModelView, enabled: boolean) => void;
  onGoAccounts: () => void;
}

export function ModelsView({ snapshot, edition, busy, selectedKey, syncState, onSelect, onRefresh, onSyncModels, onToggleImage, onGoAccounts }: ModelsViewProps) {
  const models = snapshot.models.filter((model) => model.edition === edition);
  const catalog = snapshot.catalog[edition];
  const endpoint = snapshot.settings.endpoints[edition].catalogUrl;
  const usingCustom = endpoint.length > 0;
  const hasAccount = snapshot.accounts.some((account) => account.edition === edition && account.hasToken);
  const selected = models.find((model) => model.key === selectedKey) ?? models[0] ?? null;
  const refreshing = busy === "refresh";
  const syncing = syncState.state === "syncing";

  return (
    <section className="wb-page" aria-label="模型目录">
      <div className="wb-page-head">
        <div>
          <h1 className="wb-page-title">模型目录</h1>
          <p className="wb-page-sub">
            每次刷新按{usingCustom ? "你填写的自定义目录地址" : "内置 WorkBuddy 官方目录接口"}读取 {EDITION_LABEL[edition]} 的模型与积分倍率，并保留最近一次成功读数。
          </p>
        </div>
        <div className="wb-page-actions">
          <button
            type="button"
            className="wb-btn wb-btn-primary"
            onClick={onRefresh}
            disabled={busy !== null}
            title={usingCustom ? "按自定义目录地址刷新当前版本" : "按 WorkBuddy 官方目录接口刷新当前版本"}
          >
            <Icon name="refresh" size={14} />
            {refreshing ? "读取中…" : "刷新目录"}
          </button>
          <button
            type="button"
            className="wb-btn wb-btn-ghost"
            onClick={onSyncModels}
            disabled={syncing || snapshot.models.length === 0}
            title="把这份目录写进 Project 模型库的 workbuddy 分组；之后在智能体对话的模型选择器里就能选到"
          >
            <Icon name="sync" size={14} />
            {syncing ? "同步中…" : "同步到模型库"}
          </button>
        </div>
      </div>

      <SyncNotice sync={syncState} />

      {!hasAccount ? (
        <div className="wb-callout" data-tone="warn" role="status">
          <span className="wb-callout-icon" aria-hidden="true">
            <Icon name="alert" size={16} />
          </span>
          <div className="wb-callout-body">
            <div className="wb-callout-title">还没有 {EDITION_LABEL[edition]} 的可用账号</div>
            <div className="wb-callout-text">
              服务端会自动读取本机 WorkBuddy 的登录态并导入账号。如果本机 WorkBuddy 还没有登录{EDITION_LABEL[edition]}，请先在 WorkBuddy 客户端登录，再到「账号池」点「重新扫描本机登录」。
            </div>
          </div>
          <button type="button" className="wb-btn wb-btn-ghost" onClick={onGoAccounts}>
            去账号池
          </button>
        </div>
      ) : null}

      {catalog.state === "failed" ? (
        <div className="wb-callout" data-tone="danger" role="status">
          <span className="wb-callout-icon" aria-hidden="true">
            <Icon name="alert" size={16} />
          </span>
          <div className="wb-callout-body">
            <div className="wb-callout-title">最近一次刷新失败（{fmtTime(catalog.lastFetchedAt)}）</div>
            <div className="wb-callout-text">
              {catalog.lastError ?? "上游没有返回可用目录。"}
              {models.length > 0 ? " 下面仍显示上一次成功读取的目录。" : " 还没有成功读取过目录。"}
            </div>
          </div>
        </div>
      ) : null}

      <div className="wb-meta-row">
        <span className="wb-chip">
          上次成功：{fmtTime(models[0]?.updatedAt ?? null)}
          {models[0]?.accountLabel ? ` · ${models[0].accountLabel}` : ""}
        </span>
        <span className="wb-chip">{models.length} 个模型</span>
        <span className="wb-chip">已读取倍率 {models.filter((model) => model.creditMultiplier !== null).length}</span>
        <span className="wb-chip">
          {snapshot.chatProxy.running && snapshot.chatProxy.baseUrl ? `本机转发 ${snapshot.chatProxy.baseUrl}` : "本机转发未运行"}
        </span>
      </div>

      {models.length === 0 ? (
        <EmptyState icon="models" title={hasAccount ? "还没有模型读数" : "还没有可用账号"}>
          {hasAccount
            ? `点击「刷新目录」后，服务端会向${usingCustom ? "你填写的自定义地址" : "WorkBuddy 官方目录接口"}读取模型列表；响应里没有模型条目时会如实报告结构无法识别。`
            : "本机 WorkBuddy 登录后会自动导入账号，之后就能刷新真实模型与积分倍率。"}
        </EmptyState>
      ) : (
        <div className="wb-card-grid">
          {models.map((model) => {
            const isSelected = selected?.key === model.key;
            return (
              <div key={model.key} className="wb-model-card" data-selected={isSelected ? "true" : "false"}>
                <div className="wb-model-head">
                  <button
                    type="button"
                    className="wb-model-pick"
                    aria-pressed={isSelected}
                    aria-label={`选择模型 ${model.name} 作为输入框预览`}
                    onClick={() => onSelect(model.key)}
                  >
                    <span className="wb-model-name">{model.name}</span>
                    <span className="wb-mono wb-model-id">{model.id}</span>
                  </button>
                  <CreditCapsule model={model} compact />
                </div>
                <div className="wb-model-tags">
                  <span className="wb-chip">
                    <Icon name="image" size={12} />
                    {model.imageSupported === false ? "上游：不支持图片" : model.imageSupported === true ? "上游：支持图片" : "上游：未声明图片"}
                  </span>
                  <span className="wb-chip">来自 {model.accountLabel ?? "—"}</span>
                </div>
                <div className="wb-toggle-row">
                  <span className="wb-toggle-copy">
                    <span className="wb-toggle-title">图片输入</span>
                    <span className="wb-toggle-hint" data-on={model.imageEnabled ? "true" : "false"}>
                      {model.imageEnabled ? "已开启" : "已关闭"}
                      {model.imageOverride !== null ? " · 本地覆盖" : ""}
                    </span>
                  </span>
                  <Toggle on={model.imageEnabled} label={`切换 ${model.name} 图片输入`} onChange={() => onToggleImage(model, !model.imageEnabled)} />
                </div>
              </div>
            );
          })}
        </div>
      )}

      <div className="wb-preview-card">
        <div className="wb-preview-head">
          <div>
            <div className="wb-preview-title">输入框只读胶囊预览</div>
            <div className="wb-preview-sub">只展示本工作台里的只读读数；胶囊本身不会改变聊天输入框。</div>
          </div>
          <span className="wb-chip">
            <Icon name="lock" size={12} />
            只读
          </span>
        </div>
        <div className="wb-composer" role="img" aria-label="输入框只读积分胶囊预览">
          <span className="wb-composer-model">{selected ? selected.name : "未选择模型"}</span>
          <span className="wb-composer-placeholder">输入消息…</span>
          <CreditCapsule model={selected} compact />
          <span className="wb-composer-send" aria-hidden="true">
            <Icon name="arrow" size={13} />
          </span>
        </div>
      </div>
    </section>
  );
}

/* ------------------------------------------------------------------ accounts view */

interface AccountsViewProps {
  snapshot: Snapshot;
  edition: Edition;
  busy: string | null;
  onSave: (input: AccountInput, editing: boolean) => Promise<boolean>;
  onToggle: (account: AccountView, enabled: boolean) => void;
  onActivate: (account: AccountView) => void;
  onRemove: (account: AccountView) => void;
  onScanLocal: () => void;
}

function AccountRow({
  account,
  busy,
  onEdit,
  onToggle,
  onActivate,
  onRemove,
}: {
  account: AccountView;
  busy: string | null;
  onEdit: (account: AccountView) => void;
  onToggle: (account: AccountView, enabled: boolean) => void;
  onActivate: (account: AccountView) => void;
  onRemove: (account: AccountView) => void;
}) {
  const meta = statusMeta(account.status);
  const working = busy !== null;
  const canActivate = account.enabled && account.status !== "active" && account.status !== "needs_login" && account.status !== "cooldown";
  return (
    <li className="wb-account-row" data-active={account.status === "active" ? "true" : "false"}>
      <div className="wb-account-main">
        <div className="wb-account-title-line">
          <span className="wb-account-name">{account.label}</span>
          <Badge tone={meta.tone}>{meta.label}</Badge>
          <span className="wb-chip">优先级 {account.priority}</span>
          <span className="wb-chip">{account.source === "local" ? "本机登录自动导入" : "手动添加"}</span>
          <span className="wb-chip">{account.hasToken ? "已存令牌" : "无令牌"}</span>
        </div>
        <div className="wb-account-meta">
          <span>
            {EDITION_LABEL[account.edition]} · 今日签到{" "}
            {account.checkIn.todayState === "ok" ? "已签到" : account.checkIn.todayState === "failed" ? "失败" : "未签到"}
          </span>
          {account.source === "local" ? (
            <span>
              本机账号：{account.nickname ?? account.uid ?? "—"}
              {account.uin ? ` · uin ${account.uin}` : ""}
              {account.domain ? ` · ${account.domain}` : ""}
            </span>
          ) : null}
          {account.tokenExpiresAt ? <span>令牌到期：{fmtTime(account.tokenExpiresAt)}</span> : null}
          {account.lastError ? <span className="wb-account-error">最近错误：{account.lastError}</span> : null}
          {account.status === "cooldown" && account.cooldownUntil ? (
            <span>冷却到 {fmtTime(account.cooldownUntil)}</span>
          ) : null}
        </div>
      </div>
      <div className="wb-account-actions">
        <button type="button" className="wb-btn wb-btn-ghost wb-btn-small" disabled={working || !canActivate} onClick={() => onActivate(account)}>
          设为当前
        </button>
        <button type="button" className="wb-btn wb-btn-ghost wb-btn-small" disabled={working} onClick={() => onEdit(account)}>
          <Icon name="edit" size={12} />
          编辑
        </button>
        <button
          type="button"
          className="wb-btn wb-btn-ghost wb-btn-small"
          disabled={working}
          onClick={() => onToggle(account, !account.enabled)}
        >
          {account.enabled ? "停用" : "启用"}
        </button>
        <button type="button" className="wb-btn wb-btn-ghost wb-btn-small wb-btn-danger" disabled={working} onClick={() => onRemove(account)}>
          <Icon name="trash" size={12} />
          移除
        </button>
      </div>
    </li>
  );
}

export function AccountsView({ snapshot, edition, busy, onSave, onToggle, onActivate, onRemove, onScanLocal }: AccountsViewProps) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [label, setLabel] = useState("");
  const [formEdition, setFormEdition] = useState<Edition>(edition);
  const [priority, setPriority] = useState("10");
  const [token, setToken] = useState("");
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const formRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!editingId) setFormEdition(edition);
  }, [edition, editingId]);

  const startEdit = (account: AccountView) => {
    setEditingId(account.id);
    setLabel(account.label);
    setFormEdition(account.edition);
    setPriority(String(account.priority));
    setToken("");
    setFormError(null);
    // 窄屏上表单在列表下面，点了编辑要让人看得见。
    formRef.current?.scrollIntoView({ block: "nearest" });
  };

  const resetForm = () => {
    setEditingId(null);
    setLabel("");
    setFormEdition(edition);
    setPriority("10");
    setToken("");
    setFormError(null);
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!label.trim()) {
      setFormError("账号标签不能为空。");
      return;
    }
    const priorityValue = Number(priority);
    if (!Number.isFinite(priorityValue) || priorityValue < 1 || priorityValue > 99) {
      setFormError("优先级需要是 1 到 99 之间的整数。");
      return;
    }
    setSaving(true);
    setFormError(null);
    try {
      const input: AccountInput = {
        ...(editingId ? { id: editingId } : {}),
        label: label.trim(),
        edition: formEdition,
        priority: Math.trunc(priorityValue),
        ...(token.trim() ? { token: token.trim() } : {}),
      };
      const ok = await onSave(input, editingId !== null);
      if (ok) resetForm();
    } finally {
      setSaving(false);
    }
  };

  const groups = EDITIONS.map((ed) => ({
    edition: ed,
    rows: snapshot.accounts.filter((account) => account.edition === ed),
  }));

  return (
    <section className="wb-page" aria-label="账号池">
      <div className="wb-page-head">
        <div>
          <h1 className="wb-page-title">账号池</h1>
          <p className="wb-page-sub">
            每个版本各自维护一条账号队列。本机 WorkBuddy 的登录账号会自动导入（只读，不改动 WorkBuddy），刷新目录或签到失败时按优先级自动换号；访问令牌只写不读，页面永远不会读回它。
          </p>
        </div>
      </div>

      <div className="wb-callout" data-tone={snapshot.local.errors.length > 0 ? "warn" : "info"} role="status">
        <span className="wb-callout-icon" aria-hidden="true">
          <Icon name="accounts" size={16} />
        </span>
        <div className="wb-callout-body">
          <div className="wb-callout-title">
            本机 WorkBuddy 登录：检测到 {snapshot.local.detected} 个 · 已导入 {snapshot.local.imported} 个
            {snapshot.local.scannedAt ? ` · 最近扫描 ${fmtTime(snapshot.local.scannedAt)}` : ""}
          </div>
          <div className="wb-callout-text">
            自动只读扫描 ~/.workbuddy/auth 与 CodeBuddyExtension/Data/Public/auth 下的 .info 登录文件（Windows 加密字段用本机 WorkBuddy 客户端密钥解密）；不会修改 WorkBuddy 登录态或把令牌返回给页面。
            {snapshot.local.errors.length > 0 ? ` 读取提示：${snapshot.local.errors.join("；")}` : ""}
          </div>
        </div>
        <button
          type="button"
          className="wb-btn wb-btn-ghost wb-btn-small"
          disabled={busy !== null}
          onClick={onScanLocal}
        >
          <Icon name="refresh" size={12} />
          {busy === "scan-local" ? "扫描中…" : "重新扫描本机登录"}
        </button>
      </div>

      <div className="wb-accounts-layout">
        <div className="wb-accounts-main">
          {groups.map((group) => (
            <div key={group.edition} className="wb-group">
              <div className="wb-group-head">
                <h2 className="wb-group-title">{EDITION_LABEL[group.edition]}</h2>
                <span className="wb-inline-owner">
                  当前账号：
                  {(() => {
                    const active = snapshot.accounts.find((account) => account.id === snapshot.activeByEdition[group.edition]);
                    return active ? active.label : "未指定";
                  })()}
                </span>
              </div>
              {group.rows.length === 0 ? (
                <div className="wb-muted-panel">
                  还没有{EDITION_LABEL[group.edition]}账号：如果本机 WorkBuddy 已登录，点上方「重新扫描本机登录」会自动导入，也可以手动添加。
                </div>
              ) : (
                <ul className="wb-account-list">
                  {group.rows.map((account) => (
                    <AccountRow
                      key={account.id}
                      account={account}
                      busy={busy}
                      onEdit={startEdit}
                      onToggle={onToggle}
                      onActivate={onActivate}
                      onRemove={onRemove}
                    />
                  ))}
                </ul>
              )}
            </div>
          ))}

          <div className="wb-group">
            <div className="wb-group-head">
              <h2 className="wb-group-title">自动换号记录</h2>
              <span className="wb-inline-owner">最近 {snapshot.switches.length} 条</span>
            </div>
            {snapshot.switches.length === 0 ? (
              <div className="wb-muted-panel">还没有发生自动换号。发生换号时会在这里写明从哪个账号换到哪个账号以及原因。</div>
            ) : (
              <ul className="wb-switch-list">
                {snapshot.switches.slice(0, 10).map((row: SwitchView) => (
                  <li key={row.id} className="wb-switch-item">
                    <span className="wb-log-time wb-mono">{fmtTime(row.at)}</span>
                    <span className="wb-chip">{EDITION_LABEL[row.edition]}</span>
                    <span className="wb-switch-path">
                      {row.fromLabel ?? "—"} <Icon name="arrow" size={11} /> {row.toLabel ?? "—"}
                    </span>
                    <span className="wb-switch-reason">{row.reason}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="wb-group">
            <div className="wb-group-head">
              <h2 className="wb-group-title">最近操作记录</h2>
              <span className="wb-inline-owner">最新在前</span>
            </div>
            <LogList rows={logRows(snapshot.logs.slice(0, 12))} empty="还没有操作记录。" />
          </div>
        </div>

        <aside ref={formRef} className="wb-form-card" aria-label="添加或编辑账号">
          <div className="wb-form-title">{editingId ? "编辑账号" : "手动添加账号"}</div>
          <div className="wb-form-sub">
            {editingId ? "令牌留空表示保持原有令牌不变。" : "本机已登录的 WorkBuddy 账号会自动导入；这里用于补充手动账号，令牌不会回传到页面。"}
          </div>
          <form className="wb-form" onSubmit={submit}>
            <label className="wb-field">
              <span className="wb-field-label">账号标签</span>
              <input
                className="wb-input"
                value={label}
                maxLength={80}
                onChange={(event: ChangeEvent<HTMLInputElement>) => setLabel(event.target.value)}
                placeholder="例如：国内主号"
              />
            </label>
            <div className="wb-field-row">
              <label className="wb-field">
                <span className="wb-field-label">版本</span>
                <select
                  className="wb-input"
                  value={formEdition}
                  onChange={(event: ChangeEvent<HTMLSelectElement>) => setFormEdition(event.target.value as Edition)}
                >
                  {EDITIONS.map((ed) => (
                    <option key={ed} value={ed}>
                      {EDITION_LABEL[ed]}
                    </option>
                  ))}
                </select>
              </label>
              <label className="wb-field wb-field-narrow">
                <span className="wb-field-label">优先级</span>
                <input
                  className="wb-input"
                  type="number"
                  min={1}
                  max={99}
                  value={priority}
                  onChange={(event: ChangeEvent<HTMLInputElement>) => setPriority(event.target.value)}
                />
              </label>
            </div>
            <label className="wb-field">
              <span className="wb-field-label">访问令牌（可选）</span>
              <input
                className="wb-input"
                type="password"
                value={token}
                maxLength={8192}
                autoComplete="off"
                onChange={(event: ChangeEvent<HTMLInputElement>) => setToken(event.target.value)}
                placeholder={editingId ? "留空保持原令牌；填写则替换" : "只写不读，保存后页面不再显示"}
              />
            </label>
            {formError ? (
              <div className="wb-form-error" role="alert">
                <Icon name="alert" size={13} />
                {formError}
              </div>
            ) : null}
            <div className="wb-form-actions">
              {editingId ? (
                <button type="button" className="wb-btn wb-btn-ghost" onClick={resetForm} disabled={saving}>
                  取消
                </button>
              ) : null}
              <button type="submit" className="wb-btn wb-btn-primary" disabled={saving || busy !== null}>
                <Icon name={editingId ? "check" : "plus"} size={14} />
                {saving ? "保存中…" : editingId ? "保存修改" : "添加账号"}
              </button>
            </div>
          </form>
          <div className="wb-form-note">
            优先级数字越小越先尝试。当前账号失效、冷却或被停用时，服务端会自动选择同版本下一个可用账号。本机 WorkBuddy 切换账号或重新登录后，点上方「重新扫描本机登录」即可同步。
          </div>
        </aside>
      </div>
    </section>
  );
}

/* ------------------------------------------------------------------ check-in view */

interface CheckinViewProps {
  snapshot: Snapshot;
  edition: Edition;
  busy: string | null;
  onCheckinAccount: (account: AccountView) => void;
  onCheckinActive: () => void;
  onGoAccounts: () => void;
}

export function CheckinView({ snapshot, edition, busy, onCheckinAccount, onCheckinActive, onGoAccounts }: CheckinViewProps) {
  const accounts = snapshot.accounts.filter((account) => account.edition === edition);
  const active = accounts.find((account) => account.id === snapshot.activeByEdition[edition]) ?? null;
  const activeDone = active?.checkIn.todayState === "ok";
  const activeBlocked =
    !active ||
    active.status === "disabled" ||
    active.status === "needs_login" ||
    active.status === "cooldown" ||
    busy !== null;
  const logs = snapshot.logs.filter((log) => log.kind === "checkin" || log.kind === "switch").slice(0, 12);

  return (
    <section className="wb-page" aria-label="每日签到">
      <div className="wb-page-head">
        <div>
          <h1 className="wb-page-title">每日签到</h1>
          <p className="wb-page-sub">手动签到，不创建定时任务。每个账号每天成功一次后再次点击会被服务端拦下，不会重复请求上游。</p>
        </div>
      </div>

      <div className="wb-callout" data-tone="info" role="note">
        <span className="wb-callout-icon" aria-hidden="true">
          <Icon name="checkin" size={16} />
        </span>
        <div className="wb-callout-body">
          <div className="wb-callout-title">今天（{snapshot.today}）已签到 {accounts.filter((account) => account.checkIn.todayState === "ok").length} / {accounts.length} 个{EDITION_LABEL[edition]}账号</div>
          <div className="wb-callout-text">
            签到请求会发往内置的 WorkBuddy 官方签到接口（或你在「连接与限制」里填写的自定义地址），只在你点击时发起。当前账号登录失效、被限流或上游出错时，会按优先级自动换到同版本下一个账号（可在「连接与限制」里关闭自动换号）。
          </div>
        </div>
      </div>

      <div className="wb-checkin-hero">
        <div>
          <div className="wb-kicker">当前账号 · {EDITION_LABEL[edition]}</div>
          <div className="wb-checkin-name">{active ? active.label : "还没有可用账号"}</div>
          <div className="wb-checkin-meta">
            {active ? (
              <>
                <Badge tone={statusMeta(active.status).tone}>{statusMeta(active.status).label}</Badge>
                <span className="wb-chip">今日：{activeDone ? "已签到" : active.checkIn.todayState === "failed" ? "上次失败" : "未签到"}</span>
                <span className="wb-chip">上次签到：{fmtTime(active.checkIn.lastAt)}</span>
                {active.checkIn.lastReward !== null ? <span className="wb-chip">奖励：{fmtReward(active.checkIn.lastReward)}</span> : null}
              </>
            ) : (
              <span className="wb-muted-line">
                在本机 WorkBuddy 登录{EDITION_LABEL[edition]}后到账号池点「重新扫描本机登录」，或手动添加并启用一个{EDITION_LABEL[edition]}账号。
              </span>
            )}
          </div>
        </div>
        <button
          type="button"
          className="wb-btn wb-btn-primary wb-btn-large"
          disabled={activeBlocked || activeDone}
          onClick={onCheckinActive}
        >
          <Icon name="checkin" size={16} />
          {busy === `checkin-active:${edition}` ? "签到中…" : activeDone ? "今日已签到" : "为当前账号签到"}
        </button>
      </div>

      <div className="wb-group">
        <div className="wb-group-head">
          <h2 className="wb-group-title">{EDITION_LABEL[edition]}账号签到状态</h2>
          <span className="wb-inline-owner">逐个账号手动签到</span>
        </div>
        {accounts.length === 0 ? (
          <EmptyState icon="accounts" title="还没有账号">
            先在「账号池」点「重新扫描本机登录」导入本机 WorkBuddy 账号，或添加手动账号；签到使用内置的 WorkBuddy 官方签到接口，只在你点击时发起请求。
            <div className="wb-empty-actions">
              <button type="button" className="wb-btn wb-btn-ghost" onClick={onGoAccounts}>
                去账号池
              </button>
            </div>
          </EmptyState>
        ) : (
          <ul className="wb-checkin-list">
            {accounts.map((account) => {
              const meta = statusMeta(account.status);
              const done = account.checkIn.todayState === "ok";
              const blocked =
                account.status === "disabled" ||
                account.status === "needs_login" ||
                account.status === "cooldown" ||
                done ||
                busy !== null;
              return (
                <li key={account.id} className="wb-checkin-row">
                  <div className="wb-checkin-row-main">
                    <div className="wb-account-title-line">
                      <span className="wb-account-name">{account.label}</span>
                      <Badge tone={meta.tone}>{meta.label}</Badge>
                      <Badge tone={done ? "ok" : account.checkIn.todayState === "failed" ? "danger" : "muted"}>
                        {done ? "今日已签到" : account.checkIn.todayState === "failed" ? "今日签到失败" : "今日未签到"}
                      </Badge>
                    </div>
                    <div className="wb-account-meta">
                      <span>上次签到：{fmtTime(account.checkIn.lastAt)}</span>
                      <span>奖励：{fmtReward(account.checkIn.lastReward)}</span>
                      {account.checkIn.lastMessage ? <span>最近结果：{account.checkIn.lastMessage}</span> : null}
                    </div>
                  </div>
                  <button
                    type="button"
                    className="wb-btn wb-btn-ghost wb-btn-small"
                    disabled={blocked}
                    onClick={() => onCheckinAccount(account)}
                  >
                    {busy === `checkin:${account.id}` ? "签到中…" : done ? "已签到" : "签到"}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      <div className="wb-group">
        <div className="wb-group-head">
          <h2 className="wb-group-title">签到与换号记录</h2>
          <span className="wb-inline-owner">最新在前</span>
        </div>
        <LogList rows={logRows(logs)} empty="还没有签到记录。" />
      </div>
    </section>
  );
}

/* ------------------------------------------------------------------ settings view */

interface SettingsViewProps {
  snapshot: Snapshot;
  busy: string | null;
  onSave: (input: SettingsInput) => void;
}

interface SettingsDraft {
  cnCatalog: string;
  cnCheckin: string;
  intlCatalog: string;
  intlCheckin: string;
  timeoutMs: number;
  autoSwitch: boolean;
}

export function SettingsView({ snapshot, busy, onSave }: SettingsViewProps) {
  const [draft, setDraft] = useState<SettingsDraft>(() => ({
    cnCatalog: snapshot.settings.endpoints.cn.catalogUrl,
    cnCheckin: snapshot.settings.endpoints.cn.checkInUrl,
    intlCatalog: snapshot.settings.endpoints.intl.catalogUrl,
    intlCheckin: snapshot.settings.endpoints.intl.checkInUrl,
    timeoutMs: snapshot.settings.timeoutMs,
    autoSwitch: snapshot.settings.autoSwitch,
  }));
  const [formError, setFormError] = useState<string | null>(null);

  useEffect(() => {
    setDraft({
      cnCatalog: snapshot.settings.endpoints.cn.catalogUrl,
      cnCheckin: snapshot.settings.endpoints.cn.checkInUrl,
      intlCatalog: snapshot.settings.endpoints.intl.catalogUrl,
      intlCheckin: snapshot.settings.endpoints.intl.checkInUrl,
      timeoutMs: snapshot.settings.timeoutMs,
      autoSwitch: snapshot.settings.autoSwitch,
    });
  }, [
    snapshot.settings.endpoints.cn.catalogUrl,
    snapshot.settings.endpoints.cn.checkInUrl,
    snapshot.settings.endpoints.intl.catalogUrl,
    snapshot.settings.endpoints.intl.checkInUrl,
    snapshot.settings.timeoutMs,
    snapshot.settings.autoSwitch,
  ]);

  const validateUrl = (value: string, label: string): string | null => {
    const trimmed = value.trim();
    if (!trimmed) return null;
    try {
      const url = new URL(trimmed);
      if (url.protocol !== "http:" && url.protocol !== "https:") return `${label}需要以 http:// 或 https:// 开头。`;
      if (url.username || url.password) return `${label}不能包含用户名或密码；请把令牌填在账号池里。`;
      return null;
    } catch {
      return `${label}不是合法的 URL。`;
    }
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const error =
      validateUrl(draft.cnCatalog, "国内版目录地址") ??
      validateUrl(draft.cnCheckin, "国内版签到地址") ??
      validateUrl(draft.intlCatalog, "国际版目录地址") ??
      validateUrl(draft.intlCheckin, "国际版签到地址");
    if (error) {
      setFormError(error);
      return;
    }
    setFormError(null);
    onSave({
      endpoints: {
        cn: { catalogUrl: draft.cnCatalog.trim(), checkInUrl: draft.cnCheckin.trim() },
        intl: { catalogUrl: draft.intlCatalog.trim(), checkInUrl: draft.intlCheckin.trim() },
      },
      timeoutMs: draft.timeoutMs,
      autoSwitch: draft.autoSwitch,
    });
  };

  const capabilityBadge = (capability: CapabilityView) => {
    if (capability.state === "ready") return <Badge tone="ok">就绪</Badge>;
    if (capability.state === "not_configured") return <Badge tone="warn">未就绪</Badge>;
    return <Badge tone="muted">不适用</Badge>;
  };

  return (
    <section className="wb-page" aria-label="连接与限制">
      <div className="wb-page-head">
        <div>
          <h1 className="wb-page-title">连接与限制</h1>
          <p className="wb-page-sub">
            目录与签到已内置 WorkBuddy 官方接口，默认自动跟随本机 WorkBuddy 登录（区域与域名），无需填写任何地址。只有需要使用自建/代理上游时，才在这里填写自定义地址；留空即恢复自动。
          </p>
        </div>
      </div>

      <form className="wb-settings-form" onSubmit={submit}>
        <div className="wb-settings-grid">
          {(
            [
              { key: "cn", label: "国内版", catalogField: "cnCatalog", checkField: "cnCheckin" },
              { key: "intl", label: "国际版", catalogField: "intlCatalog", checkField: "intlCheckin" },
            ] as const
          ).map((group) => (
            <div key={group.key} className="wb-form-card">
              <div className="wb-form-title">{group.label}自定义上游地址（可留空）</div>
              <div className="wb-form-sub">留空 = 自动使用内置 WorkBuddy 官方接口；填写后该版本改用你指定的地址。</div>
              <label className="wb-field">
                <span className="wb-field-label">自定义目录地址（留空自动）</span>
                <input
                  className="wb-input wb-mono"
                  value={draft[group.catalogField]}
                  onChange={(event: ChangeEvent<HTMLInputElement>) => setDraft({ ...draft, [group.catalogField]: event.target.value })}
                  placeholder="留空自动使用官方接口；或填写自定义 https://…"
                />
              </label>
              <label className="wb-field">
                <span className="wb-field-label">自定义签到地址（留空自动）</span>
                <input
                  className="wb-input wb-mono"
                  value={draft[group.checkField]}
                  onChange={(event: ChangeEvent<HTMLInputElement>) => setDraft({ ...draft, [group.checkField]: event.target.value })}
                  placeholder="留空自动使用官方签到接口；或填写自定义 https://…（POST，仅手动触发）"
                />
              </label>
            </div>
          ))}
        </div>

        <div className="wb-form-card wb-settings-options">
          <div className="wb-form-title">请求选项</div>
          <div className="wb-field-row">
            <label className="wb-field wb-field-narrow">
              <span className="wb-field-label">超时时间</span>
              <select
                className="wb-input"
                value={draft.timeoutMs}
                onChange={(event: ChangeEvent<HTMLSelectElement>) => setDraft({ ...draft, timeoutMs: Number(event.target.value) })}
              >
                {[...new Set([5000, 12000, 20000, 30000, 60000, draft.timeoutMs])]
                  .sort((a, b) => a - b)
                  .map((value) => (
                    <option key={value} value={value}>
                      {value / 1000} 秒
                    </option>
                  ))}
              </select>
            </label>
            <div className="wb-field wb-field-grow">
              <span className="wb-field-label">失败自动换号</span>
              <div className="wb-setting-switch">
                <Toggle on={draft.autoSwitch} label="切换失败自动换号" onChange={() => setDraft({ ...draft, autoSwitch: !draft.autoSwitch })} />
                <span className="wb-setting-switch-text">{draft.autoSwitch ? "已开启：失败时按优先级尝试下一个可用账号" : "已关闭：失败时只记录，不切换账号"}</span>
              </div>
            </div>
          </div>
          {formError ? (
            <div className="wb-form-error" role="alert">
              <Icon name="alert" size={13} />
              {formError}
            </div>
          ) : null}
          <div className="wb-form-actions">
            <button type="submit" className="wb-btn wb-btn-primary" disabled={busy !== null}>
              <Icon name="check" size={14} />
              {busy === "settings" ? "保存中…" : "保存设置"}
            </button>
          </div>
        </div>
      </form>

      <div className="wb-columns">
        <div className="wb-group">
          <div className="wb-group-head">
            <h2 className="wb-group-title">能力状态</h2>
            <span className="wb-inline-owner">来自服务端真实判断</span>
          </div>
          <ul className="wb-capability-list">
            {snapshot.capabilities.map((capability) => (
              <li key={capability.id} className="wb-capability-row">
                <div className="wb-capability-head">
                  <span className="wb-capability-title">{capability.label}</span>
                  {capabilityBadge(capability)}
                </div>
                <div className="wb-capability-detail">{capability.detail}</div>
              </li>
            ))}
          </ul>
        </div>

        <div className="wb-group">
          <div className="wb-group-head">
            <h2 className="wb-group-title">无法照搬的原插件能力</h2>
            <span className="wb-inline-owner">如实说明，不假装支持</span>
          </div>
          <ul className="wb-limit-list">
            {snapshot.limitations.map((item) => (
              <li key={item.id} className="wb-limit-item">
                <div className="wb-limit-title">{item.title}</div>
                <div className="wb-limit-detail">{item.detail}</div>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </section>
  );
}
