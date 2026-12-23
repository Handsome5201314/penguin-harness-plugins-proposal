"""协作项目的网页服务。只听容器端口，由 compose 绑到公司电脑本机。"""
import asyncio, contextlib, hmac, json, logging, os, re, secrets, time
from collections import defaultdict, deque
from pathlib import Path
from urllib.parse import parse_qs, quote, urlsplit
from starlette.applications import Starlette
from starlette.concurrency import run_in_threadpool as bg
from starlette.requests import ClientDisconnect
from starlette.responses import FileResponse, HTMLResponse, JSONResponse, RedirectResponse, Response
from starlette.routing import Route
import aiport, share
from store import DATA, Err, MAX_FILE, Store, kind

HERE = Path(__file__).parent / "static"
SITE = os.environ.get("COLLAB_SITE", "").rstrip("/")  # 公网网址，空着就只在本机；填了才认这个网址和网关写的来源
HOSTS = {"localhost", "127.0.0.1"} | ({urlsplit(SITE).hostname} if SITE else set())
PROXY = bool(SITE)
BACKUP = os.environ.get("COLLAB_BACKUP")
FRAME = os.environ.get("COLLAB_FRAME", "")  # 公司后台的本机网址：只在本机打开时允许嵌进应用中心
log = logging.getLogger("uvicorn.error")
S = Store(DATA)
CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'"
hits = defaultdict(deque)


def limit(key, n, secs, add=True):
    q, t = hits[key], time.monotonic()
    while q and t - q[0] > secs:
        q.popleft()
    if len(q) >= n:
        raise Err(429, "太频繁了，过一会儿再试")
    if add:
        q.append(t)
    if len(hits) > 5000:
        for k in [k for k, v in hits.items() if not v or t - v[-1] > 3600]:
            del hits[k]


def ip(r):
    f = r.headers.get("x-forwarded-for") if PROXY else None
    return f.split(",")[-1].strip() if f else (r.client.host if r.client else "?")


def https(r):
    return r.headers.get("x-forwarded-proto") == "https"


def cookie(r):
    return "__Host-collab" if https(r) else "collab"


async def body(r, top=300_000):
    out = bytearray()
    async for c in r.stream():
        out += c
        if len(out) > top:
            raise Err(413, "内容太长了")
    try:
        b = json.loads(out or b"{}")
    except ValueError:
        raise Err(400, "格式不对")
    return b


# 方法、地址、要不要登录、做什么（s=数据，w=谁，b=内容，g=地址里的数字）
P = r"/api/p/(\d+)"
R = [
    ("GET", P, lambda s, w, b, p: s.state(w, p)),
    ("GET", P + "/rev", lambda s, w, b, p: (s.role(w, p), s.one("SELECT rev FROM projects WHERE id=?", p))[1]),
    ("POST", "/api/projects", lambda s, w, b: s.new_project(w, b)),
    ("PATCH", P, lambda s, w, b, p: s.edit_project(w, p, b)),
    ("POST", P + "/invite", lambda s, w, b, p: s.invite(w, p)),
    ("DELETE", P + "/invite", lambda s, w, b, p: s.stop_invites(w, p)),
    ("POST", P + r"/members/(\d+)/(approve|remove|role)", lambda s, w, b, p, u, a: s.member(w, p, u, a, b)),
    ("POST", r"/api/users/(\d+)/reset", lambda s, w, b, u: s.reset_link(w, u)),
    ("POST", P + "/keys", lambda s, w, b, p: s.new_key(w, p, b)),
    ("DELETE", P + r"/keys/(\d+)", lambda s, w, b, p, i: s.drop_key(w, p, i)),
    ("POST", P + "/feed", lambda s, w, b, p: s.post(w, p, b)),
    ("DELETE", P + r"/feed/(\d+)", lambda s, w, b, p, i: s.drop_post(w, p, i)),
    ("POST", P + "/plans", lambda s, w, b, p: s.new_plan(w, p, b)),
    ("PATCH", P + r"/plans/(\d+)", lambda s, w, b, p, i: s.edit_plan(w, p, i, b)),
    ("DELETE", P + r"/plans/(\d+)", lambda s, w, b, p, i: s.drop_plan(w, p, i)),
    ("POST", P + r"/plans/(\d+)/restore", lambda s, w, b, p, i: s.drop_plan(w, p, i, True)),
    ("GET", P + r"/plans/(\d+)/comments", lambda s, w, b, p, i: s.comments(w, p, i)),
    ("POST", P + r"/plans/(\d+)/comments", lambda s, w, b, p, i: s.comment(w, p, i, b)),
    ("POST", P + "/tasks", lambda s, w, b, p: s.new_task(w, p, b)),
    ("GET", P + r"/tasks/(\d+)", lambda s, w, b, p, i: s.read_task(w, p, i)),
    ("PATCH", P + r"/tasks/(\d+)", lambda s, w, b, p, i: s.edit_task(w, p, i, b)),
    ("POST", P + r"/tasks/(\d+)/claim", lambda s, w, b, p, i: s.claim(w, p, i)),
    ("POST", P + r"/tasks/(\d+)/release", lambda s, w, b, p, i: s.release(w, p, i)),
    ("POST", P + r"/tasks/(\d+)/log", lambda s, w, b, p, i: s.progress(w, p, i, b)),
    ("POST", P + r"/tasks/(\d+)/submit", lambda s, w, b, p, i: s.submit(w, p, i, b)),
    ("POST", P + r"/tasks/(\d+)/accept", lambda s, w, b, p, i: s.decide(w, p, i, True, b)),
    ("POST", P + r"/tasks/(\d+)/return", lambda s, w, b, p, i: s.decide(w, p, i, False, b)),
    ("POST", P + r"/tasks/(\d+)/cancel", lambda s, w, b, p, i: s.cancel(w, p, i)),
    ("POST", P + "/folders", lambda s, w, b, p: s.new_folder(w, p, b)),
    ("PATCH", P + r"/assets/(\d+)", lambda s, w, b, p, i: s.edit_asset(w, p, i, b)),
    ("POST", P + "/shares", lambda s, w, b, p: s.new_share(w, p, b)),
    ("DELETE", P + r"/shares/(\d+)", lambda s, w, b, p, i: s.close_share(w, p, i)),
    ("DELETE", P + r"/assets/(\d+)", lambda s, w, b, p, i: s.drop_asset(w, p, i)),
    ("POST", P + r"/assets/(\d+)/restore", lambda s, w, b, p, i: s.drop_asset(w, p, i, True)),
]
R = [(m, re.compile(x), f) for m, x, f in R]


def reply(x=None, code=200):
    return JSONResponse({"ok": True} if x is None else x, code)


def signed(r, token, extra=None):
    out = reply(extra)
    out.set_cookie(cookie(r), token, max_age=30 * 86400, httponly=True, samesite="lax", secure=https(r), path="/")
    return out


async def api(r):
    path, tok = r.url.path, r.cookies.get(cookie(r))
    if r.method not in ("GET", "HEAD"):
        # 浏览器只有同源网页才带得上这个标记，别的网站借不了登录状态
        if r.headers.get("x-collab") != "1" or (r.headers.get("origin") and urlsplit(r.headers["origin"]).netloc != r.headers.get("host")):
            raise Err(403, "请从协作项目的页面操作")
    w = await bg(S.tx, S.who, tok) if tok else None
    up = re.fullmatch(P + "/assets", path)
    if up and r.method == "POST":
        if not w:
            raise Err(401, "请先登录")
        return await upload(r, w, int(up[1]))
    b = await body(r) if r.method in ("POST", "PATCH", "DELETE") else {}
    if not isinstance(b, dict):
        raise Err(400, "格式不对")
    if path == "/api/me" and r.method == "GET":
        if not w:
            return reply({"user": None, "setup": await bg(S.tx, S.empty) and local(r), "site": SITE})
        return reply({"user": {"id": w.id, "name": w.name, "admin": w.admin}, "projects": await bg(S.tx, S.projects, w), "site": SITE})
    if r.method == "POST":
        if path == "/api/setup":
            if not local(r):
                raise Err(403, "请在公司电脑上打开，建立管理员")
            t = await bg(S.tx, S.setup, b)
            await bg(bridge)
            return signed(r, t)
        if path == "/api/login":
            k = ("login", ip(r), str(b.get("name"))[:40].lower())
            limit(k, 8, 600, False), limit(("login", ip(r)), 40, 600, False)
            try:
                return signed(r, await bg(S.tx, S.login, b))
            except Err:
                limit(k, 99, 600), limit(("login", ip(r)), 999, 600)
                raise
        if path == "/api/invite":
            limit(("link", ip(r)), 60, 600)
            return reply(await bg(S.tx, S.invite_info, b.get("token")))
        if path == "/api/join":
            limit(("join", ip(r)), 30, 3600)
            x = await bg(S.tx, S.join, w, b)
            t = x.pop("session")
            return signed(r, t, x) if t else reply(x)
        if path == "/api/reset":
            limit(("link", ip(r)), 60, 600)
            return signed(r, await bg(S.tx, S.reset, b))
    if not w:
        raise Err(401, "请先登录")
    if r.method == "POST" and path == "/api/logout":
        await bg(S.tx, S.logout, tok)
        out = reply()
        out.delete_cookie(cookie(r), path="/", secure=https(r), httponly=True, samesite="lax")
        return out
    if r.method == "POST" and path == "/api/password":
        limit(("pw", w.id), 8, 600)
        return signed(r, await bg(S.tx, S.change_password, w, b))
    if r.method != "GET":
        limit(("write", w.id), 240, 60)
    at = re.fullmatch(P + "(/rev)?", path)
    if at and r.method == "GET":
        await bg(S.scan, int(at[1]))
    for m, x, f in R:
        g = x.fullmatch(path)
        if g and m == r.method:
            return reply(await bg(S.tx, f, S, w, b, *[int(v) if v.isdigit() else v for v in g.groups()]))
    raise Err(404, "没有这个地址")


def local(r):
    """第一次建管理员只能在公司电脑本机；经公网转来的请求都带 X-Forwarded-*。"""
    return (r.url.hostname in ("localhost", "127.0.0.1")) and not any(k.startswith("x-forwarded") for k in r.headers.keys())


async def upload(r, w, p):
    q = r.query_params
    parent = int(q["parent"]) if q.get("parent", "").isdigit() else None
    only, name = q.get("admin") == "1", q.get("name", "")
    size = r.headers.get("content-length", "")
    await bg(S.tx, S.can_upload, w, p, parent, name, int(size) if size.isdigit() else 0, only)
    limit(("up", w.id), 60, 600)
    tmp, n = S.root / ".tmp" / secrets.token_hex(8), 0
    try:
        with tmp.open("wb") as f:
            async for c in r.stream():
                n += len(c)
                if n > MAX_FILE:
                    raise Err(413, "单个文件最多 30 MB")
                f.write(c)
        return reply(await bg(S.tx, S.add_file, w, p, parent, name, tmp, only))
    finally:
        tmp.unlink(missing_ok=True)


SHOW = {"png": "image/png", "jpg": "image/jpeg", "jpeg": "image/jpeg", "gif": "image/gif", "webp": "image/webp", "pdf": "application/pdf", "html": "text/html; charset=utf-8", "htm": "text/html; charset=utf-8",
        **{k: "text/plain; charset=utf-8" for k in ("txt", "md", "csv", "json", "log", "py", "js", "ts", "css", "yaml", "yml")}}


def send(path, name, down=False, box=False):
    ext = name.rpartition(".")[2].lower()
    show = ext in SHOW and not down
    h = {"Content-Disposition": f"{'inline' if show else 'attachment'}; filename*=UTF-8''{quote(name)}", "Cache-Control": "private, no-store"}
    if ext != "pdf":
        h["Content-Security-Policy"] = share.BOXED if box else share.BOXED.replace("frame-ancestors 'self'", "frame-ancestors 'none'")
    return FileResponse(path, media_type=SHOW[ext] if show else "application/octet-stream", headers=h)


def html(x, code=200):
    return HTMLResponse(x, code, {"Content-Security-Policy": share.CSP, "Permissions-Policy": "camera=(), microphone=(), geolocation=()"})


async def member_file(r):
    tok = r.cookies.get(cookie(r))
    w = await bg(S.tx, S.who, tok) if tok else None
    if not w:
        raise Err(401, "请先登录")
    p, i = r.path_params["p"], r.path_params["i"]
    a = await bg(S.tx, S.asset, w, p, i, False)
    return a, await bg(S.tx, S.real, p, i)


async def file(r):
    a, path = await member_file(r)
    return send(path, a["name"], r.query_params.get("dl") == "1")


async def view(r):
    """在项目里直接看模型和文档。"""
    a, path = await member_file(r)
    n = r.path_params.get("n")
    if n:
        return Response(await bg(share.part, path, n), media_type=share.PARTS[n], headers={"Cache-Control": "private, no-store"})
    if kind(a) not in ("model", "doc"):
        raise Err(404, "没有这个地址")
    return html(await bg(share.show, kind(a), a, f"/view/{a['project']}/{a['id']}/", path))


async def outside(r):
    """只读分享。只回答打开中的链接，不认登录状态。"""
    t, rest = r.path_params["t"], r.path_params.get("x")
    limit(("share", ip(r)), 600, 60)
    x = await bg(S.tx, S.find_share, t)
    if not x:
        return html(share.GONE, 404)
    home, name = f"/s/{t}/", f"ps_{x['id']}"
    if rest is None:
        return RedirectResponse(home, 302)
    if x["code"] and not hmac.compare_digest(r.cookies.get(name, "").encode(), x["pass"].encode()):
        if r.method != "POST" or rest != "code":
            return html(share.gate(t), 403 if rest.startswith("f/") else 200)
        try:
            limit(("code", x["id"]), 10, 600, False)
        except Err:
            return html(share.gate(t, "输错次数太多，请 10 分钟后再试。"), 429)
        raw = bytearray()
        async for c in r.stream():
            raw += c
            if len(raw) > 1000:
                raise Err(413, "内容太长了")
        given = re.sub(r"[^0-9]", "", (parse_qs(raw.decode("latin1")).get("code") or [""])[0])
        if not hmac.compare_digest(given, x["code"]):
            limit(("code", x["id"]), 99, 600)
            return html(share.gate(t, "访问码不对，请再看一下。"), 403)
        out = RedirectResponse(home, 303)
        out.set_cookie(name, x["pass"], max_age=30 * 86400, httponly=True, samesite="lax", secure=https(r), path=home)
        return out
    if r.method == "POST":
        return RedirectResponse(home, 303)
    if rest == "":
        if r.method == "GET":
            await bg(S.tx, S.opened, x["id"])
        return html(share.front(x))
    m = re.fullmatch(r"(i|f)/([0-9]{1,12})(?:/([^/]+))?", rest)
    a = m and next((a for a in x["items"] if a["id"] == int(m[2])), None)
    if not a or (m[1] == "f") != bool(m[3]):
        return html(share.GONE, 404)
    try:
        path, k = await bg(S.tx, S.real, x["project"], a["id"]), kind(a)
        if m[1] == "i":
            return html(await bg(share.show, k, a, f"{home}f/{a['id']}/", path, home))
        if k == "model":
            return Response(await bg(share.part, path, m[3]), media_type=share.PARTS[m[3]], headers={"Cache-Control": "private, max-age=300"})
    except Err:
        return html(share.GONE, 404)
    if m[3] != a["name"] or k == "doc":
        return html(share.GONE, 404)
    return send(path, a["name"], box=True)


async def ai(r):
    if r.method != "POST":
        return Response(status_code=405, headers={"Allow": "POST"})
    if r.headers.get("origin") and urlsplit(r.headers["origin"]).netloc != r.headers.get("host"):
        raise Err(403, "来源不对")
    k = r.headers.get("authorization", "")
    limit(("mcpbad", ip(r)), 60, 600, False)
    w = await bg(S.tx, S.by_key, k[7:].strip()) if k[:7].lower() == "bearer " else None
    if not w:
        limit(("mcpbad", ip(r)), 999, 600)
        return JSONResponse({"error": "接入信息无效或已停用，请在项目里重新生成"}, 401, headers={"WWW-Authenticate": "Bearer"})
    limit(("mcp", k), 180, 60)
    await bg(S.scan, w.project)
    out = await bg(aiport.handle, S, w, await body(r, 1_500_000))
    return Response(status_code=202) if out is None else JSONResponse(out)


async def page(r):
    return FileResponse(HERE / "index.html", headers={"Cache-Control": "no-cache"})


STATIC = {"app.js": "text/javascript", "ui.js": "text/javascript", "views.js": "text/javascript", "style.css": "text/css", "view.js": "text/javascript", "share.css": "text/css", "icon.svg": "image/svg+xml"}


async def static(r):
    n = r.path_params["n"]
    if n not in STATIC:
        raise Err(404, "没有这个地址")
    return FileResponse(HERE / n, media_type=STATIC[n], headers={"Cache-Control": "no-cache"})


async def health(r):
    await bg(S.tx, S.one, "SELECT 1 x")
    return JSONResponse({"ok": True}, headers={"Cross-Origin-Resource-Policy": "cross-origin"})      # 应用中心的入口页要探一下有没有在运行


class Guard:
    """每个回应都带安全标记；只认自己的网址。"""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            return await self.app(scope, receive, send)
        heads = dict(scope["headers"])
        host = heads.get(b"host", b"").decode("latin1").rsplit(":", 1)[0]
        async def out(m):
            if m["type"] == "http.response.start":
                have = {k.lower() for k, _ in m["headers"]}
                if heads.get(b"x-forwarded-proto") == b"https":
                    m["headers"].append((b"strict-transport-security", b"max-age=31536000"))
                for k, v in ((b"content-security-policy", (CSP.replace("frame-ancestors 'none'", "frame-ancestors " + FRAME) if FRAME and host in ("localhost", "127.0.0.1") else CSP).encode()), (b"x-content-type-options", b"nosniff"), (b"referrer-policy", b"no-referrer"), (b"x-robots-tag", b"noindex, nofollow"), (b"cache-control", b"no-store"), (b"cross-origin-resource-policy", b"same-origin")):
                    if k not in have and not (k == b"content-security-policy" and (b"content-type", b"application/pdf") in m["headers"]):
                        m["headers"].append((k, v))
            await send(m)

        if host not in HOSTS:
            return await JSONResponse({"error": "网址不对"}, 421)(scope, receive, out)
        await self.app(scope, receive, out)


def bridge():
    """和公司交接。硬盘没接上之类的问题只记一次，不影响网页。"""
    try:
        S.bridge()
        bridge.said = None
    except Exception as e:
        if bridge.said != repr(e):
            log.exception("和公司交接失败")
        bridge.said = repr(e)


bridge.said = None


async def bridging():
    while True:
        await bg(bridge)
        await asyncio.sleep(5)


async def backups():
    while True:
        try:
            await bg(S.backup, BACKUP)
        except Exception:
            log.exception("备份失败")
        await asyncio.sleep(3600)


@contextlib.asynccontextmanager
async def life(app):
    jobs = [asyncio.create_task(x()) for x in ([bridging, backups] if BACKUP else [bridging])]
    yield
    for t in jobs:
        t.cancel()


inner = Starlette(lifespan=life, routes=[
    Route("/healthz", health), Route("/mcp", ai, methods=["GET", "POST", "DELETE"]), Route("/a/{n}", static), Route("/file/{p:int}/{i:int}", file),
    Route("/view/{p:int}/{i:int}", view), Route("/view/{p:int}/{i:int}/", view), Route("/view/{p:int}/{i:int}/{n}", view),
    Route("/s/{t}", outside), Route("/s/{t}/{x:path}", outside, methods=["GET", "POST"]),
    Route("/api/{x:path}", api, methods=["GET", "POST", "PATCH", "DELETE"]),
    Route("/", page), Route("/p/{x:path}", page), Route("/join/{x}", page), Route("/reset/{x}", page),
], exception_handlers={404: lambda r, e: JSONResponse({"error": "没有这个地址"}, 404), 405: lambda r, e: JSONResponse({"error": "没有这个地址"}, 405),
                       Err: lambda r, e: JSONResponse({"error": e.msg}, e.code), ClientDisconnect: lambda r, e: Response(status_code=400),
                       Exception: lambda r, e: JSONResponse({"error": "服务出错了，请稍后再试"}, 500)})
app = Guard(inner)
