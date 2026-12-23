/**
 * 设置 — the few facts this app needs, and the record of who changed what.
 *
 * Roles decide what a write may do, and the check runs on the server: this dialog only lets a
 * CEO name them. The audit list is the same log every write appends to.
 */
import { useEffect, useState } from "react";
import { Button, Drawer, Input, Select } from "@prismshadow/penguin-ui";
import { useApp } from "../app.js";
import { ROLE_LABELS } from "../types.js";
import type { Role } from "../types.js";
import { apiGet } from "../api.js";
import { relative } from "../format.js";
import type { AuditEvent } from "../types.js";

export function SettingsPanel({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { snap, hub, perform, names } = useApp();
  const [orgId, setOrgId] = useState(snap.settings.orgId);
  const [projectId, setProjectId] = useState(snap.settings.projectId);
  const [hours, setHours] = useState(String(snap.settings.blockerEscalateHours));
  const [risk, setRisk] = useState(String(snap.settings.riskDaysBeforeEnd));
  const [principal, setPrincipal] = useState("");
  const [role, setRole] = useState<Role>("member");
  const [audit, setAudit] = useState<AuditEvent[] | null>(null);

  useEffect(() => {
    if (!open) return;
    setOrgId(snap.settings.orgId);
    setProjectId(snap.settings.projectId);
    void apiGet<{ entries: AuditEvent[] }>("/audit?limit=60").then((body) => setAudit(body.entries), () => setAudit([]));
  }, [open, snap.settings.orgId, snap.settings.projectId]);

  return (
    <Drawer open={open} title="项目设置" onClose={onClose} widthClass="max-w-xl">
      <div className="pm-drawer">
        <section className="pm-drawer-section">
          <h4 className="pm-h4">数据来源</h4>
          <div className="pm-form-row">
            <Input label="组织 ID" value={orgId} onChange={(event) => setOrgId(event.target.value)} hint="工单、组织架构与财务都从这个组织读。" />
            <Input label="Project ID" value={projectId} onChange={(event) => setProjectId(event.target.value)} hint="页面调用原生接口时用的项目。" />
          </div>
          <div className="pm-form-row">
            <Input label="阻塞升级阈值（小时）" value={hours} onChange={(event) => setHours(event.target.value.replace(/[^0-9]/g, ""))} />
            <Input label="计划结束前提醒（天）" value={risk} onChange={(event) => setRisk(event.target.value.replace(/[^0-9]/g, ""))} />
          </div>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => void perform(() => hub.saveSettings({ orgId, projectId, blockerEscalateHours: Number(hours || 24), riskDaysBeforeEnd: Number(risk || 3) }), "设置已保存")}
          >
            保存设置
          </Button>
          <p className="pm-caption">
            组织目录：<span className="pm-mono">{snap.settings.orgDir || snap.native.orgDir || "未定位"}</span>
          </p>
          <p className="pm-caption">
            文档版本 {snap.schemaVersion} · 已应用 {snap.migrations.length} 个迁移 · 修订 {snap.revision}
          </p>
        </section>

        <section className="pm-drawer-section">
          <h4 className="pm-h4">角色</h4>
          <p className="pm-caption">
            平台已经保证只有 Project 成员能打开这个页面；角色决定谁能改项目、谁能批、谁能碰成本。校验在服务端，不只是隐藏按钮。
          </p>
          <ul className="pm-plain-list">
            {Object.entries(snap.roles).map(([who, value]) => (
              <li key={who}>
                <span>{names.get(who) ?? who}</span>
                <span className="pm-muted">{ROLE_LABELS[value] ?? value}</span>
              </li>
            ))}
          </ul>
          <div className="pm-inline-actions">
            <Input size="sm" placeholder="user:… 或 agent:…" value={principal} onChange={(event) => setPrincipal(event.target.value)} aria-label="主体" />
            <Select size="sm" value={role} onChange={(event) => setRole(event.target.value as Role)} aria-label="角色">
              {(Object.keys(ROLE_LABELS) as Role[]).map((item) => (
                <option key={item} value={item}>
                  {ROLE_LABELS[item]}
                </option>
              ))}
            </Select>
            <Button
              variant="secondary"
              size="sm"
              disabled={!principal}
              onClick={() => void perform(() => hub.setRole(principal, role), "角色已更新")}
            >
              设定
            </Button>
          </div>
        </section>

        <section className="pm-drawer-section">
          <h4 className="pm-h4">操作日志</h4>
          {audit === null ? (
            <p className="pm-caption">读取中…</p>
          ) : audit.length === 0 ? (
            <p className="pm-caption">还没有操作记录。</p>
          ) : (
            <ol className="pm-audit">
              {audit.map((entry, index) => (
                <li key={`${entry.at}-${index}`}>
                  <span className="pm-muted">{relative(entry.at)}</span>
                  <span className="pm-mono">{entry.action}</span>
                  <span>{entry.detail}</span>
                  <span className="pm-muted">{names.get(entry.actor) ?? entry.actor}</span>
                </li>
              ))}
            </ol>
          )}
        </section>

        <section className="pm-drawer-section">
          <h4 className="pm-h4">说明</h4>
          <p className="pm-caption">
            这里只保存项目计划、审批、阻塞、成本与关联关系。工单的状态、负责人与截止日期写在原生工单上；执行器的运行状态在 Agent
            Gateway；服务器与域名在运维中心。每个页面读的都是同一份记录，不另存副本。
          </p>
        </section>
      </div>
    </Drawer>
  );
}
