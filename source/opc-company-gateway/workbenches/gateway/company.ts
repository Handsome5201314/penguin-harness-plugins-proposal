import {atomicJson} from "./atomic.js";
import {existsSync,readFileSync} from "node:fs";
import {randomUUID,randomBytes} from "node:crypto";
import {join} from "node:path";
import {GatewayError,containsSensitiveText,sha256,type GatewayStore} from "./store.js";
import type {Personal} from "./personal.js";
type Staff={agentId:string;name?:string;title:string;reportsTo:string|null};
type Grant={id:string;viewer:string;peer:string;scope:"ticket"|"project"|"exception";ref:string;until:number};
type Share={id:string;viewer:string;type:"project"|"brief"|"result"|"lesson"|"review";ref:string;summary:string;until:number;by:string;at:number;decision?:string};
type Policy={skills?:Record<string,string>;shares?:Share[];grants:Grant[];staff:Record<string,{digest:string;until:number}>;audit:{at:number;by:string;action:string;subject:string}[]};
const deny=():never=>{throw new GatewayError(403,"company_denied","公司卡未授权或已过期。")};
export class Company {
 private file:string;
 /** What people call an employee; the id only when the roster does not know it. */
  nameOf(agentId:string){const e=this.roster().find(s=>s.agentId===agentId);return e?.name||e?.title||agentId;}
  constructor(private store:GatewayStore,private roster:()=>Staff[],private inbox:Personal){
   this.file=join(store.dataDir,"company-v3.json");
 }
 private read():Policy{return existsSync(this.file)?JSON.parse(readFileSync(this.file,"utf8")):{staff:{},grants:[],audit:[]}}
 private save(p:Policy,by:string,action:string,subject:string){
   p.audit.unshift({at:Date.now(),by,action,subject});p.audit=p.audit.slice(0,1000);
   atomicJson(this.file,p);
 }
 private cards(){
   const staff=this.roster().map(e=>({id:"staff:"+e.agentId,name:e.name||e.title,role:e.title,manager:e.reportsTo?"staff:"+e.reportsTo:"",kind:"内部员工"}));
   const experts=this.store.doc.executors.filter(e=>e.status==="active").map(e=>({id:"expert:"+e.id,name:e.name,role:e.kind,manager:"",kind:"外聘专家"}));
   return [...staff,...experts,...this.inbox.profiles().map(({owner,name})=>({id:"personal:"+owner,name,role:"个人智能体",manager:"",kind:"外聘专家"}))];
 }
 // Business role only. No administrative methods or original chat text enter this API.
 isLead(viewer:string){
   return viewer==="staff:co_ai_opc_ceo"||this.inbox.profiles().some(p=>"personal:"+p.owner===viewer)||
     this.store.doc.executors.some(e=>e.status==="active"&&"expert:"+e.id===viewer&&["workbuddy","codex","claude-code"].includes(e.kind));
 }
 identity(token:string){
   if(!token.startsWith("staff_"))return "expert:"+this.store.authenticateToken(token).id;
   const digest=sha256(token);
   return Object.entries(this.read().staff).find(([,k])=>k.until>Date.now()&&k.digest===digest)?.[0]??deny();
 }
 async visible(viewer:string,token?:string){return (await this.snapshot(viewer,token)).cards}
 async snapshot(viewer:string,token?:string){
   const {tickets}=await this.store.tickets(true);
   const plan=await this.store.projectPlan();
   const cards=this.cards(),me=cards.find(c=>c.id===viewer);
   if(!me||this.store.doc.settings.emergencyStop||(token&&this.identity(token)!==viewer))return deny();
   const policy=this.read();
   const shares=(policy.shares??[]).filter(s=>s.until>Date.now());
   const grants=policy.grants.filter(g=>g.viewer===viewer&&g.until>Date.now());
   const active=tickets.filter(t=>["proposed","in_progress","review"].includes(t.status));
   const member=(who:string,id:string)=>active.some(t=>t.ticketId===id&&("staff:"+t.owner.replace(/^agent:/,"")===who||
     this.store.doc.assignments.some(a=>a.ticketId===id&&"expert:"+a.executorId===who&&!["failed","cancelled","expired","accepted"].includes(a.status))||
     this.inbox.participant(who,id)));
   const allowed=(g:Grant)=>{
     if(g.scope==="exception")return true;
     if(g.scope==="ticket")return member(viewer,g.ref)&&member(g.peer,g.ref);
     const tasks=plan.tasks.filter(t=>t.projectId===g.ref);
     const participating=(id:string)=>tasks.some(t=>member(id,t.ticketId))||shares.some(s=>s.type==="project"&&s.viewer===id&&s.ref===g.ref);
     return g.scope==="project"&&plan.available&&participating(viewer)&&participating(g.peer);
   };
   const ceo=this.isLead(viewer);
   const team=new Set([viewer]);
   for(let n=0;n<cards.length;n++){
     const before=team.size;
     for(const c of cards)if(team.has(c.manager))team.add(c.id);
     if(team.size===before)break;
   }
   const fullDirectory=ceo;
   const inScope=(id:string)=>ceo||team.has(id)||me.manager===id||grants.some(g=>g.peer===id&&allowed(g));
   const contacts=cards.filter(c=>fullDirectory||inScope(c.id))
     .map(({id,name,role,kind})=>({id,name,role,kind,skills:policy.skills?.[id]||role}));
   const mine=shares.filter(s=>s.viewer===viewer);
   const safe=(s:string)=>s&&!containsSensitiveText(s)&&!/(?:私聊|聊天记录|家庭群|微信原文|患者|未成年|[a-z]:[\\/]|https?:|1[3-9]\d{9})/i.test(s)?s.slice(0,140):"";
   const tasks=tickets.filter(t=>ceo||team.has("staff:"+t.owner.replace(/^agent:/,""))||member(viewer,t.ticketId)||
      mine.some(s=>s.type!=="project"&&s.ref===t.ticketId)).map(t=>({
       ticketId:t.ticketId,status:t.status,...(ceo?{title:safe(t.title),owner:t.owner}:{}),projectId:plan.tasks.find(row=>row.ticketId===t.ticketId)?.projectId
   }));
   const projects=(plan.projects??[]).filter(p=>ceo||team.has("staff:"+p.owner)||tasks.some(t=>t.projectId===p.id)||
     mine.some(s=>s.type==="project"&&s.ref===p.id)).map(p=>({id:p.id,status:p.status,...(ceo?{name:safe(p.name)}:{}),
       members:contacts.filter(c=>inScope(c.id)).filter(c=>plan.tasks.some(t=>t.projectId===p.id&&member(c.id,t.ticketId))||
         shares.some(s=>s.type==="project"&&s.viewer===c.id&&s.ref===p.id)).map(c=>c.id)}));
   const publications=mine.filter(s=>s.type==="project"?projects.some(p=>p.id===s.ref):
      tickets.some(t=>t.ticketId===s.ref&&
        (s.type==="result"||s.type==="lesson"?t.status==="done":s.type==="review"?t.status==="review"&&"staff:"+t.owner.replace(/^agent:/,"")!==viewer&&!this.store.doc.assignments.some(a=>a.ticketId===s.ref&&"expert:"+a.executorId===viewer)&&!this.inbox.participant(viewer,s.ref):!["done","rejected","cancelled"].includes(t.status))))
      .map(({id,type,ref,summary,until,decision})=>({id,type,ref,summary,until,decision}));
   const goals=(this.store.doc.businessGoals??[]).filter(g=>ceo||(viewer.startsWith("staff:")&&projects.some(p=>p.id===g.projectId)))
     .map(g=>({id:g.id,status:g.status,projectId:g.projectId,title:safe(g.title)}));
   return {cards:contacts,fullDirectory,businessRole:ceo?"ceo":"member",manager:me.manager||null,approver:"公司项目所有者",projects,tasks,publications,goals};
 }
 async handle(viewer:string,token:string,body?:Record<string,unknown>){
   const feed=await this.snapshot(viewer,token);
   if(!body)return {...feed,requests:this.inbox.myRequests(viewer),collaborations:this.inbox.collaborations(viewer,feed.tasks)};
   if(body.operation)return this.inbox.operate(viewer,body,feed.businessRole==="ceo",feed.tasks);
   if(body.reviewId)return this.review(viewer,body,feed.publications.map(s=>s.id));
   if(!body.peer)return this.inbox.request(viewer,body.goal,body.criteria,"公司安排");
   const peer=feed.cards.find(c=>c.id===body.peer&&c.id!==viewer);
   if(!peer)return deny();
   return this.inbox.request(viewer,body.goal,body.criteria,peer.id);
 }
 review(viewer:string,b:Record<string,unknown>,allowed:string[]){
   const p=this.read(),s=p.shares?.find(item=>item.id===b.reviewId&&allowed.includes(item.id)&&item.viewer===viewer&&item.type==="review");
   if(!s||s.until<=Date.now()||s.decision||!["通过","返工"].includes(String(b.decision)))return deny();
   s.decision=String(b.decision);this.save(p,viewer,"review",s.id+" "+s.decision);return {id:s.id};
 }
 async publish(b:Record<string,unknown>){
   const type=b.type,ref=String(b.ref??"").trim(),viewer=String(b.viewer),hours=Number(b.hours),by=String(b.actor);
   const summary=String(b.summary??"").trim();
   if(!summary||summary.length>800||containsSensitiveText(summary)||/https?:|[A-Za-z]:[\\/]|[\u0000-\u0008]/i.test(summary)||
     !Number.isInteger(hours)||hours<1||hours>720||!ref)return deny();
   if(type==="project"){
     if(!(await this.store.projectPlan()).projects.some(p=>p.id===ref))return deny();
   }else{
     const matches=(await this.store.tickets(true)).tickets.filter(t=>t.ticketId===ref);
     if(matches.length!==1)return deny();
     const status=matches[0].status;
     if(type==="result"||type==="lesson"){if(status!=="done")return deny()}
     else if(type==="brief"||type==="review"){
       if(!["in_progress","review","proposed"].includes(status))return deny();
       if(type==="review"&&(status!=="review"||viewer==="staff:"+matches[0].owner.replace(/^agent:/,"")||
         this.store.doc.assignments.some(a=>a.ticketId===ref&&"expert:"+a.executorId===viewer)||this.inbox.participant(viewer,ref)))return deny();
     }else return deny();
   }
   if(!this.cards().some(c=>c.id===viewer))return deny();
   const p=this.read(),id=randomUUID(),at=Date.now();p.shares??=[];
   p.shares.push({id,type,ref,viewer,summary,at,by,until:at+hours*3600000});
   this.save(p,by,"publish",type+" "+id+" → "+viewer);return {id};
 }
 admin(action:string,b:Record<string,unknown>){
   const p=this.read(),cards=this.cards(),by=String(b.actor),viewer=String(b.viewer),peer=String(b.peer);
   if(action==="list")return {cards:cards.map(c=>{
      const jobs=this.store.doc.assignments.filter(a=>"expert:"+a.executorId===c.id);
      const measured=jobs.filter(a=>a.result?.usageReported);
      return {...c,directory:this.isLead(c.id),skills:p.skills?.[c.id]||"",reported:measured.length,minutes:measured.reduce((n,a)=>n+a.result!.usage.minutes,0),cost:measured.reduce((n,a)=>n+a.result!.usage.costUsd,0),
        completed:jobs.filter(a=>a.result).length,redo:jobs.filter(a=>a.result&&a.feedback?.some(f=>f.decision==="rework")).length,until:p.staff[c.id]?.until,accepted:jobs.filter(a=>a.status==="accepted").length,reworks:jobs.flatMap(a=>a.feedback??[]).filter(f=>f.decision==="rework").length};
   }),shares:p.shares??[],grants:p.grants,audit:p.audit.slice(0,20)};
   if(action==="withdraw"){
     const s=p.shares?.find(row=>row.id===b.id);if(!s)return deny();
     s.until=Date.now();this.save(p,by,action,s.id);return {};
   }
   if(action==="skills"&&this.cards().some(c=>c.id===viewer)){
     const skills=String(b.skills??"").trim();
     if(!/^[\p{L}\p{N} 、，,·／+.#-]{0,100}$/u.test(skills)||containsSensitiveText(skills))return deny();
     p.skills??={};p.skills[viewer]=skills;this.save(p,by,action,viewer);return {};
   }
   if(action==="revoke"){
     const row=p.grants.find(g=>g.id===b.id);if(!row)return deny();
     p.grants=p.grants.filter(g=>g!==row);this.save(p,by,action,row.id+" "+row.viewer+" → "+row.peer);return {};
   }
   if(action==="disable"&&p.staff[viewer]&&viewer.startsWith("staff:")){
     delete p.staff[viewer];this.save(p,by,action,viewer);return {};
   }
   if(!cards.some(c=>c.id===viewer))return deny();
   const hours=Number(b.hours);
   if(!Number.isInteger(hours)||hours<1||hours>720)return deny();
   const until=Date.now()+hours*3600000;
   if(action==="issue"&&viewer.startsWith("staff:")){
     const token="staff_"+randomBytes(32).toString("base64url");
     p.staff[viewer]={digest:sha256(token),until};this.save(p,by,action,viewer);return {token};
   }
   const scope=b.scope,ref=scope==="exception"?"":String(b.ref??"").trim();
   if(action!=="grant"||viewer===peer||!cards.some(c=>c.id===peer)||
      (scope!=="ticket"&&scope!=="project"&&scope!=="exception")||
      (scope!=="exception"&&!/^[a-zA-Z0-9_.-]{1,160}$/.test(ref)))return deny();
   p.grants=p.grants.filter(g=>!(g.viewer===viewer&&g.peer===peer&&g.scope===scope&&g.ref===ref));
   const id=randomUUID();p.grants.push({id,viewer,peer,scope,ref,until});
   this.save(p,by,action,id+" "+viewer+" → "+peer+" "+scope+" "+ref);return {id};
 }
}
