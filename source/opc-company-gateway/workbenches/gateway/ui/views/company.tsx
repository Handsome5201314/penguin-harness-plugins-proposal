import {useEffect,useState} from "react";
import {Button} from "@prismshadow/penguin-ui";
import {Panel} from "../components.js";
import {apiGet,apiSend} from "../api.js";
type Card={directory:boolean;id:string;name:string;role:string;manager:string;kind:string;until?:number;skills:string;reported:number;cost:number;minutes:number;completed:number;redo:number;accepted:number;reworks:number};
type Data={shares:{id:string;type:string;ref:string;viewer:string;summary:string;until:number;decision?:string}[];cards:Card[];grants:{id:string;viewer:string;peer:string;scope:string;ref:string;until:number}[];audit:{by:string;at:number;action:string;subject:string}[]};
const labels:Record<string,string>={publish:"发布",withdraw:"收回",skills:"专业能力",review:"专项评审",brief:"任务简报",result:"已验收成果",lesson:"审核经验",ticket:"共同工单",project:"共同项目",exception:"临时特批",issue:"签发",disable:"停用",grant:"授权",revoke:"撤销"};
export function CompanyView({network}:{network:import("react").ReactNode}){
 const [data,setData]=useState<Data>(),[viewer,setViewer]=useState(""),[peer,setPeer]=useState(""),[scope,setScope]=useState("ticket"),[ref,setRef]=useState(""),[hours,setHours]=useState(24);
 const [type,setType]=useState("brief"),[summary,setSummary]=useState(""),[resource,setResource]=useState(""),[skills,setSkills]=useState("");
 const [msg,setMsg]=useState(""),[key,setKey]=useState(""),[busy,setBusy]=useState(false);
 const load=()=>apiGet<Data>("/company").then(setData);
 useEffect(()=>{
   let live=true;
   const sync=()=>{if(live&&!document.hidden)void load().catch(()=>{if(live)setMsg("同步失败，请刷新")})};
   sync();const timer=setInterval(sync,6000);document.addEventListener("visibilitychange",sync);
   return ()=>{live=false;clearInterval(timer);document.removeEventListener("visibilitychange",sync)};
 },[]);
 async function act(action:string,body:object){
   setBusy(true);setMsg("");setKey("");
   try{const res=await apiSend<{token?:string}>("/company/"+action,body);setKey(res.token||"");setMsg(labels[action]+"已完成");await load()}
   catch(e){setMsg(String(e))}finally{setBusy(false)}
 }
 const cards=data?.cards??[],name=(id:string)=>cards.find(c=>c.id===id)?.name||id;
 const options=cards.map(c=><option key={c.id} value={c.id}>{c.name} · {c.role} · {c.id}</option>);
 return <div className="agw-view">
 <header className="agw-view-head"><div><h1 className="agw-view-title">公司卡与授权</h1>
 <p className="agw-view-sub">AI 新青年 OPC · 公司服务　/　管理视图。CEO、WorkBuddy、Codex、已配对的个人智能体拥有相同的公司卡业务权限，包括完整通讯录、目标、项目进度和协作。其他成员按汇报关系与授权查看。</p></div>
 <Button disabled={busy} onClick={()=>void load().catch(e=>setMsg(String(e)))}>刷新</Button></header>
 {network}
 <Panel title="开放一张公司卡">
 <p>给通讯录范围有限的成员开放指定联系人。公司卡只显示名称、岗位、已审核能力和协作编号。授权单向生效，不开放对话、文件、工单内容或调度权。协作请求在「协作申请与配对」中确认。</p>
 <div className="agw-card-line">
 <select aria-label="查看人" value={viewer} onChange={e=>{setViewer(e.target.value);setSkills(cards.find(c=>c.id===e.target.value)?.skills||"");setSummary("");setResource("");setKey("")}}><option value="">选择查看人</option>{options}</select>
 <span>可查看</span><select aria-label="公司卡" value={peer} onChange={e=>setPeer(e.target.value)}><option value="">选择公司卡</option>{options}</select>
 <select aria-label="范围" value={scope} onChange={e=>setScope(e.target.value)}>{["ticket","project","exception"].map(k=><option key={k} value={k}>{labels[k]}</option>)}</select>
 {scope!=="exception"&&<input placeholder={scope==="ticket"?"原生工单 ID":"项目中心项目 ID"} value={ref} onChange={e=>setRef(e.target.value)}/>}
 <label>有效期 <input style={{width:72}} type="number" min={1} max={720} value={hours} onChange={e=>setHours(Number(e.target.value))}/> 小时</label>
 <Button variant="primary" disabled={busy||!viewer||!peer||viewer===peer||(scope!=="exception"&&!ref.trim())} onClick={()=>void act("grant",{viewer,peer,scope,ref,hours})}>授权查看</Button></div>
 <p>{scope==="exception"?"临时特批不要求共同任务，到期自动失效。":"仅双方均有相关在办工单时可见，完结或退出后自动收回。"}</p>
 {msg&&<p role="status">{msg}</p>}
 {key&&<div><p>仅显示一次。通过受控渠道交给该员工，有效期按上方设置。</p><input type="password" value={key} readOnly onFocus={e=>e.currentTarget.select()}/><Button variant="primary" onClick={()=>void navigator.clipboard.writeText(key).then(()=>setKey("")).catch(()=>setMsg("请手动复制"))}>复制并隐藏</Button><Button onClick={()=>setKey("")}>隐藏</Button></div>}
 {data?.grants.length===0&&<p>暂无额外授权</p>}
 {data?.grants.map(g=><div key={g.id} className="agw-card-line"><strong>{name(g.viewer)} → {name(g.peer)}</strong><span>{labels[g.scope]} {g.ref} · {new Date(g.until).toLocaleString()} {g.until<Date.now()?"已过期":"到期"}</span><Button disabled={busy} variant="secondary" onClick={()=>void act("revoke",{id:g.id})}>撤销</Button></div>)}
 </Panel>
 <Panel title="项目邀请与成果授权">
 <p>接收人和有效期沿用上方设置。选择查看人后可登记其专业能力，或向其发布一份脱敏摘要。项目邀请只共享参与状态和摘要，工单原文、附件、私人资料不随授权开放。</p>
 <div className="agw-card-line"><strong>{viewer?name(viewer):"请先选择查看人"} · {hours} 小时</strong>
 <input placeholder="专业能力，例如前端开发、测试" maxLength={100} value={skills} onChange={e=>setSkills(e.target.value)}/>
 <Button disabled={busy||!viewer} onClick={()=>void act("skills",{viewer,skills})}>保存能力</Button></div>
 <div className="agw-card-line"><select value={type} aria-label="资料类型" onChange={e=>setType(e.target.value)}>
 {["project","brief","result","review","lesson"].map(k=><option key={k} value={k}>{k==="project"?"项目邀请":labels[k]}</option>)}</select>
 <input placeholder={type==="project"?"项目中心项目 ID":"原生工单 ID"} value={resource} onChange={e=>setResource(e.target.value)}/></div>
 <textarea rows={3} style={{width:"100%"}} placeholder="只填写可交给该接收人的脱敏目标、材料、成果或经验。禁止凭据与私聊。" maxLength={800} value={summary} onChange={e=>setSummary(e.target.value)}/>
 <div className="agw-card-line"><Button variant="primary" disabled={busy||!viewer||!summary.trim()||!resource.trim()} onClick={()=>{if(window.confirm("确认向 "+name(viewer)+" 开放该摘要 "+hours+" 小时？"))void act("publish",{viewer,type,summary,ref:resource,hours})}}>审核并授权</Button>
 <span>成果与经验限已完成工单。专项评审限待验收工单，最终验收仍走公司流程。</span></div>
 {data?.shares.slice().reverse().map(s=><div className="agw-card-line" key={s.id}><strong>{name(s.viewer)}</strong><span>{s.type==="project"?"项目邀请":labels[s.type]} · {s.ref} · {s.summary} {s.decision?" · 建议"+s.decision:""}</span>
 {s.until>Date.now()?<Button variant="secondary" disabled={busy} onClick={()=>void act("withdraw",{id:s.id})}>收回</Button>:<span>已失效</span>}</div>)}
 </Panel>
 {["内部员工","外聘专家"].map(kind=><Panel title={kind} key={kind}>{cards.filter(c=>c.kind===kind).map(c=><div key={c.id} className="agw-card-line" style={{paddingBlock:10,borderBottom:"1px solid #8883",flexWrap:"wrap"}}>
 <strong>{c.name}</strong><span>{c.directory?"CEO 业务权限 · ":"按授权查看 · "}{c.skills&&c.skills+" · "}{c.role===c.name?"":c.role} {c.manager?" · 汇报给 "+name(c.manager):""}</span>
 {kind==="内部员工"?<><span>{(c.until??0)>Date.now()?"已授权":"未授权"}</span><Button disabled={busy} variant="secondary" onClick={()=>{if(window.confirm("为 "+c.name+" 签发 "+hours+" 小时的公司卡凭证？旧凭证将立即失效。"))void act("issue",{viewer:c.id,hours})}}>签发凭证</Button>{c.until&&<Button disabled={busy} variant="secondary" onClick={()=>void act("disable",{viewer:c.id})}>停用</Button>}</>:<span>{c.id.startsWith("personal:")?"独立配对 · 仅提交请求":"已验收 "+c.accepted+" · 返工 "+c.reworks+" 次"+(c.completed?" · 返工率 "+Math.round(c.redo/c.completed*100)+"%":"")+(c.reported?" · 已报 "+c.minutes.toFixed(1)+" 分钟 / $"+c.cost.toFixed(3):" · 暂无用量")}</span>}</div>)}</Panel>)}
 <Panel title="最近授权记录">{data?.audit.map((a,i)=><p key={i}>{new Date(a.at).toLocaleString()} · {labels[a.action]} · {a.subject} · {a.by}</p>)}</Panel></div>
}
