import {useState,useEffect} from "react";
import {apiGet} from "./api.js";
import {isDoubao} from "./organization.js";
import type {ExecutorView} from "./types.js";
type Account={owner:string;name:string;paired:boolean;pending:boolean;expires?:number};
type Snapshot={links:import("./flow.js").Handoff[];accounts:Account[];running:boolean;waiting:number;at:string};
export function useConnections(){
 const [data,setData]=useState<Snapshot>(),[failed,setFailed]=useState(false);
 useEffect(()=>{
  let seq=0;
  const load=async()=>{
    if(document.hidden)return;
    const n=++seq;
    try{
      const next=await apiGet<Snapshot>("/connections");
      if(n===seq){setData(next);setFailed(false)}
    }catch{if(n===seq)setFailed(true)}
  };
  void load();const timer=setInterval(load,5000);
  document.addEventListener("visibilitychange",load);window.addEventListener("focus",load);
  window.addEventListener("gateway:changed",load);
  return ()=>{seq++;clearInterval(timer);document.removeEventListener("visibilitychange",load);window.removeEventListener("focus",load);window.removeEventListener("gateway:changed",load)};
 },[]);
 return {data,failed};
}
export type Connections=ReturnType<typeof useConnections>;
export function Network({connections,executors,pair,inspect,stopped,stale}:{connections:Connections;executors:ExecutorView[];pair:()=>void;inspect:(id:string)=>void;stopped:boolean;stale:boolean}){
 const {data,failed}=connections;
 const total=data?.accounts.filter(a=>a.paired).length;
 return <section className="net" aria-label="外聘专家接入状态">
 <div className="net-head"><h2>外聘专家</h2><span>{executors.filter(e=>e.online).length} 心跳在线　·　{total??"—"} 已配对</span>
 <small role="status">{stale||failed?"同步中断 · 显示上次记录":stopped?"已紧急停用":data?"同步于 "+new Date(data.at).toLocaleTimeString("zh-CN",{hour12:false}):"同步中"}</small></div>
 <div className="net-grid">
 {executors.map(e=>{
  const name=e.kind==="codex"?"Codex":e.kind==="workbuddy"?"WorkBuddy":isDoubao(e)?"豆包 API":e.name;
  const online=e.online&&e.status==="active"&&!stopped;
  return <button type="button" className="net-item" key={e.id} onClick={()=>inspect(e.id)}>
    <i data-brand={e.kind}>{e.kind==="codex"?">_":name[0]}</i><span><b>{name}</b>
    <small data-tone={online?"live":"off"}>{stopped?"暂停":e.status!=="active"?"未启用":online?e.current?"执行中":"心跳在线":"心跳离线"}</small></span>
  </button>})}
 {data?.accounts.map(a=><button type="button" key={a.owner} className="net-item" onClick={pair}
  title={a.paired&&a.expires?"配对到期 "+new Date(a.expires).toLocaleString():"打开配对管理"}>
  <i data-brand={a.owner}>{a.name.slice(0,1)}</i><span><b>{a.name}</b>
  <small data-tone={a.paired?"paired":"off"}>{a.paired?"已配对":a.pending?"等待配对":"未配对"}{!data.running?" · 入口离线":""}</small></span></button>)}
 </div>
 <footer><span>执行器按心跳判定在线，个人助手通过浏览器配对。</span><button type="button" onClick={pair}>{data?.waiting?data.waiting+" 项待确认 · ":""}协作申请与配对 →</button></footer>
 </section>
}
