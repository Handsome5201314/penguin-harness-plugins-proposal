export function portal(nonce:string){return `<!doctype html>
<html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>个人智能体 · AI 新青年 OPC</title>
<style nonce="${nonce}">
*{box-sizing:border-box}body{font:16px/1.65 system-ui,sans-serif;background:#f4f6f5;color:#16342d;margin:0}
main{max-width:700px;margin:6vh auto;padding:20px}strong{color:#086c56}h1{font-size:30px;margin:8px 0 20px}
form,article{background:white;border:1px solid #dce4df;border-radius:14px;padding:22px;margin-bottom:16px;overflow-wrap:anywhere}
input,textarea,button{font:inherit;padding:10px 14px;border:1px solid #bccfc6;border-radius:8px}input,textarea{display:block;width:100%;margin:5px 0 16px}
button{cursor:pointer;background:#086c56;color:white;border:0;margin-right:10px}button:disabled{opacity:.55}
p,small{color:#48615a}#msg{color:#944310}h2{font-size:19px}article p{white-space:pre-wrap}
</style><main><strong>AI 新青年 OPC　/　个人智能体</strong><h1 id="title">连接公司</h1>
<p role="status" id="msg"></p>
<form id="pair"><label>一次性配对码<input type="password" required autocomplete="off" maxlength="64" id="code"></label>
<button>配对</button><p>请从本机的公司总控台获取配对码。仅在自己的浏览器中输入，10 分钟内有效。</p></form>
<section id="home" hidden><form id="doing"><label>我正在为公司做什么？<input id="line" maxlength="60" required placeholder="例如 整理示例产品的竞品清单"></label>
<button>报告进展</button><button type="button" id="finished">做完了</button><p>智能体请注意：开始、有进展和做完公司的事时，各在这里报告一次。数字办公室会显示这一句。只写公司业务，不写聊天内容和个人信息。</p></form><form id="submit"><label>公司卡 · 申请协作 <select id="peer"></select></label><p>公司确认后建单。这里只显示已授权的协作对象。</p><label>需要公司完成什么？<textarea id="goal" rows="3" maxlength="600" required></textarea></label>
<label>验收标准<textarea id="criteria" rows="2" maxlength="400" required></textarea></label>
<button>提交给公司确认</button><p>只填写脱敏业务信息。确认后才能建单，不会自动调用模型。</p></form>
<button id="refresh">刷新进度</button><button id="logout">解除配对</button>
<h2>我的请求</h2><div id="items"></div></section></main>
<script nonce="${nonce}">
const el=id=>document.getElementById(id);
async function call(action,data={}){
 const r=await fetch('/personal/api',{method:'POST',redirect:'error',headers:{'Content-Type':'application/json','X-OPC':'1'},body:JSON.stringify({action,...data})});
 if(r.status===401){el('home').hidden=true;el('pair').hidden=false;el('items').replaceChildren();el('title').textContent='连接公司'}
 const json=await r.json();if(!r.ok)throw Error(json.error||'请求失败');return json
}
function add(root,type,text){const n=document.createElement(type);n.textContent=text;root.append(n);return n}
async function refresh(){
 const d=await call('list');el('home').hidden=false;el('pair').hidden=true;el('title').textContent=d.name+' · 公司协作';
 const select=el('peer');select.replaceChildren();add(select,'option','由公司安排').value='';
 for(const c of (d.cards||[]))if(c.id!=='personal:'+d.owner)add(select,'option',c.name+' · '+c.skills+' · '+c.kind).value=c.id;
 const items=el('items');items.replaceChildren();
 const book=add(items,'details','');add(book,'summary',(d.fullDirectory?'完整公司通讯录':'授权通讯录')+' · '+(d.cards||[]).length+' 人');
 for(const c of d.cards||[])add(book,'p',c.name+' · '+c.kind+' · '+c.skills);
 add(items,'p','CEO 业务权限 · 目标、项目、进度和协作。建单与最终验收由公司确认。');
 const ops=add(items,'details','');add(ops,'summary','公司目标、项目与工单进度');
 for(const g of d.goals||[])add(ops,'p',g.title+' · '+g.status);
 for(const r of d.collaborations||[]){
   const me='personal:'+d.owner;
   if(!r.peer)continue;
   const box=add(items,'article','');add(box,'strong',(r.peer===me?'待我协作':'我发起的协作')+' · '+r.status);
   add(box,'p',r.goal);add(box,'p',r.criteria);add(box,'small',r.ticket);
   if(r.result)add(box,'p',r.result);
   if(r.verdict)add(box,'p','评审意见 '+r.verdict);
   if(['done','cancelled','rejected'].includes(r.status))continue;
   if(!r.result&&r.peer===me){
     const t=add(box,'textarea','');t.placeholder='填写脱敏成果';t.maxLength=3000;
     add(box,'button','提交交付').onclick=()=>run(async()=>{await call('operate',{id:r.id,operation:'deliver',result:t.value});await refresh()})
   }else if(r.owner===me&&r.result&&!r.verdict&&r.deliveredBy!==me){
     for(const decision of ['通过','返工'])add(box,'button','建议'+decision).onclick=()=>run(async()=>{await call('operate',{id:r.id,operation:'assess',decision});await refresh()})
   }
 }
 for(const s of d.publications||[]){
 const box=add(items,'article','');add(box,'strong',({project:'项目目标',brief:'任务简报',result:'验收成果',lesson:'审核经验',review:'专项评审'})[s.type]+' · '+s.ref);add(box,'p',s.summary);
 if(s.type==='review'&&!s.decision)for(const decision of ['通过','返工'])add(box,'button','建议'+decision).onclick=()=>run(async()=>{await call('review',{reviewId:s.id,decision});await refresh()});
 if(s.decision)add(box,'small','评审意见 '+s.decision)
 }
 for(const task of d.tasks||[])add(ops,'p',task.ticketId+' · '+(task.title||'')+' · '+task.status);
 for(const p of d.projects||[])add(ops,'p',(p.name||p.id)+' · '+p.status+' · '+p.members.map(id=>d.cards.find(c=>c.id===id)?.name).join('、'));
 if(!d.requests.length)add(items,'p','暂无请求');
 for(const r of d.requests){if(r.peer&&r.ticket)continue;
 const box=add(items,'article','');add(box,'strong',r.status);add(box,'p',r.goal);add(box,'p','验收标准　'+r.criteria);add(box,'small',r.ticket||r.id);
 if(r.result)add(box,'p','已回传，待公司核对　'+r.result);
 else if(r.ticket&&!['done','cancelled','rejected'].includes(r.status)){
 const t=add(box,'textarea','');t.placeholder='脱敏成果摘要（仅一次）';t.maxLength=3000;
 add(box,'button','回传成果').onclick=()=>run(async()=>{await call('result',{id:r.id,result:t.value});await refresh()})
 }}
}
async function run(fn){el('msg').textContent='';try{await fn()}catch(e){el('msg').textContent=e.message}}
el('pair').onsubmit=e=>{e.preventDefault();run(async()=>{const code=el('code').value;el('code').value='';await call('pair',{code});await refresh()})};
el('submit').onsubmit=e=>{e.preventDefault();run(async()=>{const d=await call('submit',{peer:el('peer').value,goal:el('goal').value,criteria:el('criteria').value});el('submit').reset();await refresh();el('msg').textContent='已登记 '+d.id})};
el('doing').onsubmit=e=>{e.preventDefault();run(async()=>{const d=await call('report',{line:el('line').value});el('msg').textContent='办公室已显示 '+d.line})};
el('finished').onclick=()=>run(async()=>{await call('report',{done:true});el('line').value='';el('msg').textContent='已报告做完'});
setInterval(()=>{if(!el('home').hidden)call('here').catch(()=>{})},60000);
el('refresh').onclick=()=>run(refresh);el('logout').onclick=()=>run(async()=>{await call('logout');location.reload()});
run(refresh);
</script></html>`;}
