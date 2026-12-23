import {useState} from "react";
import {Button,Select} from "@prismshadow/penguin-ui";
import {apiSend} from "../api.js";
import {dispatchHelp} from "../collaboration.js";
import {Panel} from "../components.js";
import {ASSIGNMENT_STATUS,statusOf} from "../format.js";
import type {Settings,AssignmentRow,ExecutorView} from "../types.js";

interface Props {
  rows:AssignmentRow[]; executors:ExecutorView[]; settings:Settings;
  open:(id:string)=>void; refresh:()=>Promise<void>; notify:(msg:string,tone?:"ok"|"error")=>void;
}

export function HelpQueue(props:Props) {
  const rows=props.rows.filter(row=>row.status==="waiting" && row.collaboration);
  if (!rows.length) return null;
  return <Panel>
    <h2 className="agw-view-title">等待协作 · {rows.length}</h2>
    {rows.map(row=><Request key={row.id} {...props} row={row}/>)}
  </Panel>;
}

function Request({row,rows,executors,settings,open,refresh,notify}:Props & {row:AssignmentRow}) {
  const c=row.collaboration!;
  const child=rows.find(r=>r.id===c.childId);
  const options=executors.filter(e=>e.kind==="workbuddy" && e.status==="active");
  const [target,setTarget]=useState(row.helperId??options.find(e=>e.online)?.id??"");
  const [busy,setBusy]=useState(false);
  const available=options.some(e=>e.id===target && e.online);
  async function act(skip=false){
    setBusy(true);
    try {
      if (skip) await apiSend("/assignments/"+row.id+"/decline-help",{expectedVersion:row.version});
      else await dispatchHelp(settings,row,target);
      notify(skip?"已告知 Codex 此次协作未完成。":"子单已派给 WorkBuddy。");
    } catch(err) { notify(err instanceof Error?err.message:"协作操作失败","error"); }
    finally { setBusy(false);await refresh(); }
  }
  return <section className="agw-coop">
    <div><strong>{row.title}</strong><p className="agw-hint">{row.executorName} → WorkBuddy · 主单已暂停，不占租约</p>
      <p>{c.goal}</p><p className="agw-hint">验收要求 · {c.criteria}</p>
      <details><summary>查看已完成进度</summary><p>{c.checkpoint}</p></details>
    </div>
    <div className="agw-stack">
      {child ? <>
        <span>{child.executorName} · {statusOf(ASSIGNMENT_STATUS,child.status).label}</span>
        <Button type="button" size="sm" onClick={()=>open(child.id)}>{child.status==="submitted"?"验收协作子单":"查看协作子单"}</Button>
      </> : <>
        <Select aria-label="协作执行器" value={target} onChange={e=>setTarget(e.target.value)}>
          <option value="">选择 WorkBuddy</option>
          {options.map(e=><option key={e.id} value={e.id}>{e.name} · {e.online?"在线":"离线"}</option>)}
        </Select>
        {!available && <span className="agw-hint">需要在线的 WorkBuddy 才能派单。</span>}
        <Button variant="primary" type="button" size="sm" disabled={!available||busy} onClick={()=>void act()}>创建或续派子单</Button>
      </>}
      {(!child || ["expired","failed","cancelled"].includes(child.status)) &&
        <Button type="button" size="sm" variant="secondary" disabled={busy} onClick={()=>void act(true)}>不再等待，交回 Codex</Button>}
      <Button type="button" variant="ghost" size="sm" onClick={()=>open(row.id)}>查看主单</Button>
    </div>
  </section>;
}
