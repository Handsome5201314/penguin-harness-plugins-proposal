import type {AssignmentRow,NativeTicket} from "./types.js";
import {ASSIGNMENT_STATUS,statusOf} from "./format.js";
export type Handoff={ticket:string;from:string;to:string;phase:string};
export type Edge={from:string;to:string;ticket:string;kind:string;label:string;job?:string;live:boolean;tone:string};
export function buildEdges(tickets:NativeTicket[],jobs:AssignmentRow[],requests:Handoff[]){
 const edges:Edge[]=[];
 const index=new Map(tickets.map(t=>[t.ticketId,t]));
 const owner=(id:string)=>id.startsWith("agent:")?"staff:"+id.slice(6):id;
 const closed=(t:NativeTicket)=>["done","rejected","cancelled"].includes(t.status);
 const linked=new Set<string>();
 function add(t:NativeTicket,from:string,to:string,kind:string,label:string,tone:string,job?:string){
   if(!from||!to||from===to)return;
   const key=[t.ticketId,from,to,job??""].join("|");if(linked.has(key))return;linked.add(key);
   edges.push({from,to,kind,label,tone,ticket:t.ticketId,job,live:tone!=="history"});
 }
 for(const j of jobs){
   const t=index.get(j.ticketId);if(!t)continue;
   const retired=["accepted","cancelled","failed","expired"].includes(j.status);
   const tone=closed(t)||retired?"history":j.status==="in_progress"||j.status==="claimed"?"running":"pending";
   const label=closed(t)&&!retired?"原单结束 · 待核对":statusOf(ASSIGNMENT_STATUS,j.status).label;
   add(t,owner(t.owner),"expert:"+j.executorId,"派单",label,tone,j.id);
   const parent=jobs.find(p=>p.id===j.parentAssignmentId);
   if(parent&&t.parent===parent.ticketId)add(t,"expert:"+parent.executorId,"expert:"+j.executorId,"协助",label,tone,j.id);
 }
 for(const t of tickets){
   const p=t.parent&&index.get(t.parent);
   if(p)add(t,owner(p.owner),owner(t.owner),"子单",closed(t)?"已结束":closed(p)?"父单已结束":"父子工单",closed(t)||closed(p)?"history":"relation");
 }
 for(const r of requests){
   const t=index.get(r.ticket);if(!t)continue;
   const actual=r.to.startsWith("staff:")&&t.owner.startsWith("agent:")?owner(t.owner):r.to;
   add(t,r.from,actual,"协作",closed(t)?(t.status==="done"?"已完成":"已退回"):r.phase,closed(t)?"history":r.phase==="执行中"?"running":r.phase==="待验收"?"relation":"pending");
 }
 return edges;
}
