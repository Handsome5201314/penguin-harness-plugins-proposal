import { $, el, icon, ib, morph, toast, copy, sheet, sure, menu, closeAll, onClosed, input, row, sw, group, seg, empty, search, say, show } from "./ui.js";
import { planTab, editPlan } from "./views.js";

export const S = { user: null, projects: [], site: "", st: null, pid: null, tab: "feed", folder: null, feed: "all", tasks: "all", taskq: "", assetq: "", draft: {}, box: "资料", invite: {} };
export async function call(method, path, body) {
  let r;
  try { r = await fetch("/api" + path, { method, headers: method === "GET" ? {} : { "x-collab": "1", "content-type": "application/json" }, body: method === "GET" ? undefined : JSON.stringify(body ?? {}) }); }
  catch { throw new Error("连不上服务，请检查网络"); }
  const x = await r.json().catch(() => ({}));
  if (r.status === 401 && S.user && path !== "/login") { S.user = null; go("/"); }
  if (!r.ok) throw new Error(x.error || "没有成功，请再试一次");
  return x;
}
export const P = (path = "") => `/p/${S.pid}${path}`;
/** 做一件事：出错提示，成功后刷新。返回是否成功。 */
export async function act(fn, ok) {
  try { await fn(); if (S.pid) await load(); if (ok) toast(ok); return true; }
  catch (e) { toast(e.message); return false; }
}
onClosed(() => { if (S.st) load().catch(() => {}); });
export const person = (id) => { const x = S.st.people.find((p) => p.id === id) ?? S.st.past.find((p) => p.id === id); return x ? x.name : "已离开的成员"; };
export const active = () => S.st.people.filter((p) => p.status === "active");
export const isAdmin = () => S.st.role !== "member";
export const live = () => !S.st.project.archived;
export const face = (id, name, cls = "") => el("span", { class: `face c${id % 8} ${cls}`, "aria-hidden": "true" }, [...(name ?? person(id))][0]);
export const aiTag = (n) => el("span", { class: "ai" }, icon("ai"), n);
export function ago(t) {
  const s = Date.now() / 1000 - t, d = new Date(t * 1000);
  return s < 60 ? "刚刚" : s < 3600 ? `${Math.floor(s / 60)} 分钟前` : s < 86400 ? `${Math.floor(s / 3600)} 小时前` : s < 7 * 86400 ? `${Math.floor(s / 86400)} 天前` : `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`;
}
const size = (n) => n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : n < 1073741824 ? `${(n / 1048576).toFixed(1)} MB` : `${(n / 1073741824).toFixed(2)} GB`;
const pw = (name, isNew) => input(name, { type: "password", autocomplete: isNew ? "new-password" : "current-password", ...(isNew ? { minlength: "8", placeholder: "至少 8 位" } : { placeholder: "必填" }) });

/* ---- 页面切换 */
export function go(path) { history.pushState(null, "", path); route(); }
const to = (path) => (e) => { if (e.metaKey || e.ctrlKey) return; e.preventDefault(); go(path); };
addEventListener("popstate", () => route());
const TABS = [["feed", "动态"], ["plan", "计划"], ["task", "任务"], ["file", "文件"], ["conf", "成员与 AI"]];
async function route() {
  closeAll();
  const [, kind, a, b] = location.pathname.split("/"), same = kind === "p" && S.st && S.pid === Number(a);
  if (same && TABS.some(([k]) => k === b)) { S.tab = b; draw(); return; }
  S.st = null; S.pid = null;
  try {
    const me = await call("GET", "/me");
    S.user = me.user; S.projects = me.projects ?? []; S.site = me.site ?? "";
    if (kind === "reset") return gate("重设密码", [["新密码", pw("password", true)]], "保存并登录", async (f) => { await call("POST", "/reset", { token: a, ...f }); go("/"); });
    if (kind === "join") return await joinPage(a);
    if (!S.user) return me.setup
      ? gate("建立管理员", [["称呼", input("name", { maxlength: "20", autocomplete: "username", placeholder: "大家怎么叫你" })], ["密码", pw("password", true)]], "开始使用", async (f) => { await call("POST", "/setup", f); await route(); }, "第一次打开，先给自己建一个管理员账号。只能在这台公司电脑上建。")
      : loginPage();
    if (kind === "p" && /^\d+$/.test(a)) { S.pid = Number(a); S.tab = TABS.some(([k]) => k === b) ? b : "feed"; await load(); return scrollTo(0, 0); }
    home();
  } catch (e) { S.pid = null; gate("打不开", [], "回到首页", async () => go("/"), e.message); }
}
/** 登录、加入这类只有一张卡片的页面。 */
function gate(title, fields, button, send, intro, more) {
  document.title = title + " · 协作项目";
  const err = el("p", { class: "err", role: "alert" }), b = el("button", { class: "big" }, button);
  $("#app").replaceChildren(el("main", { class: "gate" }, el("img", { src: "/a/icon.svg", alt: "" }), el("h1", {}, title), intro ? el("p", { class: "dim" }, intro) : "",
    el("form", { onsubmit: async (e) => { e.preventDefault(); b.disabled = true; err.textContent = ""; try { await send(Object.fromEntries(new FormData(e.target))); } catch (x) { err.textContent = x.message; } b.disabled = false; } }, fields.length ? group(fields.map(([n, i]) => row(n, i))) : "", err, b), more));
  $("#app input")?.focus();
}
const loginFields = () => [["称呼", input("name", { autocomplete: "username", placeholder: "你的称呼" })], ["密码", pw("password")]];
const loginPage = () => gate("登录", loginFields(), "登录", async (f) => { await call("POST", "/login", f); await route(); }, "还没有账号？请项目负责人发一个邀请链接给你。忘了密码也找对方重设。");
async function joinPage(token) {
  const i = await call("POST", "/invite", { token }), title = `加入「${i.project}」`;
  const wait = () => gate("已申请加入", [], "看看好了没有", async () => { const me = await call("GET", "/me"); const p = me.projects?.find((x) => x.name === i.project && x.status === "active"); if (!p) throw new Error("还没有同意，可以在微信里提醒一下对方"); go(`/p/${p.id}`); }, `等 ${i.by} 同意后就能进来。这个页面可以先关掉，之后用刚才的称呼和密码登录。`);
  const done = (r) => r.status === "active" ? go(`/p/${r.project}`) : wait();
  if (S.user) return gate(title, [], `以「${S.user.name}」加入`, async () => done(await call("POST", "/join", { token })), `${i.by} 邀请你一起做这个项目。`);
  const fresh = () => gate(title, [["称呼", input("name", { maxlength: "20", autocomplete: "username", placeholder: "项目里的人都看得到" })], ["密码", pw("password", true)]], "申请加入", async (f) => done(await call("POST", "/join", { token, ...f })), `${i.by} 邀请你一起做这个项目。下次用称呼和密码登录。`, el("button", { class: "plain", onclick: old }, "我有账号，直接登录"));
  const old = () => gate(title, loginFields(), "登录", async (f) => { await call("POST", "/login", f); await route(); }, "先登录，再加入。", el("button", { class: "plain", onclick: fresh }, "我是第一次来"));
  fresh();
}
function meMenu(e) {
  menu(e.currentTarget, [S.user.name, { text: "修改密码", icon: "lock", run: () => sheet("修改密码", group(row("原密码", pw("old")), row("新密码", pw("password", true), "别的设备要重新登录")), { run: async (f) => { await call("POST", "/password", f); toast("密码已修改"); } }) },
    { text: "退出登录", icon: "out", run: async () => { await call("POST", "/logout").catch(() => {}); go("/"); } }]);
}

/* ---- 框架：电脑上是左侧边栏，手机上是底部标签 */
function frame(title, acts, content) {
  const { st } = S, waiting = st && isAdmin() ? st.people.filter((p) => p.status === "pending").length : 0, badge = (k) => k === "conf" && waiting ? el("i", { class: "dot", "aria-label": `${waiting} 人等你同意` }, waiting) : "";
  const tab = (name) => ([k, n]) => el("a", { href: `/p/${S.pid}/${k}`, "aria-current": S.tab === k ? "page" : undefined, style: S.tab === k ? { viewTransitionName: name } : undefined, onclick: (e) => { if (e.metaKey || e.ctrlKey) return; e.preventDefault(); if (S.tab === k) return scrollTo({ top: 0, behavior: "smooth" }); history.pushState(null, "", `/p/${S.pid}/${k}`); morph(() => { S.tab = k; draw(); scrollTo(0, 0); }); } }, icon(k), el("span", {}, name === "tabnow" && k === "conf" ? "成员" : n), badge(k));
  $("#app").replaceChildren(el("div", { class: "app" + (st ? " proj" : "") },
    el("aside", { class: "side" }, el("div", { class: "brand" }, el("img", { src: "/a/icon.svg", alt: "" }), "协作项目"),
      st ? el("nav", { "aria-label": "项目内容" }, el("h2", {}, st.project.name), TABS.map(tab("sidenow"))) : "",
      el("nav", { "aria-label": "项目" }, st ? el("h2", {}, "项目") : "", el("a", { href: "/", "aria-current": st ? undefined : "page", onclick: to("/") }, icon("home"), el("span", {}, "所有项目")),
        S.projects.filter((p) => p.status === "active" && !p.archived && p.id !== S.pid).slice(0, 8).map((p) => el("a", { href: `/p/${p.id}`, onclick: to(`/p/${p.id}`) }, tile(p), el("span", {}, p.name)))),
      el("button", { class: "me", onclick: meMenu }, face(S.user.id, S.user.name), el("span", {}, S.user.name), icon("more"))),
    el("main", { class: "main" }, el("header", { class: "top" }, el("div", {}, st ? el("a", { class: "back", href: "/", onclick: to("/") }, icon("back"), "项目") : ""), el("b", {}, st ? st.project.name : title), el("div", { class: "acts" }, acts, st ? "" : el("button", { class: "mine", "aria-label": "我的账号", onclick: meMenu }, face(S.user.id, S.user.name)))),
      el("h1", {}, title), st && !live() ? el("p", { class: "note" }, "这个项目已归档，只能看。") : "", content),
    st ? el("nav", { class: "tabbar", "aria-label": "项目内容" }, TABS.map(tab("tabnow"))) : ""));
  document.title = (st ? st.project.name + " · " : "") + "协作项目"; scrolled();
}
const scrolled = () => document.documentElement.toggleAttribute("data-scrolled", scrollY > 40);
addEventListener("scroll", scrolled, { passive: true });
const tile = (p, cls = "") => el("i", { class: `tile c${p.id % 8} ${cls}`, "aria-hidden": "true" }, [...p.name][0]);
const pill = (text, name, onclick) => el("button", { class: "pill", type: "button", onclick }, icon(name), el("span", {}, text));

function home() {
  const make = () => sheet("新建项目", group(row("名称", input("name", { maxlength: "40", placeholder: "例如 鼻腔气流商业化" })), row("简介", input("intro", { required: false, maxlength: "300", placeholder: "可以不填" }))), { ok: "建立", run: async (f, d) => { const r = await call("POST", "/projects", f); d.close(); go(`/p/${r.id}`); return false; } });
  frame("项目", S.user.admin ? pill("新建项目", "plus", make) : "", S.projects.length ? el("div", { class: "cards" }, S.projects.map((p) => p.status === "active"
    ? el("a", { class: "card" + (p.archived ? " old" : ""), href: `/p/${p.id}`, onclick: to(`/p/${p.id}`) }, tile(p, "l"), el("h2", {}, p.name), el("p", {}, p.intro || "还没有简介"), el("small", {}, p.archived ? "已归档" : `${p.people} 人 · ${p.todo ? p.todo + " 件没做完" : "没有待办"}`))
    : el("div", { class: "card old" }, tile(p, "l"), el("h2", {}, p.name), el("small", {}, "已申请，等负责人同意"))))
    : empty("home", S.user.admin ? "还没有项目" : "还没有加入项目", S.user.admin ? "先建一个，再把邀请发给大家。" : "打开别人发来的邀请链接就能申请。", S.user.admin ? el("button", { class: "big", onclick: make }, "新建项目") : ""));
}

/* ---- 项目 */
export async function load() {
  const pid = S.pid, st = await call("GET", P());
  if (pid !== S.pid) return;
  S.st = st; draw();
}
const typing = () => /INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName ?? "");
setInterval(async () => {
  if (!S.st || document.hidden || $("dialog,.pop,.dragging") || typing()) return;
  try { const pid = S.pid, r = await call("GET", P("/rev")); if (S.st && pid === S.pid && r.rev !== S.st.project.rev && !typing()) await load(); } catch { /* 下次再试 */ }
}, 4000);
export function draw() {
  const y = scrollY, keep = [...document.querySelectorAll("[data-keep]")].map((n) => [n.dataset.keep, n.scrollLeft, n.scrollTop]);
  const invite = isAdmin() && live() ? pill("邀请", "plus", inviteSheet) : "";
  const [acts, body] = { feed: () => [invite, feedTab()], plan: planTab, task: () => [live() ? pill("新建任务", "plus", newTask) : "", taskTab()], file: fileTab, conf: () => [invite, el("div", { class: "conf" }, confCards())] }[S.tab]();
  frame(TABS.find(([k]) => k === S.tab)[1], acts, body);
  scrollTo(0, y); for (const [k, l, t] of keep) { const n = $(`[data-keep="${k}"]`); if (n) { n.scrollLeft = l; n.scrollTop = t; } }
}

/* 动态 */
const dayOf = (t) => { const d = new Date(t * 1000), n = new Date(), k = Math.round((new Date(n.getFullYear(), n.getMonth(), n.getDate()) - new Date(d.getFullYear(), d.getMonth(), d.getDate())) / 864e5); return k === 0 ? "今天" : k === 1 ? "昨天" : `${d.getFullYear() === n.getFullYear() ? "" : d.getFullYear() + " 年 "}${d.getMonth() + 1} 月 ${d.getDate()} 日`; };
function feedTab() {
  const { st } = S, me = st.me, list = st.feed.filter((f) => S.feed === "all" || f.to.includes(me));
  const open = (f) => f.kind === "plan" && st.plans.some((p) => p.id === f.ref) ? () => editPlan(f.ref) : f.kind === "task" && st.tasks.some((t) => t.id === f.ref) ? () => taskSheet(f.ref) : f.kind === "asset" && st.assets.some((a) => a.id === f.ref) ? () => window.open(href(st.assets.find((a) => a.id === f.ref)), "_blank", "noopener") : null;
  const days = []; for (const f of list) { const d = dayOf(f.created); if (days.at(-1)?.d !== d) days.push({ d, l: [] }); days.at(-1).l.push(f); }
  const hide = "noai" + S.pid, card = live() && !st.keys.some((k) => k.user === me) && !localStorage.getItem(hide);
  const item = (f) => { const o = open(f), drop = f.kind === "message" && (f.user === me || isAdmin()); return el("li", {}, face(f.user), el("div", {}, el("div", { class: "by" }, el("b", {}, person(f.user)), f.ai ? aiTag(f.ai) : "", el("time", {}, ago(f.created))), o ? el("button", { class: "text go", onclick: o }, f.text) : el("p", { class: "text" }, f.text)),
    drop ? ib("more", "更多", (e) => menu(e.currentTarget, [{ text: "拷贝", icon: "doc", run: () => copy(f.text) }, { text: "删除留言", icon: "trash", bad: true, run: async () => { if (await sure("删除这条留言？", "删除后不能恢复。", "删除")) act(() => call("DELETE", P(`/feed/${f.id}`))); } }])) : ""); };
  return el("div", { class: "cols" }, el("section", {},
    card ? el("div", { class: "hello" }, icon("ai"), el("div", {}, el("b", {}, "把你的 AI 也带进来"), el("p", {}, "接好以后，它能读这里的资料、领任务、交结果。")), el("button", { class: "big s", onclick: keySheet }, "接入"), ib("close", "不再提示", () => { localStorage.setItem(hide, "1"); draw(); })) : "",
    live() ? say({ maxlength: "4000", placeholder: "给大家留言，用 @称呼 提醒某个人", "aria-label": "留言" }, S.draft.feed ?? "", (v) => { S.draft.feed = v; }, (v) => act(async () => { await call("POST", P("/feed"), { text: v }); S.draft.feed = ""; document.activeElement?.blur(); })) : "",
    el("div", { class: "bar" }, seg("feed", [["all", "全部"], ["me", "提到我的"]], S.feed, (k) => { S.feed = k; draw(); }, "看哪些动态")),
    days.length ? days.map((d) => [el("h3", { class: "cap" }, d.d), el("ol", { class: "list feed" }, d.l.map(item))]) : empty("feed", S.feed === "me" ? "还没有人提到你" : "还没有动态")),
    el("aside", { class: "rail", "aria-label": "项目概况" }, confCards(true)));
}

/* 任务 */
const TS = { open: "待领取", working: "进行中", review: "等确认", done: "已完成", cancelled: "已取消" };
export const taskBadge = (s) => el("span", { class: "badge t-" + s }, TS[s]);
const hasAI = () => S.st.keys.some((k) => k.user === S.st.me);
export const taskLine = (t, open = () => taskSheet(t.id)) => el("li", {}, el("button", { class: "line", onclick: open }, el("i", { class: "ring t-" + t.status }, t.status === "done" ? icon("check") : ""), el("span", { class: "name" }, el("b", {}, t.title), el("small", {}, t.doer ? person(t.doer) : t.who ? `交给 ${person(t.who)}` : t.status === "open" ? "谁都可以领" : "", t.ai ? aiTag(t.ai) : "", el("span", {}, ago(t.updated)))), t.shared ? "" : icon("lock", "dim"), taskBadge(t.status), icon("next", "dim")));
function newTask() {
  const { st } = S, share = el("input", { type: "checkbox", role: "switch", class: "sw", name: "shared" });
  sheet("新建任务", [group(el("textarea", { name: "brief", rows: 6, maxlength: "20000", required: true, value: S.draft.task ?? "", placeholder: "要做什么？写清楚目标和要求，第一行会当作标题", "aria-label": "任务内容", oninput: (e) => { S.draft.task = e.target.value; } })),
    group(row("交给", el("select", { name: "who", onchange: (e) => { if (e.target.value && Number(e.target.value) !== st.me) share.checked = true; } }, el("option", { value: "" }, "谁都可以领"), active().map((p) => el("option", { value: String(p.id) }, p.name)))), row("大家都能看到", share, "关着时，只有你和你的 AI 看得到"))],
    { ok: "建立", run: async (f) => { await call("POST", P("/tasks"), { brief: f.brief, who: f.who ? Number(f.who) : null, shared: f.shared === "on" }); S.draft.task = ""; toast("任务已建好"); } });
}
function taskTab() {
  const { st } = S, me = st.me, q = S.taskq.trim().toLowerCase(), mine = (t) => t.by === me || t.doer === me || t.who === me;
  const list = st.tasks.filter((t) => (S.tasks === "all" || mine(t)) && (!q || t.title.toLowerCase().includes(q)));
  return el("section", {}, el("div", { class: "bar" }, seg("task", [["all", "全部"], ["mine", "和我有关"]], S.tasks, (k) => { S.tasks = k; draw(); }, "看哪些任务"), search("搜索任务", S.taskq, (v) => { S.taskq = v; draw(); })),
    list.length ? ["review", "open", "working", "done", "cancelled"].map((s) => { const g = list.filter((t) => t.status === s), old = s === "done" || s === "cancelled"; return g.length ? el("details", { class: "sec", open: !old || !!q || S["open" + s], ontoggle: (e) => { S["open" + s] = e.target.open; } }, el("summary", {}, el("h3", { class: "cap" }, TS[s], el("span", {}, g.length)), icon("next")), el("ul", { class: "list" }, g.map((t) => taskLine(t)))) : ""; })
      : st.tasks.length ? empty("search", "没有符合的任务") : empty("task", "还没有任务", "写下要做的事，让自己的 AI 或同伴来领。", live() ? el("button", { class: "big", onclick: newTask }, "新建任务") : ""));
}
export async function taskSheet(id) {
  let t; try { t = await call("GET", P(`/tasks/${id}`)); } catch (e) { return toast(e.message); }
  const { st } = S, me = st.me, boss = t.by === me || isAdmin(), mine = t.doer === me, plan = st.plans.find((p) => p.id === t.plan), ok = live();
  const again = () => { d.close(); taskSheet(id); };
  const step = async (path, body, said) => { if (await act(async () => { await call("POST", P(`/tasks/${id}/${path}`), body); if (path === "submit") delete S.draft["r" + id]; }, said)) again(); };
  const edit = async (b) => { if (await act(() => call("PATCH", P(`/tasks/${id}`), b))) again(); };
  const brief = () => [st.project.instruction && "项目指令：\n" + st.project.instruction, "任务：" + t.title, t.brief, "请直接给出可以交付的结果。"].filter(Boolean).join("\n\n");
  const byAI = (e) => menu(e.currentTarget, [{ text: hasAI() ? "拷贝一句话，让它自己来领" : "接入我的 AI，让它自己来领", icon: "ai", run: () => hasAI() ? copy(`领取协作项目里的 ${id} 号任务，做完交结果。`, null, "已拷贝，发给你的 AI 就行") : keySheet() }, { text: "拷贝任务说明，贴到任意聊天 AI", icon: "doc", run: () => copy(brief(), null, "已拷贝。做好后回来贴结果") }]);
  const more = ok && ["open", "working"].includes(t.status) && boss ? ib("more", "更多操作", (e) => menu(e.currentTarget, ["交给", { text: "谁都可以领", on: !t.who, run: () => edit({ who: null }) }, ...active().map((p) => ({ text: p.name, on: p.id === t.who, run: () => edit({ who: p.id }) })), null, { text: t.shared ? "改为只有我看得到" : "让大家都能看到", icon: t.shared ? "lock" : "conf", run: () => edit({ shared: !t.shared }) },
    t.status === "working" && { text: "放回待领取", icon: "undo", run: () => step("release", {}) }, { text: "取消任务", icon: "trash", bad: true, run: async () => { if (await sure("取消这个任务？", "过程会保留，但不能再继续做。", "取消任务", "先不取消")) step("cancel", {}); } }])) : "";
  const p = [el("div", { class: "lead" }, el("h1", {}, t.title), more), el("div", { class: "chips" }, taskBadge(t.status), t.shared ? "" : el("span", { class: "tag" }, icon("lock"), "只有你看得到"), el("span", { class: "dim" }, `${person(t.by)} 建立`), t.doer ? el("span", { class: "dim" }, `${person(t.doer)}${t.status === "working" ? " 在做" : " 做的"}`) : t.who ? el("span", { class: "dim" }, `交给 ${person(t.who)}`) : "", t.ai ? aiTag(t.ai) : ""),
    t.brief && t.brief !== t.title ? group(el("div", { class: "text pad" }, t.brief)) : "", plan ? group(el("button", { class: "line", onclick: () => { d.close(); editPlan(plan.id); } }, icon("plan"), el("span", { class: "name" }, plan.title), icon("next", "dim"))) : ""];
  if (t.result) p.push(el("h3", { class: "cap" }, "结果", el("button", { class: "plain", onclick: () => copy(t.result) }, "拷贝")), group(el("div", { class: "text pad result" }, t.result)));
  if (ok && t.status === "review" && boss) {
    const why = el("textarea", { placeholder: "想说的话。退回时写清楚要改什么", "aria-label": "说明", rows: 2 }), fin = el("input", { type: "checkbox", role: "switch", class: "sw", checked: true });
    p.push(group(why, plan && plan.status !== "done" ? row("同时把关联的计划标为已完成", fin) : ""), el("div", { class: "two" }, el("button", { class: "big soft", onclick: () => step("return", { text: why.value }, "已退回") }, "退回修改"), el("button", { class: "big", onclick: () => step("accept", { text: why.value, finish_plan: !!plan && fin.checked }, "已通过") }, "通过")));
  } else if (t.status === "review") p.push(el("p", { class: "dim" }, `等 ${person(t.by)} 或管理员确认。`));
  if (ok && t.status === "open" && (!t.who || t.who === me)) p.push(el("div", { class: "two" }, el("button", { class: "big soft", onclick: byAI }, icon("ai"), "让 AI 做"), el("button", { class: "big", onclick: () => step("claim", {}, "已领取") }, "我来做")));
  if (ok && t.status === "working" && mine) {
    const r = el("textarea", { placeholder: "把 AI 或自己做出的结果贴在这里", "aria-label": "结果", rows: 5, value: S.draft["r" + id] ?? "", oninput: (e) => { S.draft["r" + id] = e.target.value; } });
    p.push(el("h3", { class: "cap" }, "交结果"), group(r), el("div", { class: "two" }, el("button", { class: "big soft", onclick: byAI }, icon("ai"), "让 AI 做"), el("button", { class: "big", onclick: () => step("submit", { result: r.value }, "已交，等确认") }, "交结果")), boss ? "" : el("button", { class: "plain", onclick: () => step("release", {}) }, "做不了，放回去"));
  }
  p.push(el("h3", { class: "cap" }, "过程"), el("ol", { class: "list log" }, t.log.map((l) => el("li", {}, face(l.user, l.name, "s"), el("div", {}, el("div", { class: "by" }, el("b", {}, l.name), l.ai ? aiTag(l.ai) : "", el("time", {}, ago(l.created))), el("div", { class: "text" }, { submit: "交了结果", accept: "通过了结果" + (l.text !== "通过" ? "：" + l.text : ""), return: "退回：" + l.text }[l.kind] ?? l.text))))),
    ok && ["open", "working"].includes(t.status) ? say({ maxlength: "8000", placeholder: "补充一句", "aria-label": "补充说明" }, S.draft["l" + id] ?? "", (v) => { S.draft["l" + id] = v; }, (v) => { delete S.draft["l" + id]; return step("log", { text: v }); }) : "");
  const d = sheet(`${id} 号任务`, p, { wide: true });
}

/* 文件 */
const ext = (n) => n.slice(n.lastIndexOf(".") + 1).toLowerCase();
const href = (a) => `/${/^(md|3dz)$/.test(ext(a.name)) ? "view" : "file"}/${S.pid}/${a.id}`;
const OUT = /^(3dz|md|html?|pdf|png|jpe?g|webp|gif)$/;
const fileIcon = (a) => { const e = ext(a.name), [n, c] = a.folder ? ["file", "k-dir"] : e === "3dz" ? ["cube", "k-3d"] : /^(png|jpe?g|webp|gif|svg)$/.test(e) ? ["image", "k-img"] : /^html?$/.test(e) ? ["web", "k-web"] : e === "pdf" ? ["doc", "k-pdf"] : ["doc", "k-doc"]; return el("i", { class: "kind " + c }, icon(n)); };
/** 普通成员看得到、外人手机上也打得开的文件，才能分享出去。 */
function shareable() {
  const by = new Map(S.st.assets.map((a) => [a.id, a]));
  const where = (a) => { const out = []; for (let x = a; x; x = by.get(x.parent)) { if (x.admin_only) return null; if (x !== a) out.unshift(x.name); } return out.join(" / "); };
  return S.st.assets.filter((a) => !a.folder && OUT.test(ext(a.name))).map((a) => ({ ...a, where: where(a) })).filter((a) => a.where !== null);
}
const link = (path) => (S.site || location.origin) + path;
const here = (t = "现在只有这台公司电脑能打开这个链接。") => !S.site && /^(localhost|127\.)/.test(location.hostname) ? el("p", { class: "warn" }, "公网还没开放，" + t) : "";
const shareText = (x) => `${x.title}\n${link(x.path ?? `/s/${x.token}/`)}${x.code ? `\n访问码：${x.code}` : ""}`;
function shareSheet(first) {
  const list = shareable(); if (!list.length) return toast("还没有能分享的文件。支持 3D 模型、网页、文档、图片和 PDF");
  sheet("对外分享", [el("p", { class: "dim" }, "做成只读链接发给不参加项目的人。对方不用登录，只看得到你选的这几项。"), el("h3", { class: "cap" }, "内容"), group(list.map((a) => row(el("span", { class: "pick" }, fileIcon(a), el("span", {}, a.name, el("small", {}, a.where))), el("input", { type: "checkbox", class: "tick", name: "i" + a.id, checked: a.id === first })))),
    group(row("标题", input("title", { maxlength: "40", value: S.st.project.name })), row("说明", input("intro", { required: false, maxlength: "300", placeholder: "可以不填" })), row("有效期", el("select", { name: "days" }, el("option", { value: "7" }, "7 天"), el("option", { value: "30", selected: true }, "30 天"), el("option", { value: "" }, "一直有效"))), sw("需要访问码", { name: "code", checked: true }))],
    { ok: "生成链接", wide: true, run: async (v, d) => {
      const items = list.filter((a) => v["i" + a.id]).map((a) => a.id); if (!items.length) throw new Error("请至少选一项内容");
      const x = await call("POST", P("/shares"), { items, title: v.title, intro: v.intro, days: v.days ? Number(v.days) : null, code: v.code === "on" }), t = shareText({ title: v.title, ...x });
      d.close(); sheet("链接已生成", [here(), show(t, "发到微信群的内容"), el("button", { class: "big", onclick: (e) => copy(t, e.currentTarget) }, "拷贝")]); return false;
    } });
}
async function uploadAll(files) {
  for (const f of files) {
    if (f.size > 30 * 1024 * 1024) { toast(`「${f.name}」超过 30 MB`); continue; }
    toast(`正在上传「${f.name}」`);
    const ok = await act(async () => { const r = await fetch(`/api${P("/assets")}?name=${encodeURIComponent(f.name)}&parent=${S.folder}`, { method: "POST", headers: { "x-collab": "1" }, body: f }); if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || "上传没有成功"); }, `已添加「${f.name}」`);
    if (!ok) break;
  }
}
function fileTab() {
  const { st } = S, by = new Map(st.assets.map((a) => [a.id, a])), q = S.assetq.trim().toLowerCase(), tops = st.assets.filter((a) => a.parent === null);
  if (!by.has(S.folder)) S.folder = tops.find((a) => a.name === S.box).id;
  const path = []; for (let x = by.get(S.folder); x; x = by.get(x.parent)) path.unshift(x);
  S.box = path[0].name;
  const put = live() && (isAdmin() || S.box === "成果"), can = (a) => live() && a.parent !== null && (isAdmin() || (a.by === st.me && put));
  const list = st.assets.filter((a) => q ? a.parent !== null && a.name.toLowerCase().includes(q) : a.parent === S.folder).sort((a, b) => b.folder - a.folder || a.name.localeCompare(b.name, "zh"));
  const enter = (id) => { S.folder = id; S.assetq = ""; draw(); };
  const pick = el("input", { type: "file", multiple: true, class: "off", tabindex: "-1", "aria-label": "选择文件", onchange: (e) => uploadAll([...e.target.files]) });
  const edit = (a) => sheet(a.folder ? "文件夹" : "文件信息", group(row("名称", input("name", { value: a.name, maxlength: "120" })), row("放在", el("select", { name: "parent" }, st.assets.filter((x) => x.folder && x.id !== a.id && (isAdmin() || x.name !== "资料" || x.parent !== null)).map((x) => el("option", { value: String(x.id), selected: x.id === a.parent }, x.name)))), a.folder ? "" : row("说明", input("note", { required: false, value: a.note, maxlength: "120", placeholder: "分享出去时显示在标题下" }))),
    { run: async (f) => { await call("PATCH", P(`/assets/${a.id}`), { ...f, parent: Number(f.parent) }); toast("已保存"); } });
  const more = (a) => (e) => menu(e.currentTarget, [!a.folder && { text: "下载", icon: "down", run: () => { location.href = `/file/${S.pid}/${a.id}?dl=1`; } }, !a.folder && isAdmin() && live() && shareable().some((x) => x.id === a.id) && { text: "对外分享", icon: "share", run: () => shareSheet(a.id) }, can(a) && { text: "改名或移动", icon: "edit", run: () => edit(a) },
    can(a) && isAdmin() && { text: a.admin_only ? "让成员看得到" : "只给管理员看", icon: a.admin_only ? "conf" : "lock", run: () => act(() => call("PATCH", P(`/assets/${a.id}`), { admin_only: !a.admin_only }), a.admin_only ? "成员和 AI 现在看得到了" : "成员和所有 AI 都看不到了") },
    can(a) && { text: "删除", icon: "trash", bad: true, run: async () => { if (await act(() => call("DELETE", P(`/assets/${a.id}`)))) toast(`已删除「${a.name}」`, () => act(() => call("POST", P(`/assets/${a.id}/restore`)))); } }]);
  const folder = () => sheet("新建文件夹", group(row("名称", input("name", { maxlength: "120", placeholder: "文件夹名称" }))), { ok: "建立", run: (f) => call("POST", P("/folders"), { ...f, parent: S.folder }) });
  const add = (e) => menu(e.currentTarget, [put && { text: "上传文件", icon: "share", run: () => pick.click() }, put && { text: "新建文件夹", icon: "folder", run: folder }, isAdmin() && { text: "对外分享", icon: "link", run: () => shareSheet() }]);
  const box = el("section", { class: "files", ondragover: (e) => { if (put && e.dataTransfer.types.includes("Files")) { e.preventDefault(); box.classList.add("drop"); } }, ondragleave: () => box.classList.remove("drop"), ondrop: (e) => { if (!put || !e.dataTransfer.files.length) return; e.preventDefault(); box.classList.remove("drop"); uploadAll([...e.dataTransfer.files]); } }, pick,
    el("div", { class: "bar" }, seg("file", tops.map((a) => [a.name, a.name]), S.box, (k) => enter(tops.find((a) => a.name === k).id), "文件夹"), search("搜索文件", S.assetq, (v) => { S.assetq = v; draw(); })),
    q ? "" : path.length > 1 ? el("nav", { class: "crumb", "aria-label": "所在文件夹" }, el("button", { class: "plain", onclick: () => enter(path.at(-2).id) }, icon("back"), path.at(-2).name), el("b", {}, path.at(-1).name)) : el("p", { class: "cap" }, S.box === "资料" ? "给大家参考的，由管理员整理" : "大家和各自的 AI 交回来的"),
    list.length ? el("ul", { class: "list" }, list.map((a) => { const inner = [fileIcon(a), el("span", { class: "name" }, el("b", {}, a.name), el("small", {}, a.note ? el("span", { class: "nt" }, a.note) : "", el("span", {}, a.by_name), a.ai ? aiTag(a.ai) : "", el("span", {}, ago(a.updated)), a.folder ? "" : el("span", {}, size(a.size)))), a.admin_only ? el("span", { class: "tag" }, icon("lock"), "仅管理员") : ""]; return el("li", {}, a.folder ? el("button", { class: "line", onclick: () => enter(a.id) }, inner, icon("next", "dim")) : el("a", { class: "line", href: href(a), target: "_blank", rel: "noopener" }, inner), !a.folder || can(a) ? ib("more", `${a.name}：更多`, more(a)) : ""); }))
      : q ? empty("search", "没有找到") : empty("file", "这里还没有文件", put ? "把文件拖进来，或者点右上角添加。" : "管理员还没有放资料。", put ? el("button", { class: "big", onclick: () => pick.click() }, "上传文件") : ""),
    el("p", { class: "foot" }, `已用 ${size(st.used)}，共 ${size(st.space)}`, st.place ? el("span", {}, `电脑上的位置：${st.place}\\${path.map((x) => x.name).join("\\")}。直接拖进去也行，新文件先只有管理员看得到。`) : ""));
  return [live() && (put || isAdmin()) ? pill("添加", "plus", add) : "", box];
}

/* ---- 成员与 AI */
const until = (x) => x.expires ? new Date(x.expires * 1000).toLocaleDateString("zh-CN", { timeZone: "Asia/Shanghai" }) + " 到期" : "一直有效";
function confCards(brief) {
  const { st } = S, me = st.me, ok = live(), wait = st.people.filter((p) => p.status === "pending"), mine = st.keys.filter((k) => k.user === me), rest = st.keys.filter((k) => k.user !== me);
  const stop = (k) => async () => { if (await sure(`停用「${k.label}」？`, "它会马上进不来，已经交的内容还在。", "停用")) act(() => call("DELETE", P(`/keys/${k.id}`)), "已停用"); };
  const key = (k) => el("li", {}, el("div", { class: "line" }, el("i", { class: "kind k-ai" }, icon("ai")), el("span", { class: "name" }, el("b", {}, k.label), el("small", {}, k.user === me ? "" : el("span", {}, person(k.user)), el("span", {}, k.used ? "用过 " + ago(k.used) : "还没连上过")))), el("button", { class: "plain bad", onclick: stop(k) }, "停用"));
  const who = (p) => { const manage = isAdmin() && p.role !== "owner" && p.id !== me; const inner = [face(p.id, p.name), el("span", { class: "name" }, el("b", {}, p.name, p.id === me ? "（我）" : ""), el("small", {}, p.role === "member" ? "" : el("span", {}, p.role === "owner" ? "负责人" : "管理员"), p.ais.map((a) => el("span", { class: "ai" + (a.on ? " on" : "") }, icon("ai"), a.label))))]; return el("li", {}, manage ? el("button", { class: "line", onclick: (e) => memberMenu(e.currentTarget, p) }, inner, icon("more", "dim")) : el("div", { class: "line" }, inner)); };
  const sec = (title, act2, body) => el("section", {}, el("h3", { class: "cap" }, title, act2), body), more = (t, f) => ok ? el("button", { class: "plain", onclick: f }, t) : "";
  const cards = {
    wait: wait.length ? sec("等你同意", "", el("ul", { class: "list" }, wait.map((p) => el("li", {}, el("div", { class: "line" }, face(p.id, p.name), el("span", { class: "name" }, el("b", {}, p.name), el("small", {}, `${ago(p.created)}申请`))), el("button", { class: "plain", onclick: () => act(() => call("POST", P(`/members/${p.id}/remove`))) }, "拒绝"), el("button", { class: "big s", onclick: () => act(() => call("POST", P(`/members/${p.id}/approve`)), `${p.name} 已加入`) }, "同意"))))) : "",
    people: sec(`成员 ${active().length}`, isAdmin() ? more("邀请", inviteSheet) : "", el("ul", { class: "list" }, active().map(who))),
    ai: sec("我的 AI", mine.length ? more("再接一个", keySheet) : "", mine.length ? el("ul", { class: "list" }, mine.map(key)) : group(el("div", { class: "pad stack" }, el("p", {}, "让它读资料、领任务、交结果。费用走你自己的账号。"), ok ? el("button", { class: "big", onclick: keySheet }, icon("ai"), "接入我的 AI") : ""))),
    rest: rest.length ? sec("其他人接入的 AI", "", el("ul", { class: "list" }, rest.map(key))) : "",
    rule: sec("项目指令", isAdmin() ? more("编辑", ruleSheet) : "", group(el("p", { class: "pad text" + (st.project.instruction ? " clip" : " dim") }, st.project.instruction || "还没有写。写了以后，每个人的 AI 进来都会先读。"))),
    share: isAdmin() ? sec("对外分享", more("新建", () => shareSheet()), st.shares.length ? el("ul", { class: "list" }, st.shares.map((x) => el("li", {}, el("div", { class: "line" }, el("i", { class: "kind k-web" }, icon("link")), el("span", { class: "name" }, el("b", {}, x.title), el("small", {}, el("span", {}, `${x.items} 项`), el("span", {}, `打开 ${x.opens} 次`), el("span", {}, until(x))))), ib("more", `${x.title}：更多`, (e) => menu(e.currentTarget, [{ text: "拷贝链接和访问码", icon: "doc", run: () => copy(shareText(x)) }, { text: "关闭分享", icon: "close", bad: true, run: async () => { if (await sure(`关闭「${x.title}」？`, "对方会马上打不开，这个链接也不能再恢复。", "关闭")) act(() => call("DELETE", P(`/shares/${x.id}`)), "已关闭"); } }]))))) : group(el("p", { class: "pad dim" }, "选几个文件做成只读链接，发给不参加项目的人看。"))) : "",
    company: st.linked ? sec("公司项目", "", group(el("p", { class: "pad" }, "这里通过的任务，会送到公司总控台的“协作待收”，收下后才写进公司工单。"))) : "",
    set: st.role === "owner" ? sec("项目", "", group(el("button", { class: "line", onclick: projectSheet }, icon("edit"), el("span", { class: "name" }, "名称和简介"), icon("next", "dim")), el("button", { class: "line", onclick: async () => { if (!ok || await sure("归档这个项目？", "归档后只能看，不能改，随时可以恢复。", "归档")) act(() => call("PATCH", P(), { archived: ok }), ok ? "已归档" : "已恢复"); } }, icon("file"), el("span", { class: "name" }, ok ? "归档项目" : "恢复项目")))) : "",
  };
  return (brief ? ["wait", "ai", "people", "rule"] : ["wait", "people", "ai", "rest", "rule", "share", "company", "set"]).map((k) => cards[k]);
}
const ruleSheet = () => sheet("项目指令", [el("p", { class: "dim" }, "每个人的 AI 进来都会先读这一段。"), group(el("textarea", { name: "instruction", rows: 12, maxlength: "8000", value: S.st.project.instruction, "aria-label": "项目指令", placeholder: "例如：这个项目做什么、用什么语气、哪些事不要做" }))], { wide: true, run: async (f) => { await call("PATCH", P(), f); toast("已保存"); } });
const projectSheet = () => sheet("名称和简介", group(row("名称", input("name", { value: S.st.project.name, maxlength: "40" })), row("简介", input("intro", { required: false, value: S.st.project.intro, maxlength: "300", placeholder: "可以不填" }))), { run: async (f) => { await call("PATCH", P(), f); toast("已保存"); } });
async function inviteSheet() {
  const pid = S.pid; let x = S.invite[pid];
  try { x ??= S.invite[pid] = await call("POST", P("/invite")); } catch (e) { return toast(e.message); }
  const t = `${S.user.name} 邀请你一起做「${S.st.project.name}」\n${link(x.path)}\n打开后填称呼和密码，等我同意就能进来。也可以把你自己的 AI 接进来一起做。`;
  const d = sheet("邀请成员", [el("p", { class: "dim" }, "发到微信群就行。对方申请后，要你点同意才能进来。"), here(), show(t, `${x.days} 天内有效`), el("button", { class: "big", onclick: (e) => copy(t, e.currentTarget, "已拷贝，去微信里粘贴") }, "拷贝邀请"),
    el("ol", { class: "steps" }, ["对方打开链接，填称呼和密码", "你在“成员与 AI”里点同意", "对方点“接入我的 AI”，他的 AI 就能领任务、交结果"].map((s) => el("li", {}, s))),
    el("button", { class: "plain bad", onclick: async () => { if (await sure("停用发出去的邀请？", "以前发的链接都会失效，已经加入的人不受影响。", "停用") && await act(() => call("DELETE", P("/invite")), "以前的邀请链接都停用了")) { delete S.invite[pid]; d.shut(); } } }, "停用发出去的邀请链接")]);
}
function memberMenu(at, p) {
  menu(at, [S.st.role === "owner" && { text: p.role === "admin" ? "改为普通成员" : "设为管理员", icon: "who", run: () => act(() => call("POST", P(`/members/${p.id}/role`), { role: p.role === "admin" ? "member" : "admin" }), "已更改") },
    S.user.admin && { text: "生成重设密码的链接", icon: "lock", run: async () => { try { const r = await call("POST", `/users/${p.id}/reset`); sheet("重设密码", [el("p", { class: "dim" }, `把链接单独发给 ${p.name}，一天内有效，只能用一次。`), here(), show(link(r.path))]); } catch (x) { toast(x.message); } } },
    (p.role === "member" || S.st.role === "owner") && { text: "移出项目", icon: "out", bad: true, run: async () => { if (await sure(`移除 ${p.name}？`, "对方和对方的 AI 会马上进不来，做过的内容保留。", "移除")) act(() => call("POST", P(`/members/${p.id}/remove`)), "已移除"); } }]);
}
/* 接入自己的 AI：选软件 → 拷贝 → 看到“已接上” */
const TOOLS = [["Claude Code", "在终端里粘贴运行"], ["Codex", "加进它的设置文件"], ["WorkBuddy", "用电脑版的自定义连接器"], ["Cursor", "加进它的 MCP 设置"], ["其他软件", "支持 MCP、能填请求头的都行"]];
function keySheet() {
  const pid = S.pid, d = sheet("接入我的 AI", [el("p", { class: "dim" }, "你用的是哪个？接好后，它能看资料、领任务、写进展、交结果；不能删东西、邀请人，也不能替你点通过。"), here("现在只有装在这台公司电脑上的 AI 能接。"),
    el("ul", { class: "list" }, TOOLS.map(([n, hint]) => el("li", {}, el("button", { class: "line", onclick: () => make(n) }, el("i", { class: "kind k-ai" }, icon("ai")), el("span", { class: "name" }, el("b", {}, n), el("small", {}, hint)), icon("next", "dim"))))),
    el("details", { class: "faq" }, el("summary", {}, "我只有网页或手机上的聊天 AI"), el("p", {}, "也能参加，只是要手动搬一下：打开任务，点“让 AI 做 → 拷贝任务说明”，贴给它；做好后回来贴结果。")),
    el("p", { class: "warn" }, "你的 AI 读过的内容，会交给它背后的 AI 服务处理。请不要把病例、客户隐私放进项目。")]);
  const make = async (tool) => {
    let k; try { k = await call("POST", P("/keys"), { label: tool === "其他软件" ? "我的 AI" : tool }); } catch (e) { return toast(e.message); }
    const url = link("/mcp"), auth = `Bearer ${k.key}`, name = "project" + pid, json = JSON.stringify({ mcpServers: { [name]: { url, headers: { Authorization: auth } } } }, null, 2);
    const first = "看看协作项目里有什么我能领的任务。", state = el("div", { class: "link-state", role: "status" }, el("i", { class: "spin" }), "等它连上来…");
    const how = { "Claude Code": ["打开终端，粘贴这一行，回车。", show(`claude mcp add --transport http ${name} ${url} --header "Authorization: ${auth}"`, "命令")],
      Codex: ["打开 ~/.codex/config.toml，把这段加到最后，保存后重新打开 Codex。", show(`[mcp_servers.${name}]\nurl = "${url}"\nhttp_headers = { Authorization = "${auth}" }`, "config.toml")],
      WorkBuddy: ["在 WorkBuddy 电脑版打开“连接器 → 自定义连接器”，点右上角的“配置 MCP”，把这段放进去。里面已经有别的连接时，只加 " + name + " 那一段。", show(json, "mcp.json")],
      Cursor: ["打开 Cursor 设置里的 MCP，新增一个，把这段放进去。里面已经有别的连接时，只加 " + name + " 那一段。", show(json, "mcp.json")],
      其他软件: ["在它的 MCP 设置里加上这一段。有的软件要多写一行 \"type\": \"http\"。", show(json, "MCP 配置")] }[tool];
    d.shut(); const w = sheet("接入 " + (tool === "其他软件" ? "我的 AI" : tool), [el("p", {}, how[0]), how[1], el("p", { class: "warn" }, "这段里有你的专用钥匙，只显示这一次，不要发给别人。90 天后到期，随时可以停用。"), el("h3", { class: "cap" }, "接好后，对它说"), show(first), state], { wide: true });
    for (let i = 0; i < 200 && w.isConnected; i++) {      // 它第一次连上来就告诉使用者
      await new Promise((r) => setTimeout(r, 3000)); if (!w.isConnected) break;
      const st = await call("GET", `/p/${pid}`).catch(() => null);
      if (st?.keys.find((x) => x.id === k.id)?.used) { state.className = "link-state on"; state.replaceChildren(icon("check"), "已接上，可以让它干活了"); break; }
    }
  };
}
route();
