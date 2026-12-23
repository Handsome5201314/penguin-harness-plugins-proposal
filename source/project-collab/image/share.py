"""给外人看的只读页面，也用来在项目里直接打开模型和文档。所有文字先转义，文档带不进标签。"""
import html, re, time, zipfile
from urllib.parse import quote
from store import Err

KIND = {"model": "3D 模型", "doc": "文档", "page": "网页", "image": "图片", "pdf": "PDF"}
CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"
# 上传的网页在隔离环境里打开：能动，但拿不到登录状态，也不能联网
BOXED = "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' blob:; worker-src blob:; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; base-uri 'none'; form-action 'none'; frame-ancestors 'self'"
PARTS = {"model.json": "application/json", "model.bin.gz": "application/octet-stream"}
esc = lambda s: html.escape(s, quote=True)


def stem(name):
    return name.rpartition(".")[0] or name


def part(path, name):
    """.3dz 是一个压缩包，里面只有 model.json 和 model.bin.gz。"""
    try:
        with zipfile.ZipFile(path) as z:
            if name not in PARTS or z.getinfo(name).file_size > 40 * 1024 * 1024:
                raise KeyError
            return z.read(name)
    except (KeyError, zipfile.BadZipFile, OSError, RuntimeError, NotImplementedError):
        raise Err(404, "这个模型文件打不开")


def inline(s):
    codes = []
    s = re.sub(r"`([^`]+)`", lambda m: codes.append(m[1]) or f"\x01{len(codes) - 1}\x01", s.replace("\x01", ""))
    s = re.sub(r"\[([^\]]+)\]\((https?://[^\s)]+)\)", r'<a href="\2" target="_blank" rel="noopener noreferrer nofollow">\1</a>', esc(s))
    s = re.sub(r"\*\*(.+?)\*\*", r"<strong>\1</strong>", s)
    return re.sub("\x01(\\d+)\x01", lambda m: f"<code>{esc(codes[int(m[1])])}</code>", s)


ITEM, RULE = re.compile(r"( *)(?:([-*+])|(\d+)[.)]) +(.*)$"), re.compile(r" *(?:-{3,}|\*{3,}) *$")
SPECIAL = re.compile(r"#{1,6} |>|```| *\||" + ITEM.pattern + "|" + RULE.pattern)


def markdown(src):
    L, out, i = re.sub(r"\r\n?", "\n", src).replace("\t", "    ").split("\n"), [], 0
    at = lambda n: L[n] if n < len(L) else ""

    def items(level=0):
        nonlocal i
        first = ITEM.match(L[i])
        depth, ordered = len(first[1]), bool(first[3])
        h = f'<ol start="{int(first[3][:9])}">' if ordered else "<ul>"
        while i < len(L):
            m = ITEM.match(L[i])
            if not m or len(m[1]) < depth or bool(m[3]) != ordered:
                break
            i += 1
            b = inline(m[4])
            while i < len(L):
                n = ITEM.match(L[i])
                if n and len(n[1]) > depth and level < 20:
                    b += items(level + 1)
                elif not n and re.match(r" +\S", L[i]):
                    b += "<br>" + inline(L[i].strip())
                    i += 1
                else:
                    break
            h += f"<li>{b}</li>"
            if not at(i).strip() and ITEM.match(at(i + 1)):
                i += 1
        return h + ("</ol>" if ordered else "</ul>")

    while i < len(L):
        l = L[i]
        h = re.match(r"(#{1,6}) +(.*)$", l)
        if not l.strip():
            i += 1
        elif h:
            out.append(f"<h{len(h[1])}>{inline(h[2])}</h{len(h[1])}>")
            i += 1
        elif l.startswith("```"):
            i, c = i + 1, []
            while i < len(L) and not L[i].startswith("```"):
                c.append(L[i])
                i += 1
            i += 1
            out.append(f"<pre>{esc(chr(10).join(c))}</pre>")
        elif RULE.match(l):
            out.append("<hr>")
            i += 1
        elif l.startswith(">"):
            q = []
            while at(i).startswith(">"):
                q.append(inline(re.sub(r"^> ?", "", L[i])))
                i += 1
            out.append(f"<blockquote>{'<br>'.join(q)}</blockquote>")
        elif re.match(r" *\|", l):
            rows = []
            while re.match(r" *\|", at(i)):
                rows.append([c.strip() for c in re.sub(r"^\||\|$", "", L[i].strip()).split("|")])
                i += 1
            head = len(rows) > 1 and all(re.fullmatch(r":?-+:?", c) for c in rows[1])
            tr = lambda r, t: "<tr>" + "".join(f"<{t}>{inline(c)}</{t}>" for c in r) + "</tr>"
            out.append('<div class="wide"><table>' + "".join(tr(r, "th" if head and n == 0 else "td") for n, r in enumerate(rows) if not (head and n == 1)) + "</table></div>")
        elif ITEM.match(l):
            out.append(items())
        else:
            p = [inline(l.strip())]
            i += 1
            while at(i).strip() and not SPECIAL.match(L[i]):
                p.append(inline(L[i].strip()))
                i += 1
            out.append(f"<p>{'<br>'.join(p)}</p>")
    return "\n".join(out)


def page(title, body, cls="", more=""):
    return (f'<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><meta name="robots" content="noindex">'
            f'<title>{esc(title)}</title><link rel="icon" href="data:,"><link rel="stylesheet" href="/a/share.css">{more}</head><body class="{cls}">{body}</body></html>')


GONE = page("链接打不开", '<div class="gate"><h1>这个链接打不开了</h1><p>可能已经关闭、过期，或者没有复制完整。请找发链接给你的人再要一次。</p></div>')


def gate(token, wrong=""):
    return page("请输入访问码", f'<form class="gate" method="post" action="/s/{token}/code"><h1>请输入访问码</h1><p>访问码在发给你的消息里，共 6 位数字。</p><label for="code">访问码</label>'
                f'<input id="code" name="code" inputmode="numeric" autocomplete="one-time-code" maxlength="6" required autofocus>{f"""<p class="bad" role="alert">{esc(wrong)}</p>""" if wrong else ""}<button>打开</button></form>')


def front(x):
    from store import kind
    t = x["token"]
    rows = "".join(f'<li><a href="/s/{t}/i/{r["id"]}"><span class="kind">{KIND[kind(r)]}</span><strong>{esc(stem(r["name"]))}</strong>{f"""<span class="note">{esc(r["note"])}</span>""" if r["note"] else ""}</a></li>' for r in x["items"])
    d = time.gmtime(x["expires"] + 8 * 3600) if x["expires"] else None
    return page(x["title"], f'<header><h1>{esc(x["title"])}</h1>{"<p>" + esc(x["intro"]).replace(chr(10), "<br>") + "</p>" if x["intro"] else ""}</header>'
                f'<ul class="items">{rows or "<li>内容已经收回了。</li>"}</ul><footer>只能查看{f"，{d.tm_year}年{d.tm_mon}月{d.tm_mday}日前有效" if d else ""}</footer>')


def show(k, r, src, path, back=None):
    """一项内容的页面。src 是它的文件地址，结尾带斜线。"""
    t = esc(stem(r["name"]))
    nav = (f'<nav><a href="{back}">‹ 返回</a>' if back else "<nav>") + f"<span>{t}</span></nav>"
    f = src + quote(r["name"])
    if k == "model":
        return page(stem(r["name"]), f'{nav}<main id="stage" data-src="{src}"><canvas aria-label="{t}，可以拖动旋转"></canvas><p id="msg">正在打开模型…</p>'
                    '<div id="tools" hidden><label>拆开看<input id="apart" type="range" min="0" max="100" value="0"></label><button id="spin" type="button" aria-pressed="true">自动转</button><button id="reset" type="button">复位</button>'
                    f'<button id="list" type="button" aria-expanded="false" aria-controls="parts">零件</button></div><div id="parts" hidden></div></main>{"<p class=under>" + esc(r["note"]) + "</p>" if r["note"] else ""}', "full", '<script src="/a/view.js" defer></script>')
    if k == "doc":
        return page(stem(r["name"]), f'{nav}<article>{markdown(path.read_bytes()[:2_000_000].decode("utf-8", "replace"))}</article>')
    if k == "page":
        return page(stem(r["name"]), f'{nav}<iframe title="{t}" src="{f}" sandbox="allow-scripts" allow="fullscreen"></iframe>', "full")
    if k == "image":
        return page(stem(r["name"]), f'{nav}<img class="pic" src="{f}" alt="{t}">')
    return page(stem(r["name"]), f'{nav}<div class="gate"><h1>{t}</h1><p>PDF 会在新页面打开。微信里打不开时，点右上角选“在浏览器打开”。</p><a class="btn" href="{f}">打开 PDF</a></div>')
