import { useCallback, useEffect, useState } from "react";
import type { ReactNode } from "react";
import { Button } from "@prismshadow/penguin-ui";
import { Dot, Drawer, Failure, FilterChips, KeyValue, Loading, Panel, StatusBadge } from "../components.js";
import { ASSIGNMENT_STATUS, EXECUTOR_STATUS, KIND_LABELS, TICKET_STATUS, relTime, statusOf } from "../format.js";
import { isDoubao, organizationData, orgPath, readEmployees } from "../organization.js";
import type { Employee } from "../organization.js";
import type { AssignmentRow, ExecutorView, NativeTicket, StatusBody } from "../types.js";

import {Flow} from "./flow.js";
interface Props {
  connections:import("../connections.js").Connections;onPair:(ticket?:string)=>void;
  network:ReactNode;
  status: StatusBody;
  executors: ExecutorView[];
  assignments: AssignmentRow[];
  tickets: NativeTicket[];
  ticketsError: string | null;
  stale: boolean;
  onExecutor: (id: string) => void;
  onTask: (id: string) => void;
  onManage: () => void;
  onConnect: (kind: string, name: string) => void;
  onNewTask: () => void;
}

export function CompanyLink({ to, children }: {to: string; children: ReactNode}) {
  return <a className="agw-org-link" href={to} onClick={event => {
    if (window.parent === window || event.ctrlKey || event.shiftKey || event.metaKey || event.altKey) return;
    event.preventDefault();
    window.parent.postMessage({type:"penguin:navigate",to}, location.origin);
  }}>{children} ↗</a>;
}

function provider(p: Employee) {
  const raw = p.model?.provider;
  return raw === "aiping" ? "AIPing" : raw ? (KIND_LABELS[raw] ?? raw) : "默认供应方";
}

function toolName(e: ExecutorView) {
  const name = KIND_LABELS[e.kind];
  return name && name.toLowerCase() === e.name.toLowerCase() ? name : e.name;
}

type Scope = "current" | "history" | "all";
export function OrganizationView({connections,onPair,network,status,executors,assignments,tickets,ticketsError,stale,
  onExecutor,onTask,onManage,onConnect,onNewTask}: Props) {
  const settings = status.settings;
  const path = orgPath(settings);
  const [chart, setChart] = useState<{path: string; staff: Employee[] | null; error?: string} | null>(null);
  const [retry, setRetry] = useState(0);
  const [selected, setSelected] = useState<string | null>(null);
  const [scope,setScope] = useState<Scope>("current");
  const dismiss = useCallback(() => setSelected(null),[]);
  useEffect(() => {
    const controller = new AbortController();
    const load = async () => {
      if (document.hidden) return;
      try {
        const staff = await readEmployees(settings,AbortSignal.any([controller.signal,AbortSignal.timeout(10000)]));
        if (!controller.signal.aborted) setChart({path,staff});
      } catch {
        if (!controller.signal.aborted) setChart({path,staff:null,error:"组织图暂不可用，请检查公司模式和访问权限。"});
      }
    };
    void load();
    const timer = setInterval(() => void load(),6000);
    document.addEventListener("visibilitychange",load);
    return () => {
      controller.abort();
      clearInterval(timer);
      document.removeEventListener("visibilitychange",load);
    };
  },[path,retry]);

  const current = chart?.path === path ? chart : null;
  const staff = current?.staff ?? null;
  const {rows,missing} = organizationData(staff,ticketsError ? [] : tickets,executors,assignments);
  const count = rows.filter(r=>r.executor).length;
  const filtered = rows.filter(r=>scope === "all" || (scope === "current") === !!r.executor);
  const member = staff?.find(p=>p.agentId === selected);
  const owned = (p: Employee) => tickets.filter(t=>t.owner === "agent:"+p.agentId);
  const byRole = (p: Employee) => rows.filter(r=>r.owner === p && r.executor);
  const missingTools = [
    {key:"workbuddy", name:"WorkBuddy", note:"选择 WorkBuddy 类型，使用独立执行器身份接入。"},
    {key:"codex", name:"Codex", note:"建议由开发工程师验收，选择 Codex 类型并限定工作目录。"},
    {key:"doubao", name:"豆包", note:"独立接单需适配器。选「其他」并命名为豆包或 Doubao，先确认数据范围和预算。"},
  ].filter(t=>!executors.some(e=>t.key==="doubao" ? isDoubao(e) : e.kind===t.key));
  const ticketLink = (t: NativeTicket) =>
    <CompanyLink to={path+"/tickets?ticket="+encodeURIComponent(t.ticketId)}>{t.ticketId}</CompanyLink>;
  const seen = new Set<string>();
  function branch(p: Employee): ReactNode {
    seen.add(p.agentId);
    const children = staff?.filter(c=>c.reportsTo===p.agentId && !seen.has(c.agentId)) ?? [];
    const jobs = byRole(p);
    const names = [...new Set(jobs.map(r=>toolName(r.executor!)))];
    const bad = !!p.invalid || p.state==="paused";
    return <li key={p.agentId}>
      <button type="button" className="agw-role" onClick={()=>setSelected(p.agentId)}>
        <strong><i className="staff-initial">{p.name.slice(0,1)}</i><Dot tone={bad ? "attention" : "success"} />{p.name}</strong>
        <span title={p.model?.modelId}>模型来源　{provider(p)}</span>
        <span className="agw-muted">
          {ticketsError ? "工单暂不可用" : names.length ? "曾派给　"+names.join("、") : "无在册工具派单"}
        </span>
        <small>{ticketsError ? "待核对" : owned(p).length+" 张工单"}　查看 ›</small>
      </button>
      {children.length>0 && <ul>{children.map(branch)}</ul>}
    </li>;
  }
  const roots = staff?.filter(p=>!p.reportsTo || !staff.some(m=>m.agentId===p.reportsTo)).map(branch) ?? [];
  for (const p of staff ?? []) if (!seen.has(p.agentId)) roots.push(branch(p));

  return <div className="agw-view agw-org">
    <header className="agw-view-head">
      <div>
        <h1 className="agw-view-title">组织与工具</h1>
        <p className="agw-view-sub">AI 新青年 OPC　/　组织架构与协作关系</p>
      </div>
      <div className="agw-org-actions">
        <CompanyLink to={path+"/chart"}>原组织图</CompanyLink>
        <CompanyLink to={path+"/tickets"}>工单看板</CompanyLink>
      </div>
    </header>
    {stale && <p role="alert" className="agw-banner">刷新失败，以下为上次读取的记录。</p>}
    {staff&&<Flow staff={staff} tickets={ticketsError?[]:tickets} tools={executors} jobs={assignments} connections={connections} onStaff={setSelected} onExpert={onExecutor} onTask={onTask} onPair={onPair} paused={settings.emergencyStop} stale={stale||!!ticketsError}/>}
    {network}
    <details open={!staff||undefined}><summary style={{cursor:"pointer"}}>内部员工岗位与模型 · {staff?.length??"—"} 人</summary>
    <Panel title={"内部员工"+(staff ? " · "+staff.length+" 个岗位" : "")}
      description={ticketsError ? "工单暂不可用" : "公司共 "+tickets.length+" 张工单，已完成 "+tickets.filter(t=>t.status==="done").length+" 张。点岗位查看模型和工单。"}>
      {!current && <Loading label="读取组织图" />}
      {current?.error && <Failure message={current.error} onRetry={()=>setRetry(i=>i+1)}/>}
      {staff && <div className="agw-org-chart"><ul>{roots}</ul></div>}
      {missing.length>0 && <details className="agw-org-missing">
        <summary>{missing.length} 张未结束工单的负责人不在组织图中，请核对原单归属</summary>
        {missing.map(t=><div key={t.ticketId}>{t.owner}　{ticketLink(t)}</div>)}
      </details>}
    </Panel>
    </details>
    <Panel title="执行器派单记录" description="工具不占员工编制。心跳反映连接状态，派单历史按原工单当前负责人归集。"
      action={<Button size="xs" type="button" variant="secondary" onClick={onManage}>执行器管理</Button>}>
      {executors.map(e=>{
        const jobs = rows.filter(r=>r.executor===e);
        const names = [...new Set(jobs.map(r=>r.owner?.name).filter(Boolean))];
        return <div key={e.id} className="agw-tool-line">
          <strong>{toolName(e)}</strong>
          <span>{settings.emergencyStop ? <StatusBadge tone="danger" label="网关停用" /> :
            e.status==="active" ? <StatusBadge tone={e.online?"success":"attention"} label={e.online?"心跳在线":"心跳离线"}/> :
            <StatusBadge {...statusOf(EXECUTOR_STATUS,e.status)}/>}</span>
          <span>{jobs.length} 条派单{names.length ? " · "+names.join("、") : ""}<small>
            {e.lastHeartbeatAt ? "上次心跳 "+relTime(e.lastHeartbeatAt) : "暂无心跳"}
            {e.runtime.approvalRequired ? " · 提交前须审批" : ""}
          </small></span>
          <Button type="button" size="xs" variant="ghost" onClick={()=>onExecutor(e.id)}>查看执行器</Button>
        </div>;
      })}
      {missingTools.map(t=><div key={t.key} className="agw-tool-line">
        <strong>{t.name}</strong><span><StatusBadge tone="neutral" label="未登记"/></span>
        <span className="agw-muted">{t.note}</span>
        <Button type="button" size="xs" variant="ghost" onClick={()=>onConnect(t.key==="doubao" ? "custom" : t.key,t.name)}>去接入</Button>
      </div>)}
    </Panel>
    <Panel title="交付核对" description={ticketsError || stale ? "暂时无法核对交付" :
      "共 "+rows.length+" 条派单，"+rows.filter(r=>r.verdict.tone==="success").length+" 条已闭环。领取、提交、验收、原单完成及结果摘要均须对上。"}
      action={<Button size="xs" type="button" variant="secondary" onClick={onNewTask}>新建外部任务</Button>}>
      <FilterChips<Scope> label="派单范围" value={scope} onChange={setScope} options={[
        {value:"current",label:"在册派单",count}, {value:"history",label:"离册记录",count:rows.length-count},
        {value:"all",label:"全部",count:rows.length}
      ]}/>
      {filtered.length===0 && <p className="agw-muted">此范围暂无派单。</p>}
      {filtered.map(r=><div key={r.job.id} className="agw-delivery">
        <div><strong>{r.executor ? toolName(r.executor) : "已离册"}</strong><small>{r.job.id}</small></div>
        <div>{r.owner?.name || r.ticket?.owner || "负责人待确认"}<small>原工单负责人</small></div>
        <div>{statusOf(ASSIGNMENT_STATUS,r.job.status).label}<small>原单 · {r.ticket ? statusOf(TICKET_STATUS,r.ticket.status).label : "待核对"}</small></div>
        <span><StatusBadge {...r.verdict}/></span>
        <Button type="button" size="xs" variant="ghost" onClick={()=>onTask(r.job.id)}>任务详情</Button>
        {r.ticket && <div className="agw-org-original">{ticketLink(r.ticket)}</div>}
      </div>)}
    </Panel>
    <Drawer open={!!member} title={member?.name} subtitle={member?.title} onClose={dismiss}>
      {member && <>
        <KeyValue rows={[
          ["汇报对象", staff?.find(m=>m.agentId===member.reportsTo)?.name || member.reportsTo || "董事会"],
          ["模型供应方",provider(member)],["模型",member.model?.modelId || "默认模型"],
          ["在册外派记录",ticketsError ? "待核对" : byRole(member).length+" 条"],
        ]}/>
        <h3 className="agw-mini-title">名下工单</h3>
        {owned(member).map(t=><div key={t.ticketId} className="agw-org-ticket">
          {ticketLink(t)}<span>{statusOf(TICKET_STATUS,t.status).label}</span>
        </div>)}
      </>}
    </Drawer>
  </div>;
}
