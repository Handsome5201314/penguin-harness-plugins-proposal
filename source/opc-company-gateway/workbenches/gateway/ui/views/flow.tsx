import {useState} from "react";
import {buildEdges} from "../flow.js";
import type {Employee} from "../organization.js";
import {isDoubao} from "../organization.js";
import type {Connections} from "../connections.js";
import type {AssignmentRow,NativeTicket,ExecutorView} from "../types.js";
type Node={id:string;name:string;note:string;level:number;x:number;y:number;open?:()=>void;brand:string};
const colors:Record<string,string>={running:"#088768",pending:"#3166db",history:"#8493a9",relation:"#8759c8"};
export function Flow({staff,tickets,jobs,tools,connections,onStaff,onExpert,onTask,onPair,stale,paused}:{
 staff:Employee[];tickets:NativeTicket[];jobs:AssignmentRow[];tools:ExecutorView[];connections:Connections;
 onStaff:(id:string)=>void;onExpert:(id:string)=>void;onTask:(id:string)=>void;onPair:(ticket?:string)=>void;stale:boolean;paused:boolean
}){
 const [mode,pick]=useState("current"),[focus,highlight]=useState("");
 const edges=buildEdges(tickets,jobs,connections.data?.links??[]);
 const subset=edges.filter(e=>mode==="current"?e.live:mode==="history"?!e.live:mode===e.ticket);
 const nodes:Node[]=[];
 function node(id:string,name:string,note:string,level:number,brand:string,open?:()=>void){
   nodes.push({id,name,note,level,brand,open,x:0,y:0});
 }
 const byId=new Map(staff.map(p=>[p.agentId,p]));
 function level(p:Employee){
    let i=0;const seen=new Set<string>();
    while(p.reportsTo&&byId.has(p.reportsTo)&&!seen.has(p.agentId)){
      seen.add(p.agentId);p=byId.get(p.reportsTo)!;i++;
    }
    return i;
 }
 if(edges.some(e=>e.from==="user:admin"||e.to==="user:admin"))node("user:admin","董事长","本人负责的工单",0,"owner");
 for(const p of staff){
   const n=tickets.filter(t=>t.owner==="agent:"+p.agentId&&!["done","rejected"].includes(t.status)).length;
   node("staff:"+p.agentId,p.name,p.state==="running"?"执行中 · "+n+" 单":p.state==="paused"?"已暂停":n+" 张未完工单",level(p),p.reportsTo?"staff":"ceo",()=>onStaff(p.agentId));
 }
 const last=1+Math.max(0,...nodes.map(n=>n.level));
 for(const e of tools.filter(e=>e.status!=="revoked"))node("expert:"+e.id,isDoubao(e)?"豆包 API":e.kind==="codex"?"Codex":e.kind==="workbuddy"?"WorkBuddy":e.name,
 paused?"紧急停用":e.status!=="active"?"未启用":e.online?"心跳在线":"心跳离线",last,e.kind,()=>onExpert(e.id));
 for(const a of connections.data?.accounts??[])node("personal:"+a.owner,a.name,a.paired?"已配对":a.pending?"等待配对":"未配对",last,a.owner,onPair);
 const departed=new Set(subset.flatMap(e=>[e.from,e.to]).filter(id=>id.startsWith("expert:")&&!nodes.some(n=>n.id===id)));
 for(const id of departed){
   const job=jobs.find(j=>"expert:"+j.executorId===id&&subset.some(e=>e.job===j.id));
   if(job)node(id,"已离册 · "+job.executorId.slice(-4),"查看原派单",last,"retired",()=>onTask(job.id));
 }
 const index=new Map(nodes.map(n=>[n.id,n]));
 const rows=Array.from({length:last+1},(_,i)=>nodes.filter(n=>n.level===i));
 const w=Math.max(920,...rows.map(r=>r.length*172+56)),height=last*134+204;
 rows.forEach((r,i)=>r.forEach((n,k)=>{
   n.x=28+(k+.5)*(w-56)/r.length;n.y=54+i*134+(i===last?32:0);
 }));
 const paths=subset.filter(e=>index.has(e.from)&&index.has(e.to));
 const groups=new Map<string,number[]>();
 paths.forEach((e,i)=>{const k=[e.from,e.to,e.tone].join("|");groups.set(k,[...(groups.get(k)??[]),i])});
 const route=(a:Node,b:Node,i:number)=>{
   const d=(i%5-2)*6;
   if(a.level===b.level){
     const sign=a.level===last?1:-1;
     const y=a.y+sign*31,h=y+sign*(17+Math.abs(d));
     return "M"+a.x+" "+y+" V"+h+" H"+b.x+" V"+y;
   }
   const s=a.y<b.y?1:-1;
   const start=a.y+31*s,end=b.y-31*s;
   if(Math.abs(b.level-a.level)>1){
     const x=a.x<w/2?12+Math.abs(d):w-12-Math.abs(d);
     return "M"+a.x+" "+start+" v"+s*16+" H"+x+" V"+(end-s*(47+d))+" H"+b.x+" V"+end;
   }
   return "M"+a.x+" "+start+" C"+a.x+" "+((start+end)/2+d)+" "+b.x+" "+((start+end)/2+d)+" "+b.x+" "+end;
 };
 const key=(i:number)=>[paths[i].ticket,paths[i].from,paths[i].to,paths[i].job].join("/");
 const hot=paths.findIndex((_,i)=>key(i)===focus);
 const active=new Set(paths.filter((_,i)=>hot<0||i===hot).flatMap(e=>[e.from,e.to]));
 const title=(id:string)=>index.get(id)?.name??"未匹配";
 const options=tickets.filter(t=>edges.some(e=>e.ticket===t.ticketId));
 return <section className="agw-panel map-panel">
 <header><div><h2 className="agw-panel-title">任务协作图</h2><small>{stale||connections.failed?"同步异常，显示最近记录":paused?"已紧急停用":staff.length+" 名内部员工 · "+(rows[last].length-departed.size)+" 位外聘专家"+(departed.size?" · "+departed.size+" 个离册记录":"")}</small></div>
 <select aria-label="选择协作工单" value={mode} onChange={e=>{pick(e.target.value);highlight("")}}>
 <option value="current">当前协作 · {edges.filter(e=>e.live).length} 条关系</option>
 <option value="history">历史与异常 · {edges.filter(e=>!e.live).length} 条关系</option>
 <optgroup label="按工单查看">{options.map(t=><option key={t.ticketId} value={t.ticketId}>{t.title} · {t.ticketId}</option>)}</optgroup>
 </select></header>
 <div className="map-key"><span>汇报关系</span><span>派单 / 待处理</span><span>执行中</span><span>父子工单</span><span>历史与异常</span></div>
 <div className="map-scroll"><div className="map-board" style={{width:"100%",minWidth:w,height}}>
 <svg viewBox={"0 0 "+w+" "+height} preserveAspectRatio="none" width="100%" height={height} aria-hidden="true">
 <defs>{Object.entries(colors).map(([k,c])=><marker key={k} id={"end-"+k} markerWidth="6" markerHeight="6" orient="auto" refX="5" refY="3"><path fill={c} d="M0 0L6 3L0 6Z"/></marker>)}</defs>
 {staff.map(p=>{
   const a=index.get("staff:"+p.reportsTo),b=index.get("staff:"+p.agentId);
   return a&&b?<path key={p.agentId} d={"M"+a.x+" "+(a.y+30)+" v37 H"+b.x+" V"+(b.y-30)} fill="none" stroke="#a7bad5" strokeWidth="1.5"/>:null
 })}
 {Array.from(groups.values()).map(group=>{const i=group.includes(hot)?hot:group[0],e=paths[i];return <path key={key(i)} d={route(index.get(e.from)!,index.get(e.to)!,i)} stroke={colors[e.tone]} opacity={hot<0||hot===i?1:.13}
 fill="none" strokeWidth={hot===i?3.5:2.4} strokeLinejoin="round" strokeDasharray={e.tone==="history"?"4 5":e.tone==="running"?"8 4":undefined}
 className={e.tone==="running"&&!stale&&!paused?"moving":""} markerEnd={"url(#end-"+e.tone+")"}/>})}
 </svg>
 {Array.from(groups.values()).map((group,k)=>{
   const e=paths[group[0]],a=index.get(e.from)!,b=index.get(e.to)!;
   if(group.length<2||Math.abs(a.level-b.level)!==1)return null;
   return <button key={k} className="map-count" title="依次高亮同组工单" style={{left:(a.x+b.x)/2/w*100+"%",top:(a.y+b.y)/2,color:colors[e.tone]}} onClick={()=>highlight(key(group[(group.indexOf(hot)+1)%group.length]))}>{group.length} 单</button>
 })}
 {nodes.map(n=><button type="button" className={"map-node"+(active.has(n.id)?" involved":"")} data-brand={n.brand} disabled={!n.open} onClick={n.open} key={n.id}
 style={{left:n.x/w*100+"%",top:n.y,opacity:hot>=0&&!active.has(n.id)?.5:1}}>
 <i>{n.brand==="codex"?">_":n.name.slice(0,1)}</i><span><b title={n.name}>{n.name}</b><small>{n.note}</small></span></button>)}
 </div></div>
 <div className="map-lines">{!paths.length&&<p>此范围暂无可核实的协作连线。可切换到历史或选择工单。</p>}
 {paths.map((e,i)=><div key={key(i)} className={hot===i?"chosen":""}>
 <button type="button" aria-pressed={hot===i} onClick={()=>highlight(hot===i?"":key(i))}><strong style={{color:colors[e.tone]}}>{title(e.from)} → {title(e.to)}</strong>
 <span>{e.kind} · {e.label}</span><small>{e.ticket}</small></button>
 {e.job?<button onClick={()=>onTask(e.job!)}>查看派单 ↗</button>:e.kind==="协作"?<button onClick={()=>onPair(e.ticket)}>处理协作 ↗</button>:null}</div>)}
 </div>
 {subset.length>paths.length&&<small>{subset.length-paths.length} 条关系缺少在册人员，暂不连线。</small>}
 </section>
}
