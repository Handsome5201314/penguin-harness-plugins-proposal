// 协作项目只在这台公司电脑上运行，所以只有在本机打开公司后台时才能嵌进来。
const note = document.getElementById("note"), here = location.hostname, base = `http://${here}:18792/`;
const say = (title, text, again) => {
  const h = document.createElement("h1"), p = document.createElement("p"), b = document.createElement("button");
  h.textContent = title; p.textContent = text; b.textContent = "再试一次"; b.onclick = open;
  note.replaceChildren(h, p, ...(again ? [b] : []));
};
async function open() {
  if (here !== "localhost" && here !== "127.0.0.1") return say("请在公司电脑上打开", "协作项目还没有开放公网，现在只有公司那台电脑能用。");
  // 只看它有没有在运行，读不到内容也没关系
  try { await fetch(base + "healthz", { mode: "no-cors", cache: "no-store", signal: AbortSignal.timeout(6000) }); }
  catch { return say("协作项目没有在运行", "请在 Docker 里启动 project-collab，再回来试。", true); }
  const f = document.createElement("iframe");
  f.src = base; f.title = "协作项目"; f.allow = "clipboard-write; fullscreen";
  document.body.replaceChildren(f);
}
open();
