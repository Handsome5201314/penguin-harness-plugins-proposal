/* 计划：同一份数据的五种看法 */
import { S, call, act, P, person, active, face, aiTag, ago, draw, live, taskSheet, taskLine } from "./app.js";
import { $, el, icon, ib, morph, toast, sheet, menu, input, row, group, seg, empty, search, say } from "./ui.js";

const ST = [["todo", "待开始"], ["doing", "进行中"], ["paused", "已暂停"], ["done", "已完成"]], STN = Object.fromEntries(ST), PR = ["无", "低", "中", "高"];
const VIEWS = [["table", "表格"], ["board", "看板"], ["list", "列表"], ["gantt", "甘特"], ["cal", "日历"]];
const V = { view: VIEWS.some(([k]) => k === localStorage.getItem("view")) ? localStorage.getItem("view") : matchMedia("(max-width:760px)").matches ? "list" : "board", q: "", who: "", pr: "", picked: new Set(), month: null, zoom: 30, undo: [], redo: [], pid: null };
const D = 86400000, iso = (t) => new Date(t).toISOString().slice(0, 10), ms = (s) => Date.parse(s + "T00:00:00Z");
const today = () => { const n = new Date(); return Date.UTC(n.getFullYear(), n.getMonth(), n.getDate()); };
const short = (s) => { const [, m, d] = s.split("-"); return `${+m}/${+d}`; };
const late = (p) => p.due && p.status !== "done" && ms(p.due) < today();
const span = (p) => [ms(p.start ?? p.due), ms(p.due ?? p.start)];

/* 每次改动都记一个反着做的动作，可以撤销和重做 */
async function patch(p, b, ok) {
  const old = Object.fromEntries(Object.keys(b).map((k) => [k, p[k]])), one = (x) => () => call("PATCH", P(`/plans/${p.id}`), x);
  const done = await act(one(b), ok); if (done) { V.undo.push([one(old), one(b)]); V.redo = []; draw(); } return done;
}
async function step(from, to, i) { const x = from.pop(); if (!x) return; if (await act(x[i])) to.push(x); draw(); }
async function remove(ids) {
  if (await act(async () => { for (const i of ids) await call("DELETE", P(`/plans/${i}`)); })) { V.picked.clear(); draw(); toast(ids.length > 1 ? `已删除 ${ids.length} 条计划` : "已删除计划", () => act(async () => { for (const i of ids) await call("POST", P(`/plans/${i}/restore`)); })); }
}
const options = (list, now) => list.map(([v, n]) => el("option", { value: String(v ?? ""), selected: String(v ?? "") === String(now ?? "") }, n));
const people = (now) => { const a = active().map((p) => [p.id, p.name]); if (now && !a.some(([i]) => i === now)) a.push([now, person(now)]); return [[null, "没有指定"], ...a]; };
const dot = (s) => el("i", { class: "st s-" + s, "aria-hidden": "true" });
/** 圆圈：点一下选状态，手机上不用拖。 */
const mark = (p) => { const b = el("button", { type: "button", class: "ring s-" + p.status, disabled: !live(), "aria-label": `${p.title}：${STN[p.status]}，改状态`, onclick: () => menu(b, ST.map(([k, n]) => ({ text: n, on: p.status === k, run: () => p.status === k || patch(p, { status: k }) }))) }, p.status === "done" ? icon("check") : ""); return b; };
const pri = (n) => n ? el("span", { class: "pri p" + n }, PR[n]) : "";
const when = (p) => p.start || p.due ? el("span", { class: late(p) ? "late" : "dim" }, p.start && p.due && p.start !== p.due ? `${short(p.start)}–${short(p.due)}` : p.due ? `${short(p.due)} 截止` : `${short(p.start)} 开始`, late(p) ? " 已过期" : "") : "";

export function planTab() {
  if (V.pid !== S.pid) Object.assign(V, { pid: S.pid, undo: [], redo: [], q: "", who: "", pr: "", month: null }), V.picked.clear();
  const q = V.q.trim().toLowerCase(), all = S.st.plans, list = all.filter((p) => (!q || (p.title + p.tags.join(" ")).toLowerCase().includes(q)) && (!V.who || String(p.who ?? "none") === V.who) && (!V.pr || String(p.priority) === V.pr));
  const opt = (k) => ([v, n]) => ({ text: n, on: V[k] === v, run: () => { V[k] = v; draw(); } });
  const filter = ib("filter", "筛选", (e) => menu(e.currentTarget, ["处理人", ...[["", "所有人"], ...active().map((p) => [String(p.id), p.name]), ["none", "没有指定"]].map(opt("who")), null, "优先级", ...[["", "全部"], ["3", "高"], ["2", "中"], ["1", "低"]].map(opt("pr"))]), { class: V.who || V.pr ? "on" : "" });
  return [live() ? el("button", { class: "pill", type: "button", onclick: () => editPlan(null) }, icon("plus"), el("span", {}, "添加计划")) : "",
    el("section", { class: "plan" }, el("div", { class: "bar" }, el("div", { class: "scroll", data: { keep: "views" } }, seg("plan", VIEWS, V.view, (k) => { V.view = k; localStorage.setItem("view", k); draw(); }, "视图")),
      el("div", { class: "tools" }, ib("undo", "撤销", () => step(V.undo, V.redo, 0), { disabled: !V.undo.length }), ib("redo", "重做", () => step(V.redo, V.undo, 1), { disabled: !V.redo.length }), filter), search("搜索计划", V.q, (v) => { V.q = v; draw(); })),
      !all.length && V.view !== "table" ? empty("plan", "还没有计划", "写下第一件要做的事，再排上日期和负责的人。", live() ? el("button", { class: "big", onclick: () => editPlan(null) }, "添加计划") : "") : { table, board, list: listView, gantt, cal }[V.view](list))];
}

/* 表格 */
function table(list) {
  const w = live(), ids = list.map((p) => p.id); for (const i of [...V.picked]) if (!ids.includes(i)) V.picked.delete(i);
  const add = async (e) => { e.preventDefault(); const n = e.target.elements.title; if (n.value.trim() && await act(() => call("POST", P("/plans"), { title: n.value }))) $("#addrow")?.focus(); };
  const cell = (p, k, items) => el("select", { disabled: !w, "aria-label": `${p.title} 的${{ status: "状态", who: "处理人", priority: "优先级" }[k]}`, class: k === "status" ? "sel s-" + p.status : "sel", onchange: (e) => patch(p, { [k]: k === "status" ? e.target.value : e.target.value ? Number(e.target.value) : null }) }, options(items, p[k]));
  const date = (p, k) => el("input", { type: "date", disabled: !w, "aria-label": `${p.title} 的${k === "start" ? "开始" : "截止"}日期`, value: p[k] ?? "", class: k === "due" && late(p) ? "late" : "", onchange: async (e) => { if (!await patch(p, { [k]: e.target.value || null })) draw(); } });
  return el("div", {}, V.picked.size ? el("div", { class: "picked" }, el("b", {}, `已选 ${V.picked.size} 条`), el("select", { "aria-label": "批量改状态", onchange: async (e) => { const s = e.target.value; await act(async () => { for (const i of V.picked) await call("PATCH", P(`/plans/${i}`), { status: s }); }); V.picked.clear(); draw(); } }, options([["", "改状态"], ...ST], "")), el("button", { class: "plain bad", onclick: () => remove([...V.picked]) }, "删除")) : "",
    el("div", { class: "scroll group", data: { keep: "table" } }, el("table", { class: "grid sheet-t" }, el("thead", {}, el("tr", {}, el("th", {}, w && list.length ? el("input", { type: "checkbox", class: "tick", "aria-label": "全选", checked: V.picked.size === list.length, onchange: (e) => { V.picked = new Set(e.target.checked ? ids : []); draw(); } }) : ""), ["标题", "状态", "处理人", "优先级", "开始", "截止", "标签"].map((h) => el("th", {}, h)))),
      el("tbody", {}, list.map((p) => el("tr", {}, el("td", {}, w ? el("input", { type: "checkbox", class: "tick", "aria-label": `选中 ${p.title}`, checked: V.picked.has(p.id), onchange: (e) => { e.target.checked ? V.picked.add(p.id) : V.picked.delete(p.id); draw(); } }) : ""), el("td", { class: "title" }, el("button", { class: "file", onclick: () => editPlan(p.id) }, p.title)), el("td", {}, cell(p, "status", ST)), el("td", {}, cell(p, "who", people(p.who))), el("td", {}, cell(p, "priority", [[0, "无"], [1, "低"], [2, "中"], [3, "高"]])), el("td", {}, date(p, "start")), el("td", {}, date(p, "due")), el("td", {}, p.tags.map((t) => el("span", { class: "tag" }, t))))),
        w ? el("tr", {}, el("td", {}, icon("plus", "dim")), el("td", { colspan: "7" }, el("form", { onsubmit: add }, el("input", { id: "addrow", name: "title", class: "plain", placeholder: "写个标题，按回车添加", "aria-label": "新计划标题", maxlength: "120" })))) : ""))));
}

/* 看板 */
let drag = null;
function board(list) {
  const drop = (s, before) => (e) => {
    if (!drag) return; e.preventDefault(); e.stopPropagation();
    const p = drag, col = S.st.plans.filter((x) => x.status === s && x.id !== p.id), i = before ? col.findIndex((x) => x.id === before.id) : col.length; if (before && before.id === p.id) return;
    const a = col[i - 1]?.sort, b = col[i]?.sort, sort = a === undefined ? (b ?? 1024) - 1024 : b === undefined ? a + 1024 : (a + b) / 2;
    patch(p, s === p.status ? { sort } : { status: s, sort });
  };
  return el("div", { class: "scroll", data: { keep: "board" } }, el("div", { class: "board" }, ST.map(([s, n]) => {
    const col = list.filter((p) => p.status === s);
    return el("section", { class: "col", "aria-label": n, ondragover: (e) => { if (drag) { e.preventDefault(); e.currentTarget.classList.add("over"); } }, ondragleave: (e) => { if (!e.currentTarget.contains(e.relatedTarget)) e.currentTarget.classList.remove("over"); }, ondrop: drop(s) },
      el("header", {}, dot(s), el("h3", {}, n), el("span", { class: "dim" }, col.length), live() ? ib("plus", `在${n}里添加`, () => editPlan(null, { status: s })) : ""),
      col.map((p) => { const c = el("article", { class: "kcard", draggable: live() ? "true" : undefined, ondragstart: (e) => { drag = p; c.classList.add("dragging"); e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", p.title); }, ondragend: () => { drag = null; c.classList.remove("dragging"); document.querySelectorAll(".over").forEach((x) => x.classList.remove("over")); }, ondrop: drop(s, p) },
        el("div", { class: "kt" }, mark(p), el("button", { class: "file", onclick: () => editPlan(p.id) }, p.title)), p.tags.length ? el("div", { class: "chips" }, p.tags.map((t) => el("span", { class: "tag" }, t))) : "", p.priority || p.start || p.due || p.talk || p.who ? el("div", { class: "kf" }, pri(p.priority), when(p), p.talk ? el("span", { class: "dim" }, `${p.talk} 条评论`) : "", p.who ? el("span", { class: "end", title: person(p.who) }, face(p.who, null, "s")) : "") : ""); return c; }),
      col.length ? "" : el("p", { class: "dim none" }, "暂无事项"));
  })));
}

/* 列表 */
function listView(list) {
  return el("div", {}, ST.map(([s, n]) => { const g = list.filter((p) => p.status === s); return g.length ? el("details", { class: "sec", open: V["shut" + s] === undefined ? s !== "done" : !V["shut" + s], ontoggle: (e) => { V["shut" + s] = !e.target.open; } }, el("summary", {}, el("h3", { class: "cap" }, n, el("span", {}, g.length)), icon("next")),
    el("ul", { class: "list" }, g.map((p) => el("li", {}, mark(p), el("button", { class: "line", onclick: () => editPlan(p.id) }, el("span", { class: "name" }, el("b", {}, p.title), el("small", {}, p.who ? el("span", {}, person(p.who)) : "", when(p), p.tags.map((t) => el("span", {}, "#" + t)))), pri(p.priority), icon("next", "dim")))))) : ""; }), list.length ? "" : empty("search", "没有符合的计划"));
}

/* 甘特：拖中间改日期，拖两头改长短 */
function gantt(list) {
  const on = list.filter((p) => p.start || p.due).sort((a, b) => span(a)[0] - span(b)[0]), off = list.filter((p) => !p.start && !p.due), w = V.zoom, t = today();
  const from = Math.min(t, ...on.map((p) => span(p)[0])) - 5 * D, to = Math.max(t + 30 * D, ...on.map((p) => span(p)[1])) + 10 * D, n = Math.min(1100, Math.round((to - from) / D) + 1), W = n * w;
  const months = [], days = [];
  for (let i = 0; i < n; i++) { const d = new Date(from + i * D), k = `${d.getUTCFullYear()} 年 ${d.getUTCMonth() + 1} 月`; if (months.at(-1)?.k !== k) months.push({ k, i, c: 0 }); months.at(-1).c++; const wd = d.getUTCDay(); if (w >= 24 || wd === 1) days.push(el("span", { class: "d" + (wd % 6 ? "" : " we") + (from + i * D === t ? " now" : ""), style: { left: i * w + "px", width: (w >= 24 ? w : w * 7) + "px" } }, String(d.getUTCDate()))); }
  const bar = (p) => {
    const [a, b] = span(p), b0 = el("button", { class: `gbar s-${p.status}${late(p) ? " over" : ""}`, title: `${p.title}：${iso(a)} 到 ${iso(b)}`, style: { left: (a - from) / D * w + "px", width: Math.max(w - 2, ((b - a) / D + 1) * w - 2) + "px" } }, el("i", { class: "l" }), el("span", {}, p.title), el("i", { class: "r" }));
    let moved = false;
    b0.onclick = () => { if (!moved) editPlan(p.id); moved = false; };
    if (live()) b0.onpointerdown = (e) => {
      if (e.button) return; const x0 = e.clientX, side = e.target.className, L = b0.offsetLeft, Wd = b0.offsetWidth; let k = 0; moved = false; b0.setPointerCapture(e.pointerId);
      b0.onpointermove = (m) => { k = Math.round((m.clientX - x0) / w); if (side === "l") k = Math.min(k, (b - a) / D); if (side === "r") k = Math.max(k, -(b - a) / D); if (!k && !moved) return; moved = true; b0.classList.add("dragging"); if (side !== "r") b0.style.left = L + k * w + "px"; if (side === "l") b0.style.width = Wd - k * w + "px"; if (side === "r") b0.style.width = Wd + k * w + "px"; };
      const end = (ok) => () => { b0.onpointermove = b0.onpointerup = b0.onpointercancel = null; b0.classList.remove("dragging"); if (!moved) return; if (!ok || !k) return draw(); patch(p, side === "l" ? { start: iso(a + k * D), due: iso(b) } : side === "r" ? { start: iso(a), due: iso(b + k * D) } : { ...(p.start && { start: iso(ms(p.start) + k * D) }), ...(p.due && { due: iso(ms(p.due) + k * D) }) }); };
      b0.onpointerup = end(true); b0.onpointercancel = end(false);
    };
    return b0;
  };
  const box = el("div", { class: "scroll gantt group", data: { keep: "gantt" } }, el("div", { class: "gin", style: { width: `calc(var(--name) + ${W}px)` } },
    el("div", { class: "ghead" }, el("div", { class: "gname" }, "计划"), el("div", { class: "gtime" }, months.map((m) => el("b", { style: { left: m.i * w + "px", width: m.c * w + "px" } }, m.c * w > 70 ? m.k : "")), days)),
    on.map((p) => el("div", { class: "grow" }, el("button", { class: "gname", onclick: () => editPlan(p.id) }, dot(p.status), p.title), el("div", { class: "gtime", style: { backgroundSize: (w >= 24 ? w : w * 7) + "px 100%" } }, el("i", { class: "nowline", style: { left: ((t - from) / D + .5) * w + "px" } }), bar(p))))));
  if (!$(".gantt")) requestAnimationFrame(() => { box.scrollLeft = Math.max(0, (t - from) / D * w - 160); });
  return el("div", {}, el("div", { class: "bar" }, el("p", { class: "dim" }, live() ? "拖动色条改日期，拖两头改长短。" : ""), seg("zoom", [[30, "天"], [9, "周"]], V.zoom, (z) => { V.zoom = z; draw(); }, "时间粒度")),
    on.length ? box : empty("plan", "还没有排了日期的计划", "打开一条计划，填上开始或截止日期。"),
    off.length ? el("div", { class: "undated" }, el("h3", { class: "cap" }, "还没排日期", el("span", {}, off.length)), off.map((p) => el("button", { class: "chip", onclick: () => editPlan(p.id) }, p.title))) : "");
}

/* 日历 */
function cal(list) {
  const t = today(), m = V.month ?? (() => { const d = new Date(t); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1); })(), d = new Date(m), y = d.getUTCFullYear(), mo = d.getUTCMonth(), first = m - ((d.getUTCDay() + 6) % 7) * D, end = Date.UTC(y, mo + 1, 0);
  const to = (k) => () => { V.month = k === 0 ? null : Date.UTC(y, mo + k, 1); draw(); }, weeks = [];
  const on = list.filter((p) => p.start || p.due).sort((a, b) => span(a)[0] - span(b)[0] || span(b)[1] - span(a)[1]);
  for (let s = first; s <= end; s += 7 * D) {
    const lanes = [], hidden = Array(7).fill(0), bars = [];
    for (const p of on) {
      const [a, b] = span(p); if (b < s || a > s + 6 * D) continue;
      const l = Math.max(0, (a - s) / D), r = Math.min(6, (b - s) / D); let k = lanes.findIndex((x) => x < l); if (k < 0) k = lanes.push(-1) - 1; lanes[k] = r;
      if (k > 2) { for (let i = l; i <= r; i++) hidden[i]++; continue; }
      const c = el("button", { class: `cbar s-${p.status}${late(p) ? " over" : ""}`, draggable: live() ? "true" : undefined, title: p.title, style: { gridColumn: `${l + 1} / ${r + 2}`, gridRow: String(k + 2) }, onclick: () => editPlan(p.id), ondragstart: (e) => { drag = p; drag.at = s + l * D; c.classList.add("dragging"); e.dataTransfer.setData("text/plain", p.title); }, ondragend: () => { drag = null; c.classList.remove("dragging"); } }, p.title);
      bars.push(c);
    }
    weeks.push(el("div", { class: "week" }, Array.from({ length: 7 }, (_, i) => { const x = s + i * D, dd = new Date(x); return el("div", { class: "day" + (dd.getUTCMonth() !== mo ? " out" : "") + (x === t ? " now" : ""), style: { gridColumn: String(i + 1) }, ondragover: (e) => { if (drag) e.preventDefault(); }, ondrop: (e) => { if (!drag) return; e.preventDefault(); const k = x - drag.at; if (k) patch(drag, { ...(drag.start && { start: iso(ms(drag.start) + k) }), ...(drag.due && { due: iso(ms(drag.due) + k) }) }); } },
      live() ? el("button", { class: "num", "aria-label": `${dd.getUTCMonth() + 1} 月 ${dd.getUTCDate()} 日，添加计划`, onclick: () => editPlan(null, { due: iso(x) }) }, String(dd.getUTCDate())) : el("span", { class: "num" }, String(dd.getUTCDate())), hidden[i] ? el("button", { class: "more", onclick: () => { const l = on.filter((p) => span(p)[0] <= x && span(p)[1] >= x); const g = sheet(`${dd.getUTCMonth() + 1} 月 ${dd.getUTCDate()} 日`, el("ul", { class: "list" }, l.map((p) => el("li", {}, el("button", { class: "line", onclick: () => { g.close(); editPlan(p.id); } }, dot(p.status), el("span", { class: "name" }, p.title), icon("next", "dim")))))); } }, `+${hidden[i]}`) : ""); }), bars));
  }
  return el("div", { class: "calbox" }, el("div", { class: "bar" }, el("h2", {}, `${y} 年 ${mo + 1} 月`), el("div", { class: "tools" }, ib("back", "上个月", to(-1)), el("button", { class: "plain", onclick: to(0) }, "今天"), ib("next", "下个月", to(1)))), el("div", { class: "cal group" }, el("div", { class: "wk" }, [..."一二三四五六日"].map((x) => el("span", {}, x))), weeks));
}

/* 新建和修改 */
export function editPlan(id, preset = {}) {
  const p = id ? S.st.plans.find((x) => x.id === id) : { title: "", status: "todo", priority: 0, tags: [], start: null, due: null, who: null, notes: "", ...preset }; if (!p) return toast("这条计划已被删除");
  const w = live(), off = { disabled: !w }, one = (name, list, now) => el("select", { name, ...off }, options(list, now));
  const read = (f) => ({ title: f.title.trim(), status: f.status, who: Number(f.who) || null, priority: Number(f.priority), start: f.start || null, due: f.due || null, tags: f.tags.split(/[,，、]/).map((x) => x.trim()).filter(Boolean), notes: f.notes.trim() });
  const run = async (f, d) => {
    const x = read(f); if (!id) { await call("POST", P("/plans"), x); return toast("已添加"); }
    const b = Object.fromEntries(Object.entries(x).filter(([k, v]) => JSON.stringify(v) !== JSON.stringify(p[k])));
    return !Object.keys(b).length || await patch(p, b, "已保存");
  };
  const talk = el("div", { class: "stack" }), tasks = S.st.tasks.filter((t) => t.plan === id);
  const d = sheet(id ? "计划" : "新计划", [group(input("title", { class: "title", value: p.title, maxlength: "120", placeholder: "标题", "aria-label": "标题", ...off }), el("textarea", { name: "notes", rows: 3, value: p.notes, maxlength: "8000", placeholder: "说明", "aria-label": "说明", ...off })),
    group(row("状态", one("status", ST, p.status)), row("处理人", one("who", people(p.who), p.who)), row("优先级", one("priority", [[0, "无"], [1, "低"], [2, "中"], [3, "高"]], p.priority))),
    group(row("开始", el("input", { name: "start", type: "date", value: p.start ?? "", ...off })), row("截止", el("input", { name: "due", type: "date", value: p.due ?? "", ...off })), row("标签", el("input", { name: "tags", value: p.tags.join("，"), placeholder: "用逗号隔开", ...off }))),
    p.ai ? el("p", { class: "dim" }, `由 ${person(p.by)} 用 ${p.ai} 添加`) : "",
    id ? [el("h3", { class: "cap" }, "交给 AI 或同伴的任务"), group(tasks.length ? el("ul", {}, tasks.map((t) => taskLine(t, () => { d.close(); taskSheet(t.id); }))) : "", w ? el("button", { type: "button", class: "line act", onclick: async () => { let r; if (await act(async () => { r = await call("POST", P("/tasks"), { title: p.title, brief: p.notes, plan: id, shared: true }); })) { d.close(); taskSheet(r.id); } } }, icon("ai"), "用这条计划建一个任务") : ""),
      el("h3", { class: "cap" }, "评论"), talk, w ? group(el("button", { type: "button", class: "line act bad", onclick: () => { d.close(); remove([id]); } }, icon("trash"), "删除计划")) : ""] : ""], w ? { run, ok: id ? "保存" : "添加", wide: true } : { wide: true });
  if (!id) return void d.querySelector("[name=title]").focus();
  const comments = async () => {
    const c = await call("GET", P(`/plans/${id}/comments`)).catch(() => []), key = "c" + id;
    talk.replaceChildren(...(c.length ? [el("ol", { class: "list log" }, c.map((x) => el("li", {}, face(x.user, x.name, "s"), el("div", {}, el("div", { class: "by" }, el("b", {}, x.name), x.ai ? aiTag(x.ai) : "", el("time", {}, ago(x.created))), el("div", { class: "text" }, x.text)))))] : []),
      ...(w ? [say({ placeholder: "写评论，用 @称呼 提醒某个人", "aria-label": "评论", maxlength: "4000" }, S.draft[key] ?? "", (v) => { S.draft[key] = v; }, async (v) => { if (!await act(() => call("POST", P(`/plans/${id}/comments`), { text: v }))) return false; delete S.draft[key]; comments(); })] : []));
  };
  comments();
}
