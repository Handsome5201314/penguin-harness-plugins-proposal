import { createServer } from "node:http";
import { randomBytes } from "node:crypto";
import {atomicJson} from "./atomic.js";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { GatewayError, containsSensitiveText, sha256, type GatewayStore } from "./store.js";
import { portal } from "./portal.js";

import {cleanLine} from "./work.js";
import {target,type StaffDispatch} from "./staff-dispatch.js";
const origin = "https://company.example.com";
const defaults:Record<string,string>={dot:"Dot",xiaodou:"小豆"};
function directory(s:State){return {...defaults,...s.profiles}}
function principal(key:string){return key.includes(":")?key:"personal:"+key}
const random = () => randomBytes(24).toString("base64url");
type Account = {code?:string; until?:number; session?:string; expires?:number; seen?:number};
type Request = {attempt?:string;peer?:string;deliveredBy?:string;verdict?:string;reviewer?:string;goalId?:string;id:string; owner:string; goal:string; criteria:string; at:number; ticket?:string; result?:string; closed?:boolean; locked?:number};
type State = {profiles?:Record<string,string>;accounts:Record<string,Account>; requests:Request[]; audit:{at:number; owner:string; action:string; id:string}[]};
function reject(status:number,message:string):never {throw new GatewayError(status,"personal",message);}
function field(value:unknown,max:number){
  if(typeof value!=="string" || containsSensitiveText(value) || !value.trim() || value.length>max || /[\x00-\x09\x0b-\x1f]|(?:^|\n)\s*(?:##|---)|(?:staff_|agw_|igm_|enr_|sk-|bearer\s+)[\w-]{8,}|(?:密码|密钥|api.key|token)\s*[:=：]/i.test(value))
    reject(400,"请提交简短纯文本，不含凭据、控制符或工单分节。");
  return value.trim();
}

/** Public traffic never reaches the console, executor routes or project credentials. */
export class Personal {
  private readonly file:string;
  private readonly http=createServer({requestTimeout:10000,headersTimeout:8000,maxHeaderSize:8192},(req,res)=>{
    const finish=(status:number,data:unknown)=>{
      res.writeHead(status,{"content-type":"application/json; charset=utf-8"});
      res.end(JSON.stringify(data));
    };
    res.setHeader("Cache-Control","no-store");
    res.setHeader("Referrer-Policy","no-referrer");
    res.setHeader("X-Content-Type-Options","nosniff");
    if(req.method==="GET" && req.url==="/personal/"){
      const nonce=random();
      res.writeHead(200,{"content-type":"text/html; charset=utf-8",
        "content-security-policy":"default-src 'none'; script-src 'nonce-"+nonce+"'; style-src 'nonce-"+nonce+"'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"});
      res.end(portal(nonce));return;
    }
    if(req.method!=="POST" || req.url!=="/personal/api") return finish(404,{});
    if(req.headers.origin!==origin || req.headers["content-type"]!=="application/json" || req.headers["x-opc"]!=="1")
      return finish(403,{});
    const key=req.headers.cookie?.match(/(?:^|;\s*)opc_personal=([\w-]{32})(?:;|$)/)?.[1]??"";
    if(this.limited(key)) return finish(429,{error:"请稍后再试"});
    const chunks:Buffer[]=[];let size=0;
    req.on("error",()=>res.destroy());
    req.on("data",(chunk:Buffer)=>{size+=chunk.length;if(size<=16384)chunks.push(chunk);});
    req.on("end",async()=>{
      if(size>16384)return finish(413,{error:"内容过长"});
      try {
        const body=JSON.parse(Buffer.concat(chunks).toString("utf8"));
        if(!body || typeof body!=="object")reject(400,"请求无效");
        const answer=await this.publicAction(body,key,(token)=>{
          res.setHeader("Set-Cookie","opc_personal="+token+"; Path=/personal/; HttpOnly; Secure; SameSite=Strict; Max-Age="+(token?604800:0));
        });
        finish(200,answer);
      } catch(err){
        if(err instanceof GatewayError)finish(err.status,{error:err.messageZh});
        else finish(400,{error:"暂时无法处理，请刷新核对。"});
      }
    });
  });
  /** Only what a paired page says about itself, and only while this service runs. */
  private live=new Map<string,{seen:number;line:string;at:number;working:boolean}>();
  private windows=new Map<string,{at:number;calls:number}>();
  /** Paired assistants each have their own allowance; strangers share one and cannot use it up for them. */
  limited(key:string){
    const now=Date.now(),digest=key?sha256(key):"";
    const known=digest?Object.entries(this.read().accounts).find(([,a])=>a.session===digest&&(a.expires??0)>now)?.[0]:undefined;
    const slot=known??"",w=this.windows.get(slot);
    if(!w||now-w.at>60000){this.windows.set(slot,{at:now,calls:1});return false;}
    return ++w.calls>120;
  }
  constructor(private store:GatewayStore,private dispatcher?:StaffDispatch){
    this.file=join(store.dataDir,"personal-v1.json");
    this.http.on("error",()=>store.log("个人入口监听失败，请检查端口 17369"));
    this.http.maxConnections=32;
  }
  get running(){return this.http.listening;}
  start(port=17369){this.http.listen(port,"127.0.0.1");return this.http;}
  stop(){this.http.close();this.http.closeAllConnections();}
  private read():State {
    return existsSync(this.file)?JSON.parse(readFileSync(this.file,"utf8")):{accounts:{},requests:[],audit:[]};
  }
  profiles(){return Object.entries(directory(this.read())).map(([owner,name])=>({owner,name}))}
  private save(s:State,owner:string,action:string,id=""){
    s.audit.unshift({owner,action,id,at:Date.now()});s.audit.length=Math.min(500,s.audit.length);
    atomicJson(this.file,s);
  }
  async publicAction(body:Record<string,unknown>,key:string,cookie:(v:string)=>void){
    if(this.store.doc.settings.emergencyStop)reject(503,"公司暂时停止外部接入");
    const s=this.read(), now=Date.now(),names=Object.keys(directory(s));
    if(body.action==="pair"){
      const digest=sha256(field(body.code,64));
      const owner=names.find(n=>s.accounts[n]?.code===digest && (s.accounts[n].until??0)>now);
      if(!owner)reject(401,"配对码无效或已过期");
      const token=random();
      s.accounts[owner]={session:sha256(token),expires:now+604800000,seen:now};
      this.save(s,owner,"paired");cookie(token);return {owner};
    }
    const owner=names.find(n=>key && s.accounts[n]?.session===sha256(key) && (s.accounts[n].expires??0)>now);
    if(!owner)reject(401,"请先配对");
    const mine=s.requests.filter(r=>r.owner===owner);
    if(body.action==="logout"){this.live.delete(owner);s.accounts[owner]={};this.save(s,owner,"logout");cookie("");return {};}
    const live={seen:now,line:"",at:0,working:false,...this.live.get(owner)};live.seen=now;this.live.set(owner,live);
    if(body.action==="here")return {};
    if(body.action==="report"){
      if(body.done===true){if(!live.line)reject(409,"还没有报过正在做的事");live.working=false;live.at=now;return {}}
      live.line=cleanLine(body.line,60,"进展");live.at=now;live.working=true;return {line:live.line};
    }
    if(body.action==="list"){
      const tickets=mine.some(r=>r.ticket)?(await this.store.tickets(true)).tickets:[];
      const feed=await this.store.company?.snapshot("personal:"+owner);
      if(this.read().accounts[owner]?.session!==sha256(key))reject(401,"请先配对");
      return {owner,name:directory(s)[owner],...feed,collaborations:this.collaborations("personal:"+owner,feed?.tasks??[]),requests:mine.slice(0,50).map(r=>({...r,status:r.closed?"已退回":r.ticket?
        tickets.find(t=>t.ticketId===r.ticket)?.status??"待核对":"待公司确认"}))};
    }
    if(body.action==="operate"&&this.store.company){
      const feed=await this.store.company.snapshot("personal:"+owner);
      const auth=this.read().accounts[owner];
      if(auth?.session!==sha256(key)||(auth.expires??0)<=Date.now())reject(401,"请先配对");
      return this.operate("personal:"+owner,body,feed.businessRole==="ceo",feed.tasks);
    }
    if(body.action==="review"&&this.store.company){
      const feed=await this.store.company.snapshot("personal:"+owner);
      if(this.read().accounts[owner]?.session!==sha256(key))reject(401,"请先配对");
      return this.store.company.review("personal:"+owner,body,feed.publications.map(s=>s.id));
    }
    if(body.action==="submit"){
      if(body.peer){
        const cards=await this.store.company?.visible("personal:"+owner);
        const peer=cards?.find(c=>c.id===body.peer&&c.id!=="personal:"+owner);
        if(!peer||this.read().accounts[owner]?.session!==sha256(key))reject(403,"没有该协作权限");
        return this.request(owner,body.goal,body.criteria,peer.id);
      }
      const goal=field(body.goal,600),criteria=field(body.criteria,400);
      const prior=mine.find(r=>r.goal===goal && r.criteria===criteria && !r.closed && now-r.at<86400000);
      if(prior)return {id:prior.id};
      if(mine.filter(r=>now-r.at<86400000).length>=20 || s.requests.length>=2000)reject(429,"请求数量达到上限");
      const id="pa-"+[...randomBytes(16)].map(v=>String.fromCharCode(97+v%26)).join("");
      s.requests.unshift({id,owner,goal,criteria,at:now});this.save(s,owner,"submit",id);return {id};
    }
    if(body.action==="result"){
      if(this.store.company){
        const feed=await this.store.company.snapshot("personal:"+owner);
        if(this.read().accounts[owner]?.session!==sha256(key))reject(401,"请先配对");
        return this.operate("personal:"+owner,{...body,operation:"deliver"},feed.businessRole==="ceo",feed.tasks);
      }
      const row=mine.find(r=>r.id===body.id && r.ticket && !r.closed);
      if(!row || row.result)reject(409,"未关联工单或已有成果");
      const value=field(body.result,3000);
      const ticket=await this.store.ticket(row.ticket!);
      if(!ticket || ["done","cancelled","rejected"].includes(ticket.status))reject(409,"工单已关闭或不可用");
      const fresh=this.read(),current=fresh.requests.find(r=>r.id===row.id);
      if(!current || current.result || current.closed || fresh.accounts[owner]?.session!==sha256(key))reject(409,"状态变化，请刷新");
      current.result=value;this.save(fresh,owner,"result",row.id);return {id:row.id};
    }
    return reject(400,"不支持此操作");
  }
  collaborations(viewer:string,tasks:{ticketId:string;status:string}[]){
    const who=(r:Request)=>principal(r.owner);
    return this.read().requests.filter(r=>!r.closed&&r.ticket&&(r.peer===viewer||who(r)===viewer)&&tasks.some(t=>t.ticketId===r.ticket))
      .slice(0,100).map(r=>({id:r.id,peer:r.peer,owner:who(r),ticket:r.ticket,goal:r.goal,criteria:r.criteria,
       status:tasks.find(t=>t.ticketId===r.ticket)?.status,result:r.result,deliveredBy:r.deliveredBy,verdict:r.verdict,goalId:r.goalId}));
  }
  operate(viewer:string,b:Record<string,unknown>,lead:boolean,tasks:{ticketId:string;status:string}[]){
    const s=this.read(),row=s.requests.find(r=>r.id===b.id&&r.ticket&&!r.closed);
    if(!row||!tasks.some(t=>t.ticketId===row.ticket&&["in_progress","review","proposed"].includes(t.status)))reject(409,"工单未确认或已经关闭");
    const initiator=principal(row.owner);
    if(b.operation==="deliver"){
      if((row.peer||initiator)!==viewer||row.result)reject(403,"需由指定协作者交付，且不能重复提交");
      if(this.store.doc.assignments.some(a=>a.ticketId===row.ticket&&!["cancelled","failed","expired"].includes(a.status)))reject(409,"已指派执行器，请通过执行器工单交付");
      row.result=field(b.result,3000);row.deliveredBy=viewer;row.verdict=undefined;row.reviewer=undefined;
    }else if(b.operation==="assess"){
      if(!lead||!row.result||viewer!==initiator||!row.deliveredBy||viewer===row.deliveredBy||row.verdict)reject(403,"发起方可评审他人交付");
      if(b.decision!=="通过"&&b.decision!=="返工")reject(400,"无效意见");
      row.verdict=b.decision;row.reviewer=viewer;
    }else reject(400,"未知操作");
    this.save(s,viewer,String(b.operation),row.id);return {id:row.id};
  }
  participant(who:string,id:string){
    return this.read().requests.some(r=>(r.peer===who||"personal:"+r.owner===who||r.owner===who)&&r.ticket===id&&!r.closed);
  }
  myRequests(owner:string){
    return this.read().requests.filter(r=>r.owner===owner).slice(0,50).map(r=>({id:r.id,ticket:r.ticket,status:r.closed?"returned":r.ticket?"linked":"pending"}));
  }
  request(owner:string,goalText:unknown,criteriaText:unknown,peer:string){
    const s=this.read(),now=Date.now(),goal=field((peer==="公司安排"?"":"申请协作 · "+peer+"\n")+field(goalText,480),600),criteria=field(criteriaText,400);
    const recent=s.requests.filter(r=>r.owner===owner&&now-r.at<86400000);
    const prior=recent.find(r=>r.goal===goal&&r.criteria===criteria&&!r.closed);
    if(prior)return {id:prior.id};
    if(recent.length>=20||s.requests.length>=2000)reject(429,"请求数量达到上限");
    const id="pa-"+[...randomBytes(16)].map(v=>String.fromCharCode(97+v%26)).join("");
    s.requests.unshift({id,owner,peer:peer==="公司安排"?undefined:peer,goal,criteria,at:now});this.save(s,owner,"submit",id);return {id};
  }
  /** Requests only the owner can move on: confirm a new one, or look at what came back. */
  pendingForOwner(closed:(ticket:string)=>boolean){
    const s=this.read(),names=directory(s);
    return s.requests.filter(r=>!r.closed&&(!r.ticket||(!!r.result&&!closed(r.ticket)))).map(r=>({id:r.id,who:principal(r.owner),goal:r.goal,criteria:r.criteria,at:r.at,ticket:r.ticket,
      name:names[r.owner]??this.store.doc.executors?.find(e=>"expert:"+e.id===r.owner)?.name??r.owner,
      state:!r.ticket?"new":r.verdict==="返工"?"rework":"result"}));
  }
  private async describe(){
    try{if(this.dispatcher)return await this.dispatcher.summary()}catch{this.store.log("原生派单状态读取失败")}
    return (_r:Request)=>({phase:"待核对原单",canStart:false});
  }
  async liveConnections(){
    const view=this.connections();
    if(!view.links.length)return view;
    const describe=await this.describe();
    const rows=this.read().requests;
    for(const l of view.links){
      const row=rows.find(r=>r.ticket===l.ticket);
      if(row)l.phase=describe(row).phase;
    }
    return view;
  }
  connections(){
    const s=this.read(),now=Date.now(),live=this.live;
    return {at:new Date(now).toISOString(),running:this.running,
      links:s.requests.filter(r=>r.ticket&&!r.closed).map(r=>({ticket:r.ticket,from:principal(r.owner),to:r.peer??"staff:"+target(r),phase:r.result?"已交付":r.verdict==="返工"?"返工":"已确认"})),
      waiting:s.requests.filter(r=>!r.closed&&!r.ticket).length,
      accounts:Object.entries(directory(s)).map(([owner,name])=>{
        const a=s.accounts[owner];
        return {owner,name,live:live.get(owner)??null,paired:!!a?.session&&(a.expires??0)>now,expires:a?.expires,pending:!!a?.code&&(a.until??0)>now};
      })};
  }
  async admin(action:string,input:Record<string,unknown>){
    const s=this.read(),now=Date.now();
    if(action==="dispatch"){
      const row=s.requests.find(r=>r.id===input.id&&r.owner===input.owner);
      const actor=String(input.actor);
      if(!this.dispatcher||!row||!actor.startsWith("owner:"))reject(403,"仅限公司所有者");
      return this.dispatcher.run(row,actor.slice(6),input,value=>{
        const fresh=this.read(),current=fresh.requests.find(x=>x.id===row.id);
        if(!current||current.closed||current.result||current.ticket!==row.ticket||current.peer!==row.peer)reject(409,"申请已变化");
        current.attempt=value;this.save(fresh,actor,"dispatch:"+value,row.id);
      });
    }
    if(action==="list"){
      const describe=await this.describe();
      return {running:this.http.listening,accounts:Object.entries(directory(s)).map(([owner,name])=>{
      const a=s.accounts[owner];return {owner,name,paired:(a?.expires??0)>now,expires:a?.expires,pending:(a?.until??0)>now};
    }),requests:s.requests.slice(0,100).map(r=>({...r,...(r.ticket?describe(r):{})})),audit:s.audit.slice(0,20)};
    }
    if(action==="add"){
      const name=field(input.name,40).normalize("NFKC").replace(/ +/g," ");
      if(!/^[\p{L}\p{N}][\p{L}\p{N} ._·-]{0,39}$/u.test(name))reject(400,"名称限 1 至 40 个字，可用文字、数字、空格、点、下划线和短横线");
      const key=name.toLowerCase();
      if(Object.values(directory(s)).some(n=>n.toLowerCase()===key)||
        this.store.doc.executors?.some(e=>e.status!=="revoked"&&e.name.toLowerCase()===key)||
        ["ceo","董事长","管理员","admin","codex","workbuddy"].includes(key))reject(409,"名称已存在或保留，请使用现有身份或换一个名称");
      const owner="pa_"+randomBytes(10).toString("hex");
      s.profiles={...s.profiles,[owner]:name};
      this.save(s,String(input.actor??"owner"),"add",owner);
      return {owner,name};
    }
    const owner=String(input.owner);
    if((action==="invite"||action==="revoke")&&!Object.hasOwn(directory(s),owner))reject(400,"未知身份");
    if(action==="revoke"){s.accounts[owner]={};this.save(s,owner,"revoke");return {};}
    if(action==="invite"){
      const code=random();
      s.accounts[owner]={...s.accounts[owner],code:sha256(code),until:now+600000};
      this.save(s,owner,"invite");return {code};
    }
    if(action==="goal"||action==="return"){
      const item=s.requests.find(r=>r.id===input.id&&r.owner===owner&&!r.closed&&r.ticket);
      if(!item)reject(409,"需先确认建单");
      if(action==="return"){
        if(!item.result||item.verdict!=="返工")reject(409,"没有待处理的返工意见");
        const ticket=(await this.store.tickets(true)).tickets.find(t=>t.ticketId===item.ticket);
        const next=this.read(),row=next.requests.find(r=>r.id===item.id);
        if(!ticket||["done","rejected"].includes(ticket.status)||!row||row.verdict!=="返工"||row.result!==item.result)reject(409,"状态已变化");
        row.result=undefined;this.save(next,owner,"rework",row.id);return {};
      }
      const actor="company:"+item.id;
      if(item.goalId)return {goalId:item.goalId};
      const goal=this.store.doc.businessGoals.find(g=>g.createdBy===actor)??await this.store.createBusinessGoal({
        title:item.goal.split("\n").at(-1)!.slice(0,140),objective:item.goal,successMeasure:item.criteria,budgetLimit:0,currency:"CNY",projectId:null,actor
      },"");
      const next=this.read(),row=next.requests.find(r=>r.id===item.id);
      if(!row)reject(409,"状态变化");row.goalId=goal.id;this.save(next,owner,"goal",row.id);return {goalId:goal.id};
    }
    const row=s.requests.find(r=>r.id===input.id && r.owner===owner && !r.ticket && !r.closed);
    if(!row)reject(409,"请求已处理");
    if(action==="link"){
      const ticket=(await this.store.tickets(true)).tickets.find(t=>t.ticketId===input.ticket);
      if(!ticket || !ticket.ticketId.endsWith("-"+row.id) || ticket.goal.trim()!==row.goal || ticket.acceptance.trim()!==row.criteria)
        reject(409,"请核对原生工单和请求编号");
      const fresh=this.read(),current=fresh.requests.find(r=>r.id===row.id);
      if(!current || current.closed || current.ticket)reject(409,"已处理");
      current.ticket=ticket.ticketId;this.save(fresh,owner,"linked",row.id);return {};
    }
    if((row.locked??0)>now)reject(409,"正在建单，请稍后刷新");
    if(action==="reject"){row.closed=true;this.save(s,owner,"reject",row.id);return {};}
    if(action==="reserve"){row.locked=now+60000;this.save(s,owner,"reserve",row.id);return {};}
    return reject(400,"不支持此操作");
  }
}
