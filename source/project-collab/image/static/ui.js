/* 通用组件：图标、弹窗、提醒、菜单、分段控件。不认识项目数据。 */
export const $ = (q, r = document) => r.querySelector(q);
export function el(tag, props, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props ?? {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith("on")) n.addEventListener(k.slice(2), v);
    else if (k === "style") Object.assign(n.style, v);
    else if (k === "data") Object.assign(n.dataset, v);
    else if (k in n && typeof v !== "string") n[k] = v;
    else if (k === "class") n.className = v;
    else if (k === "value") n.value = v;
    else n.setAttribute(k, v === true ? "" : v);
  }
  n.append(...kids.flat(9).filter((x) => x !== null && x !== undefined && x !== false && x !== ""));
  return n;
}
const ICONS = {
  feed: "M5 4.5h14a2.5 2.5 0 0 1 2.5 2.5v7.5a2.5 2.5 0 0 1-2.5 2.5h-7L7.5 20.5V17H5a2.5 2.5 0 0 1-2.5-2.5V7A2.5 2.5 0 0 1 5 4.5z",
  plan: "M5.5 5h13A2.5 2.5 0 0 1 21 7.5v10a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 17.5v-10A2.5 2.5 0 0 1 5.5 5zM3 10h18M8 3v4M16 3v4",
  task: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM8 12.3l2.8 2.8L16 9.5",
  file: "M3 7.5A2.5 2.5 0 0 1 5.5 5H9l2.2 2.5h7.3A2.5 2.5 0 0 1 21 10v6.5a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 16.5z",
  conf: "M9 11.5a3.7 3.7 0 1 0 0-7.4 3.7 3.7 0 0 0 0 7.4zM2.5 19.8c.5-3.3 3.1-5.3 6.5-5.3s6 2 6.5 5.3M16 4.5a3.6 3.6 0 0 1 0 6.9M18 14.9c1.9.7 3.2 2.4 3.5 4.9",
  home: "M4 4h6.5v6.5H4zM13.5 4H20v6.5h-6.5zM4 13.5h6.5V20H4zM13.5 13.5H20V20h-6.5z",
  plus: "M12 5v14M5 12h14", back: "M15 4.5L7.5 12l7.5 7.5", next: "M9.5 6l6 6-6 6", send: "M12 19V5.5M6 11.5l6-6 6 6", close: "M6.5 6.5l11 11M17.5 6.5l-11 11", check: "M5 12.5l4.5 4.5L19 7.5",
  search: "M10.5 4a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13zM20 20l-4.7-4.7", filter: "M4 7h16M7 12h10M10 17h4", undo: "M8 4.5L4 8.5l4 4M4 8.5h10a5.5 5.5 0 0 1 0 11H9", redo: "M16 4.5l4 4-4 4M20 8.5H10a5.5 5.5 0 0 0 0 11h5",
  share: "M12 15V3.5M8 7l4-3.7L16 7M7.5 11H5.5v9h13v-9h-2", down: "M12 4v11.5M7.5 11.5L12 16l4.5-4.5M5 20h14", ai: "M12 3c.9 5.2 3.3 8 9 9-5.7 1-8.1 3.8-9 9-.9-5.2-3.3-8-9-9 5.7-1 8.1-3.8 9-9z",
  doc: "M7 3h7l5 5v11a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2zM14 3v5h5M8.5 13h7M8.5 16.5h5", image: "M6 4.5h12A2.5 2.5 0 0 1 20.5 7v10a2.5 2.5 0 0 1-2.5 2.5H6A2.5 2.5 0 0 1 3.5 17V7A2.5 2.5 0 0 1 6 4.5zM3.5 16l5-5 4.5 4.5 2.5-2.5 5 4.5M15.5 9h.01",
  cube: "M12 3l8 4.5v9L12 21l-8-4.5v-9zM4 7.5l8 4.5 8-4.5M12 12v9", web: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM3 12h18M12 3c5 5 5 13 0 18M12 3c-5 5-5 13 0 18", edit: "M4.5 19.5h4L19 9l-4-4L4.5 15.5z", trash: "M5 7h14M9.5 7V4.5h5V7M7 7l1 13h8l1-13",
  lock: "M8 11V8a4 4 0 0 1 8 0v3M6.5 11h11v8.5h-11z", link: "M10 14a4 4 0 0 0 5.7 0l3-3A4 4 0 0 0 13 5.3l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1", folder: "M3 7.5A2.5 2.5 0 0 1 5.5 5H9l2.2 2.5h7.3A2.5 2.5 0 0 1 21 10v6.5a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 16.5zM12 11v5M9.5 13.5h5",
  more: "M5.5 12h.01M12 12h.01M18.5 12h.01", out: "M10 4H5.5v16H10M14 8l4 4-4 4M18 12H9.5", chat: "M5 4.5h14a2.5 2.5 0 0 1 2.5 2.5v7.5a2.5 2.5 0 0 1-2.5 2.5h-7L7.5 20.5V17H5a2.5 2.5 0 0 1-2.5-2.5V7A2.5 2.5 0 0 1 5 4.5z", who: "M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4.5 20c.7-3.7 3.6-5.5 7.5-5.5s6.8 1.8 7.5 5.5",
};
export function icon(name, cls = "") {
  const s = document.createElementNS("http://www.w3.org/2000/svg", "svg"), p = document.createElementNS(s.namespaceURI, "path");
  s.setAttribute("viewBox", "0 0 24 24"); s.setAttribute("class", `i i-${name} ${cls}`); s.setAttribute("aria-hidden", "true"); p.setAttribute("d", ICONS[name]); s.append(p); return s;
}
/** 只有图标的圆按钮。 */
export const ib = (name, label, onclick, o = {}) => el("button", { type: "button", title: label, "aria-label": label, ...o, class: "ib " + (o.class ?? ""), onclick }, icon(name));

const calm = matchMedia("(prefers-reduced-motion:reduce)");
/** 切换画面时让选中块滑过去。 */
export function morph(fn) { if (document.startViewTransition && !calm.matches && !document.hidden) document.startViewTransition(fn); else fn(); }

let toastTimer;
export function toast(msg, undo) {
  const t = $("#toast"); (tops().at(-1) ?? document.body).append(t);
  t.replaceChildren(el("span", {}, msg), undo ? el("button", { type: "button", onclick: () => { t.className = ""; undo(); } }, "撤销") : "");
  t.className = "on"; clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.className = ""; }, undo ? 7000 : 3200);
}
export async function copy(text, btn, said = "已拷贝") {
  let ok = true;
  try { await navigator.clipboard.writeText(text); }
  catch { const t = el("textarea", { value: text, class: "off" }); (btn?.closest("dialog") ?? document.body).append(t); t.select(); ok = document.execCommand("copy"); t.remove(); }
  toast(ok ? said : "没拷贝成功，请手动选中");
}

/* ---- 弹窗 */
const tops = () => [...document.querySelectorAll("dialog[open]:not(.out)")];
let closed = () => {};
export const onClosed = (fn) => { closed = fn; };
export const closeAll = () => document.querySelectorAll("dialog,.pop").forEach((d) => d.remove());
let ids = 0;
/** 从下往上滑的一页。给了 run 就是表单：左边取消，右边提交；没给就只有“完成”。 */
export function sheet(title, body, o = {}) {
  const id = "f" + ++ids, err = el("p", { class: "err", role: "alert" }), done = el("button", { class: "do", type: o.run ? "submit" : "button", form: o.run ? id : undefined, onclick: o.run ? undefined : () => d.shut() }, o.run ? o.ok ?? "保存" : "完成");
  const head = el("header", {}, el("i", { class: "grab" }), el("span", {}, o.run ? el("button", { type: "button", class: "plain", onclick: () => d.shut() }, "取消") : ""), el("h2", {}, title), el("span", {}, done));
  const box = el(o.run ? "form" : "div", { class: "in", id }, err, body), d = el("dialog", { class: "sheet " + (o.wide ? "wide" : ""), "aria-label": title }, head, box);
  let dirty = false, busy = false;
  d.shut = () => { if (d.classList.contains("out")) return; d.style.transform = ""; d.classList.add("out"); setTimeout(() => d.close(), calm.matches ? 0 : 200); };
  const leave = async () => { if (busy) return; if (!dirty || !o.run || await sure("放弃刚才填的内容？", "", "放弃", "继续填写")) d.shut(); };
  if (o.run) box.addEventListener("submit", async (e) => {
    e.preventDefault(); if (busy) return; busy = done.disabled = true; err.textContent = "";
    try { if (await o.run(Object.fromEntries(new FormData(box)), d) !== false) d.shut(); } catch (x) { err.textContent = x.message; box.scrollTop = 0; }
    busy = done.disabled = false;
  });
  d.addEventListener("input", () => { dirty = true; });
  d.addEventListener("cancel", (e) => { e.preventDefault(); leave(); });
  d.addEventListener("click", (e) => { if (e.target === d) leave(); });
  d.addEventListener("close", () => { if (d.contains($("#toast"))) document.body.append($("#toast")); d.remove(); closed(); });
  head.addEventListener("pointerdown", (e) => {      // 按住标题往下拉就关
    if (e.button || e.target.closest("button")) return; const y = e.clientY; let k = 0; head.setPointerCapture(e.pointerId);
    head.onpointermove = (m) => { k = Math.max(0, m.clientY - y); d.style.transform = `translateY(${k}px)`; };
    head.onpointerup = head.onpointercancel = () => { head.onpointermove = head.onpointerup = head.onpointercancel = null; d.style.transform = ""; if (k > 110) leave(); };
  });
  document.body.append(d); d.showModal(); return d;
}
/** 居中的提醒，回答是或否。 */
export function sure(title, text, yes, no = "取消") {
  return new Promise((ok) => {
    const end = (v) => () => { d.close(); ok(v); };
    const d = el("dialog", { class: "ask", role: "alertdialog", "aria-label": title }, el("h2", {}, title), text ? el("p", {}, text) : "", el("div", {}, el("button", { type: "button", onclick: end(false) }, no), el("button", { type: "button", class: "bad", onclick: end(true) }, yes)));
    d.addEventListener("cancel", (e) => { e.preventDefault(); end(false)(); }); d.addEventListener("close", () => d.remove());
    document.body.append(d); d.showModal();
  });
}
/** 弹出菜单。items：{ text, icon, run, bad, on } 或 "标题" 或 null（分隔线）。 */
export function menu(at, items) {
  const was = $(".pop"); was?.remove(); if (was?.at === at) return;
  const m = el("div", { class: "pop", role: "menu" }, items.filter((x) => x !== false && x !== undefined && x !== "").map((x) => x === null ? el("hr") : typeof x === "string" ? el("small", {}, x)
    : el("button", { type: "button", role: x.on === undefined ? "menuitem" : "menuitemradio", "aria-checked": x.on === undefined ? undefined : String(x.on), class: x.bad ? "bad" : "", onclick: () => { end(); x.run(); } }, x.on === undefined ? "" : icon("check", x.on ? "" : "none"), el("span", {}, x.text), x.icon ? icon(x.icon) : "")));
  m.at = at; const end = () => { m.remove(); removeEventListener("pointerdown", out, true); removeEventListener("scroll", end, true); removeEventListener("resize", end); };
  const out = (e) => { if (!m.isConnected || (!m.contains(e.target) && !at.contains(e.target))) end(); };
  (at.closest("dialog") ?? document.body).append(m);
  const r = at.getBoundingClientRect(), w = m.offsetWidth, h = m.offsetHeight, up = r.bottom + h + 12 > innerHeight && r.top > h + 12;
  Object.assign(m.style, { left: Math.max(8, Math.min(innerWidth - w - 8, r.right - w < 8 ? r.left : r.right - w)) + "px", top: Math.max(8, up ? r.top - h - 6 : Math.min(r.bottom + 6, innerHeight - h - 8)) + "px" }); if (up) m.classList.add("up");
  m.addEventListener("keydown", (e) => { const b = [...m.querySelectorAll("button")], i = b.indexOf(document.activeElement); if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); end(); at.focus(); } else if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); b.at((i + (e.key === "ArrowDown" ? 1 : -1)) % b.length).focus(); } });
  addEventListener("pointerdown", out, true); addEventListener("scroll", end, true); addEventListener("resize", end); m.querySelector("button")?.focus({ preventScroll: true });
}

/* ---- 表单和小件 */
export const input = (name, o = {}) => el("input", { name, required: true, ...o });
/** 一行：左边名称，右边控件。 */
export const row = (label, control, hint) => el("label", { class: "frow" }, el("span", {}, label, hint ? el("small", {}, hint) : ""), control);
export const sw = (label, o, hint) => row(label, el("input", { type: "checkbox", role: "switch", class: "sw", ...o }), hint);
export const group = (...kids) => el("div", { class: "group" }, kids);
export const seg = (key, items, now, pick, label) => el("div", { class: "seg", role: "group", "aria-label": label }, items.map(([k, n]) => el("button", { type: "button", "aria-pressed": String(k === now), style: k === now ? { viewTransitionName: "seg-" + key } : undefined, onclick: () => { if (k !== now) morph(() => pick(k)); } }, n)));
export const empty = (name, title, text, btn) => el("div", { class: "empty" }, icon(name), el("b", {}, title), text ? el("p", {}, text) : "", btn);
export const search = (label, value, set) => el("label", { class: "find" }, icon("search"), el("input", { type: "search", placeholder: label, "aria-label": label, value, oninput: (e) => { set(e.target.value); const n = $(".main .find input"), k = n.value.length; n.focus(); n.setSelectionRange(k, k); } }));
/** 像发信息那样的一行：回车发送，手机上点箭头。 */
export function say(o, value, keep, send) {
  const t = el("textarea", { rows: 1, ...o, value, oninput: () => { keep(t.value); fit(); }, onkeydown: (e) => { if (e.key === "Enter" && !e.shiftKey && !e.isComposing && matchMedia("(hover:hover)").matches) { e.preventDefault(); go(); } } });
  const b = ib("send", "发送", () => go(), { class: "send" }), fit = () => { t.style.height = "auto"; if (t.scrollHeight) t.style.height = Math.min(180, t.scrollHeight) + "px"; b.disabled = !t.value.trim(); };
  const go = async () => { const v = t.value.trim(); if (!v || b.disabled) return; b.disabled = true; if (await send(v) === false) b.disabled = false; };
  requestAnimationFrame(fit); b.disabled = !value; return el("div", { class: "say" }, t, b);
}
export function show(text, label) { const b = el("button", { type: "button", class: "plain", onclick: () => copy(text, b) }, "拷贝"); return el("div", { class: "code" }, el("div", {}, el("b", {}, label ?? ""), b), el("pre", {}, text)); }
