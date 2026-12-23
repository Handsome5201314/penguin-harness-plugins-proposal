/** WorkBuddy 这一侧的状态与操作。它自己读、自己报错，不影响 Codex 那一侧。 */
import { useCallback, useEffect, useRef, useState } from "react";
import { hub, syncProjectModels } from "./api.js";
import type { AccountInput, CheckInResult, SettingsInput } from "./api.js";
import { errorMessageOf } from "./http.js";
import { SYNC_IDLE } from "./project-models.js";
import type { SyncState } from "./project-models.js";
import { EDITION_LABEL } from "./types.js";
import type { AccountView, Edition, ModelView, Snapshot } from "./types.js";

export interface HubEngine {
  snapshot: Snapshot | null;
  /** 最近一次读取或操作失败的原因。 */
  failure: string | null;
  loading: boolean;
  busy: string | null;
  sync: SyncState;
  /** 只重读状态（服务端会顺带扫描本机登录）。 */
  reload: () => void;
  refreshCatalog: (edition: Edition) => void;
  syncModels: () => void;
  toggleImage: (model: ModelView, enabled: boolean) => void;
  saveAccount: (input: AccountInput, editing: boolean) => Promise<boolean>;
  toggleAccount: (account: AccountView, enabled: boolean) => void;
  activateAccount: (account: AccountView) => void;
  removeAccount: (account: AccountView) => void;
  scanLocal: () => void;
  checkinAccount: (account: AccountView) => void;
  checkinActive: (edition: Edition) => void;
  saveSettings: (input: SettingsInput) => void;
}

function signatureOf(snap: Snapshot): string {
  return `${snap.chatProxy.baseUrl}|${snap.models.map((m) => `${m.edition}:${m.id}:${m.name}:${m.imageEnabled ? "1" : "0"}`).join(",")}`;
}

function describeCheckin(result: CheckInResult): string {
  if (result.already) return `「${result.accountLabel}」今天已经签到过了`;
  const reward = result.reward !== null && result.reward !== undefined ? `，奖励 ${result.reward}` : "";
  return `「${result.accountLabel}」签到完成${reward}${result.switched ? "（已自动换号）" : ""}`;
}

export function useHub(notify: (message: string) => void): HubEngine {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [sync, setSync] = useState<SyncState>(SYNC_IDLE);
  /** 最近一次排上队的目录内容；同样的内容不重复自动同步。 */
  const lastSigRef = useRef<string | null>(null);

  const runSync = useCallback(
    async (snap: Snapshot, manual: boolean): Promise<void> => {
      const blocked =
        !snap.chatProxy.running || !snap.chatProxy.baseUrl
          ? "WorkBuddy 的本机转发没有运行，暂时不能同步模型库；请重启公司服务后再试。"
          : snap.models.length === 0
            ? "模型目录为空，请先刷新目录再同步到模型库。"
            : null;
      if (blocked) {
        if (manual) {
          setSync({ state: "error", message: blocked, count: 0 });
          notify(blocked);
        }
        return;
      }
      const sig = signatureOf(snap);
      if (!manual && lastSigRef.current === sig) return;
      lastSigRef.current = sig;
      setSync({ state: "syncing", message: "正在把 WorkBuddy 模型同步到 Project 模型库…", count: snap.models.length });
      try {
        const result = await syncProjectModels(snap);
        const message = `已把 ${result.workbuddyModels} 个 WorkBuddy 模型同步到 Project 模型库（workbuddy 分组）${result.changedModels || result.changedProvider ? "" : "，无需改动"}`;
        setSync({ state: "done", message, count: result.workbuddyModels });
        if (manual) notify(message);
      } catch (error) {
        if (lastSigRef.current === sig) lastSigRef.current = null;
        const message = errorMessageOf(error);
        setSync({ state: "error", message, count: 0 });
        if (manual) notify(`同步模型库失败：${message}`);
      }
    },
    [notify],
  );

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const body = await hub.snapshot();
      setSnapshot(body.snapshot);
      setFailure(null);
      void runSync(body.snapshot, false);
    } catch (error) {
      setFailure(errorMessageOf(error));
    } finally {
      setLoading(false);
    }
  }, [runSync]);

  useEffect(() => {
    void load();
  }, [load]);

  const runAction = useCallback(
    async <T extends { snapshot: Snapshot }>(
      key: string,
      action: () => Promise<T>,
      describe: (result: T) => string,
      after?: (result: T) => void,
    ): Promise<boolean> => {
      setBusy(key);
      setFailure(null);
      try {
        const result = await action();
        setSnapshot(result.snapshot);
        notify(describe(result));
        after?.(result);
        return true;
      } catch (error) {
        setFailure(errorMessageOf(error));
        // 只更新画面，不清掉刚才的失败原因。
        await hub.snapshot().then((body) => setSnapshot(body.snapshot), () => undefined);
        return false;
      } finally {
        setBusy(null);
      }
    },
    [notify],
  );

  /** 目录变了就顺带同步模型库；不等它完成，免得另一侧排队时这里的按钮也跟着卡住。 */
  const syncAfter = useCallback((result: { snapshot: Snapshot }) => void runSync(result.snapshot, false), [runSync]);

  const refreshCatalog = useCallback(
    (edition: Edition) => {
      void runAction(
        "refresh",
        () => hub.refresh(edition),
        ({ refreshed }) =>
          `已读取 ${refreshed.count} 个${EDITION_LABEL[edition]}模型${refreshed.switched ? `（已自动换号到「${refreshed.accountLabel ?? "—"}」）` : ""}`,
        syncAfter,
      );
    },
    [runAction, syncAfter],
  );

  const syncModels = useCallback(() => {
    if (snapshot) void runSync(snapshot, true);
  }, [runSync, snapshot]);

  const toggleImage = useCallback(
    (model: ModelView, enabled: boolean) => {
      void runAction(
        `image:${model.key}`,
        () => hub.toggleImage({ edition: model.edition, modelId: model.id, enabled }),
        () => `「${model.name}」图片输入已${enabled ? "开启" : "关闭"}`,
        syncAfter,
      );
    },
    [runAction, syncAfter],
  );

  const saveAccount = useCallback(
    async (input: AccountInput, editing: boolean): Promise<boolean> =>
      await runAction("account", () => hub.saveAccount(input), () => (editing ? `已更新账号「${input.label}」` : `已添加账号「${input.label}」`)),
    [runAction],
  );

  const toggleAccount = useCallback(
    (account: AccountView, enabled: boolean) => {
      void runAction("account", () => hub.toggleAccount(account.id, enabled), () => `已${enabled ? "启用" : "停用"}账号「${account.label}」`);
    },
    [runAction],
  );

  const activateAccount = useCallback(
    (account: AccountView) => {
      void runAction("account", () => hub.activateAccount(account.id), () => `已把「${account.label}」设为${EDITION_LABEL[account.edition]}当前账号`);
    },
    [runAction],
  );

  const removeAccount = useCallback(
    (account: AccountView) => {
      const detail =
        account.source === "local"
          ? "它来自本机 WorkBuddy 登录，移除后自动扫描不会再导入（可用「重新扫描本机登录」恢复）。"
          : "该账号的令牌与签到记录会一并删除。";
      if (!window.confirm(`移除账号「${account.label}」？${detail}`)) return;
      void runAction("account", () => hub.deleteAccount(account.id), () => `已移除账号「${account.label}」`);
    },
    [runAction],
  );

  const scanLocal = useCallback(() => {
    void runAction("scan-local", () => hub.scanLocal(true), ({ scan }) => {
      const base = `已扫描本机 WorkBuddy 登录：发现 ${scan.detected} 个，导入 ${scan.added} 个，更新 ${scan.updated} 个`;
      return scan.errors.length > 0 ? `${base}；${scan.errors.length} 个文件读取失败` : base;
    });
  }, [runAction]);

  const checkinAccount = useCallback(
    (account: AccountView) => {
      void runAction(`checkin:${account.id}`, () => hub.checkin({ accountId: account.id }), describeCheckin);
    },
    [runAction],
  );

  const checkinActive = useCallback(
    (edition: Edition) => {
      void runAction(`checkin-active:${edition}`, () => hub.checkin({ edition, autoSwitch: true }), describeCheckin);
    },
    [runAction],
  );

  const saveSettings = useCallback(
    (input: SettingsInput) => {
      void runAction("settings", () => hub.saveSettings(input), () => "设置已保存");
    },
    [runAction],
  );

  const reload = useCallback(() => {
    void load();
  }, [load]);

  return {
    snapshot,
    failure,
    loading,
    busy,
    sync,
    reload,
    refreshCatalog,
    syncModels,
    toggleImage,
    saveAccount,
    toggleAccount,
    activateAccount,
    removeAccount,
    scanLocal,
    checkinAccount,
    checkinActive,
    saveSettings,
  };
}
