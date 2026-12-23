/** Codex 这一侧的状态与操作。它自己读、自己报错，不影响 WorkBuddy 那一侧。 */
import { useCallback, useEffect, useRef, useState } from "react";
import { errorMessageOf } from "../http.js";
import { SYNC_IDLE } from "../project-models.js";
import type { SyncState } from "../project-models.js";
import { bridge, syncProjectModels } from "./api.js";
import { connectionState } from "./format.js";
import type { Snapshot } from "./types.js";

export type CodexBusy = "reload" | "quota" | "logs";

export interface CodexEngine {
  snapshot: Snapshot | null;
  /** 最近一次读取或操作失败的原因。 */
  failure: string | null;
  loading: boolean;
  busy: CodexBusy | null;
  sync: SyncState;
  /** 只重读状态。 */
  reload: () => void;
  /** 重新读取登录、模型目录与用量。 */
  rereadLogin: () => void;
  refreshQuota: () => void;
  syncModels: () => void;
  clearLogs: () => void;
}

function signatureOf(snap: Snapshot): string {
  const models = snap.models.map((m) => `${m.id}:${m.name}:${m.contextWindow ?? ""}:${m.vision ? "1" : "0"}:${m.reasoningEfforts.join("-")}`);
  return `${snap.bridge.baseUrl}|${models.join(",")}`;
}

export function useCodex(notify: (message: string) => void): CodexEngine {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<CodexBusy | null>(null);
  const [sync, setSync] = useState<SyncState>(SYNC_IDLE);
  /** 最近一次排上队的目录内容；同样的内容不重复自动同步。 */
  const lastSigRef = useRef<string | null>(null);

  const runSync = useCallback(
    async (snap: Snapshot, manual: boolean): Promise<void> => {
      const blocked =
        !snap.bridge.running || !snap.bridge.baseUrl
          ? "Codex 的本机转发没有运行，暂时不能同步模型库；请重启公司服务后再试。"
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
      setSync({ state: "syncing", message: "正在把 Codex 模型同步到 Project 模型库…", count: snap.models.length });
      try {
        const result = await syncProjectModels(snap);
        const message = `已把 ${result.codexModels} 个 Codex 模型同步到 Project 模型库（codex 分组）${result.changedModels || result.changedProvider ? "" : "，无需改动"}`;
        setSync({ state: "done", message, count: result.codexModels });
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
      const body = await bridge.snapshot();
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

  const act = useCallback(async (key: CodexBusy, action: () => Promise<void>) => {
    setBusy(key);
    setFailure(null);
    try {
      await action();
    } catch (error) {
      setFailure(errorMessageOf(error));
      // 只更新画面，不清掉刚才的失败原因。
      await bridge.snapshot().then((body) => setSnapshot(body.snapshot), () => undefined);
    } finally {
      setBusy(null);
    }
  }, []);

  const rereadLogin = useCallback(() => {
    void act("reload", async () => {
      const result = await bridge.reloadCodex();
      setSnapshot(result.snapshot);
      const state = connectionState(result.snapshot);
      notify(
        result.warning
          ? `已重新读取：${result.warning}`
          : state.tone === "ok"
            ? `已重新读取 Codex 登录与目录（${result.snapshot.models.length} 个模型）`
            : `已重新读取：${state.detail}`,
      );
      void runSync(result.snapshot, false);
    });
  }, [act, notify, runSync]);

  const refreshQuota = useCallback(() => {
    void act("quota", async () => {
      const result = await bridge.refreshQuota();
      setSnapshot(result.snapshot);
      notify(result.warning ? `读取用量失败：${result.warning}` : "已刷新 Codex 用量读数");
    });
  }, [act, notify]);

  const clearLogs = useCallback(() => {
    void act("logs", async () => {
      const result = await bridge.clearLogs();
      setSnapshot(result.snapshot);
      notify("Codex 操作记录已清空");
    });
  }, [act, notify]);

  const syncModels = useCallback(() => {
    if (snapshot) void runSync(snapshot, true);
  }, [runSync, snapshot]);

  const reload = useCallback(() => {
    void load();
  }, [load]);

  return { snapshot, failure, loading, busy, sync, reload, rereadLogin, refreshQuota, syncModels, clearLogs };
}
