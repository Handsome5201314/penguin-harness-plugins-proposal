"""协作项目的数据和规则。网页和 AI 接入口都走这里，权限只在这里判断一次。"""
import contextlib, hashlib, hmac, json, os, re, secrets, shutil, sqlite3, threading, time
from datetime import date
from pathlib import Path

DATA = Path(os.environ.get("COLLAB_DATA", "./data"))
ROOT = os.environ.get("COLLAB_PROJECTS")  # 每个项目一个文件夹，文件用原名放在里面
SHOWN = os.environ.get("COLLAB_PROJECTS_SHOWN", "")  # 这个位置在公司电脑上叫什么，只给管理员看
GIVE, BACK = "资料", "成果"  # 每个项目固定的两个文件夹：管理员给出去的、大家交回来的
KINDS = {"3dz": "model", "md": "doc", "html": "page", "htm": "page", "pdf": "pdf", "png": "image", "jpg": "image", "jpeg": "image", "webp": "image", "gif": "image"}
MAX_FILE = 30 * 1024 * 1024
MAX_PROJECT = 2 * 1024 * 1024 * 1024
DAY = 86400
STATUS = ("todo", "doing", "paused", "done")

SCHEMA = """
CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE, pw TEXT NOT NULL, is_admin INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS sessions(hash TEXT PRIMARY KEY, user INTEGER NOT NULL, expires INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS projects(id INTEGER PRIMARY KEY, name TEXT NOT NULL, intro TEXT NOT NULL DEFAULT '', instruction TEXT NOT NULL DEFAULT '', owner INTEGER NOT NULL, archived INTEGER NOT NULL DEFAULT 0, rev INTEGER NOT NULL DEFAULT 1, created INTEGER NOT NULL, dir TEXT);
CREATE TABLE IF NOT EXISTS members(project INTEGER NOT NULL, user INTEGER NOT NULL, role TEXT NOT NULL, status TEXT NOT NULL, created INTEGER NOT NULL, PRIMARY KEY(project,user));
CREATE TABLE IF NOT EXISTS links(hash TEXT PRIMARY KEY, kind TEXT NOT NULL, project INTEGER, user INTEGER, by INTEGER NOT NULL, expires INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS keys(id INTEGER PRIMARY KEY, project INTEGER NOT NULL, user INTEGER NOT NULL, label TEXT NOT NULL, hash TEXT NOT NULL UNIQUE, created INTEGER NOT NULL, expires INTEGER NOT NULL, used INTEGER, revoked INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS feed(id INTEGER PRIMARY KEY, project INTEGER NOT NULL, user INTEGER NOT NULL, ai TEXT, kind TEXT NOT NULL, text TEXT NOT NULL, ref INTEGER, to_ids TEXT NOT NULL DEFAULT '[]', created INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS plans(id INTEGER PRIMARY KEY, project INTEGER NOT NULL, title TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'todo', priority INTEGER NOT NULL DEFAULT 0, tags TEXT NOT NULL DEFAULT '[]', start TEXT, due TEXT, who INTEGER, notes TEXT NOT NULL DEFAULT '', sort REAL NOT NULL, by INTEGER NOT NULL, ai TEXT, created INTEGER NOT NULL, updated INTEGER NOT NULL, deleted INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS comments(id INTEGER PRIMARY KEY, plan INTEGER NOT NULL, user INTEGER NOT NULL, ai TEXT, text TEXT NOT NULL, created INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS tasks(id INTEGER PRIMARY KEY, project INTEGER NOT NULL, title TEXT NOT NULL, brief TEXT NOT NULL DEFAULT '', plan INTEGER, by INTEGER NOT NULL, shared INTEGER NOT NULL DEFAULT 0, who INTEGER, status TEXT NOT NULL DEFAULT 'open', doer INTEGER, ai TEXT, result TEXT NOT NULL DEFAULT '', created INTEGER NOT NULL, updated INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS tasklog(id INTEGER PRIMARY KEY, task INTEGER NOT NULL, user INTEGER NOT NULL, ai TEXT, kind TEXT NOT NULL, text TEXT NOT NULL, created INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS assets(id INTEGER PRIMARY KEY, project INTEGER NOT NULL, parent INTEGER, folder INTEGER NOT NULL, name TEXT NOT NULL, size INTEGER NOT NULL DEFAULT 0, admin_only INTEGER NOT NULL DEFAULT 0, by INTEGER NOT NULL, ai TEXT, updated INTEGER NOT NULL, deleted INTEGER NOT NULL DEFAULT 0, note TEXT NOT NULL DEFAULT '', mtime INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS shares(id INTEGER PRIMARY KEY, project INTEGER NOT NULL, token TEXT NOT NULL UNIQUE, title TEXT NOT NULL, intro TEXT NOT NULL DEFAULT '', items TEXT NOT NULL, code TEXT, by INTEGER NOT NULL, created INTEGER NOT NULL, expires INTEGER, closed INTEGER, opens INTEGER NOT NULL DEFAULT 0, last INTEGER);
CREATE TABLE IF NOT EXISTS meta(k TEXT PRIMARY KEY, v TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS i1 ON feed(project,id); CREATE INDEX IF NOT EXISTS i2 ON plans(project); CREATE INDEX IF NOT EXISTS i3 ON tasks(project); CREATE INDEX IF NOT EXISTS i4 ON assets(project); CREATE INDEX IF NOT EXISTS i5 ON tasklog(task); CREATE INDEX IF NOT EXISTS i6 ON comments(plan);
"""


class Err(Exception):
    def __init__(self, code, msg):
        super().__init__(msg)
        self.code, self.msg = code, msg


def now():
    return int(time.time())


def sha(s):
    return hashlib.sha256(s.encode()).hexdigest()


def pw_hash(p):
    salt = secrets.token_bytes(16)
    return salt.hex() + ":" + hashlib.scrypt(p.encode(), salt=salt, n=2**14, r=8, p=1).hex()


def pw_ok(p, stored):
    salt, h = stored.split(":")
    return hmac.compare_digest(hashlib.scrypt(p.encode(), salt=bytes.fromhex(salt), n=2**14, r=8, p=1).hex(), h)


FAKE = pw_hash("nobody")


def text(v, field, top, need=False):
    if v is None:
        v = ""
    if not isinstance(v, str):
        raise Err(400, f"{field}格式不对")
    v = re.sub(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]", "", v.replace("\r\n", "\n")).strip()
    if need and not v:
        raise Err(400, f"请填写{field}")
    if len(v) > top:
        raise Err(400, f"{field}最多 {top} 个字")
    return v


def line(v, field, top, need=True):
    return re.sub(r"\s+", " ", text(v, field, top, need))


def day(v, field):
    if v in (None, ""):
        return None
    try:
        if not re.fullmatch(r"\d{4}-\d\d-\d\d", v):
            raise ValueError
        date.fromisoformat(v)
        return v
    except (ValueError, TypeError):
        raise Err(400, f"{field}要写成 2026-01-31 这样")


def num(v, field):
    if v in (None, ""):
        return None
    if isinstance(v, bool) or not isinstance(v, int):
        raise Err(400, f"{field}格式不对")
    return v


def password(v):
    if not isinstance(v, str) or not 8 <= len(v) <= 200:
        raise Err(400, "密码至少 8 位")
    return v


def kind(r):
    """外人能直接看的种类；其他文件返回 None。"""
    return None if r["folder"] else KINDS.get(r["name"].rpartition(".")[2].lower())


class Who:
    """谁在操作。ai 不为空时，是这个人的 AI 在操作，权限更小。"""

    def __init__(self, uid, name, admin=False, ai=None, project=None):
        self.id, self.name, self.admin, self.ai, self.project = uid, name, admin, ai, project


class Store:
    def __init__(self, data=DATA, root=None):
        self.dir = Path(data)
        self.root = Path(root or ROOT or self.dir / "projects")
        self.dir.mkdir(parents=True, exist_ok=True)
        shutil.rmtree(self.root / ".tmp", ignore_errors=True)
        for d in (".tmp", ".trash", ".inbox", ".outbox"):
            (self.root / d).mkdir(parents=True, exist_ok=True)
        self.db = sqlite3.connect(self.dir / "collab.db", check_same_thread=False, isolation_level=None)
        self.db.row_factory = sqlite3.Row
        self.db.execute("PRAGMA journal_mode=WAL")
        self.db.execute("PRAGMA synchronous=FULL")
        self.db.executescript(SCHEMA)
        for t, c, d in (("projects", "dir", "TEXT"), ("assets", "note", "TEXT NOT NULL DEFAULT ''"), ("assets", "mtime", "INTEGER NOT NULL DEFAULT 0"),
                        ("projects", "ref", "TEXT"), ("plans", "ref", "TEXT"), ("tasks", "ref", "TEXT")):
            if c not in [x["name"] for x in self.all(f"PRAGMA table_info({t})")]:
                self.db.execute(f"ALTER TABLE {t} ADD COLUMN {c} {d}")
        self.lock, self.scanned, self.sent = threading.RLock(), {}, {}
        self.run("INSERT OR IGNORE INTO meta VALUES('secret',?)", secrets.token_hex(32))
        for x in self.all("SELECT id,name,owner FROM projects WHERE dir IS NULL"):
            self.tx(self.make_dir, x["id"], x["name"], x["owner"])

    def tx(self, fn, *a):
        with self.lock:
            self.db.execute("BEGIN IMMEDIATE")
            try:
                r = fn(*a)
                self.db.execute("COMMIT")
                return r
            except BaseException:
                self.db.execute("ROLLBACK")
                raise

    def one(self, sql, *a):
        r = self.db.execute(sql, a).fetchone()
        return dict(r) if r else None

    def all(self, sql, *a):
        return [dict(r) for r in self.db.execute(sql, a)]

    def run(self, sql, *a):
        return self.db.execute(sql, a).lastrowid

    # ---- 账号
    def empty(self):
        return self.one("SELECT 1 x FROM users") is None

    def add_user(self, name, pw, admin=0):
        name = line(name, "称呼", 20)
        if "@" in name:
            raise Err(400, "称呼里不要用 @")
        password(pw)
        if self.one("SELECT 1 x FROM users WHERE name=?", name):
            raise Err(409, "这个称呼已经有人用了，换一个，或者直接登录")
        if self.one("SELECT count(*) n FROM users")["n"] >= 300:
            raise Err(409, "成员已满")
        return self.run("INSERT INTO users(name,pw,is_admin,created) VALUES(?,?,?,?)", name, pw_hash(pw), admin, now())

    def setup(self, b):
        if not self.empty():
            raise Err(409, "管理员已经建好了，请直接登录")
        uid = self.add_user(b.get("name"), b.get("password"), 1)
        return self.session(uid)

    def session(self, uid):
        t = secrets.token_urlsafe(32)
        self.run("DELETE FROM sessions WHERE expires<?", now())
        self.run("INSERT INTO sessions VALUES(?,?,?)", sha(t), uid, now() + 30 * DAY)
        return t

    def login(self, b):
        name, pw = b.get("name"), b.get("password")
        u = self.one("SELECT * FROM users WHERE name=?", name.strip()) if isinstance(name, str) else None
        if not pw_ok(pw if isinstance(pw, str) else "", u["pw"] if u else FAKE) or not u:
            raise Err(401, "称呼或密码不对")
        return self.session(u["id"])

    def who(self, token):
        r = token and self.one("SELECT u.* FROM sessions s JOIN users u ON u.id=s.user WHERE s.hash=? AND s.expires>?", sha(token), now())
        return Who(r["id"], r["name"], bool(r["is_admin"])) if r else None

    def logout(self, token):
        self.run("DELETE FROM sessions WHERE hash=?", sha(token))

    def change_password(self, w, b):
        u = self.one("SELECT * FROM users WHERE id=?", w.id)
        if not pw_ok(b.get("old") if isinstance(b.get("old"), str) else "", u["pw"]):
            raise Err(400, "原密码不对")
        return self.set_password(w.id, b.get("password"))

    def set_password(self, uid, pw):
        self.run("UPDATE users SET pw=? WHERE id=?", pw_hash(password(pw)), uid)
        self.run("DELETE FROM sessions WHERE user=?", uid)
        return self.session(uid)

    def link(self, kind, by, project=None, user=None, days=7):
        t = secrets.token_urlsafe(24)
        self.run("DELETE FROM links WHERE expires<?", now())
        self.run("INSERT INTO links VALUES(?,?,?,?,?,?)", sha(t), kind, project, user, by, now() + days * DAY)
        return t

    def open_link(self, token, kind):
        r = isinstance(token, str) and self.one("SELECT * FROM links WHERE hash=? AND kind=? AND expires>?", sha(token), kind, now())
        if not r:
            raise Err(404, "链接已失效，请让对方重新发一个")
        return r

    def reset_link(self, w, uid):
        if not w.admin:
            raise Err(403, "只有管理员能重设密码")
        if not self.one("SELECT 1 x FROM users WHERE id=?", uid):
            raise Err(404, "没有这个人")
        self.run("DELETE FROM links WHERE kind='reset' AND user=?", uid)
        return {"path": "/reset/" + self.link("reset", w.id, user=uid, days=1)}

    def reset(self, b):
        r = self.open_link(b.get("token"), "reset")
        self.run("DELETE FROM links WHERE hash=?", r["hash"])
        return self.set_password(r["user"], b.get("password"))

    # ---- 项目和成员
    def role(self, w, p, admin=False):
        """不是成员就当项目不存在。"""
        r = self.one("SELECT m.role, p.archived FROM members m JOIN projects p ON p.id=m.project WHERE m.project=? AND m.user=? AND m.status='active'", p, w.id)
        if not r or (w.project is not None and w.project != p):
            raise Err(404, "没有这个项目")
        if admin and (r["role"] == "member" or w.ai):
            raise Err(403, "只有项目管理员能做")
        return r["role"]

    def edit(self, w, p, admin=False):
        role = self.role(w, p, admin)
        if self.one("SELECT archived FROM projects WHERE id=?", p)["archived"]:
            raise Err(409, "项目已归档，只能看")
        return role

    def bump(self, p):
        self.run("UPDATE projects SET rev=rev+1 WHERE id=?", p)

    def say(self, w, p, kind, txt, ref=None, to=()):
        self.run("INSERT INTO feed(project,user,ai,kind,text,ref,to_ids,created) VALUES(?,?,?,?,?,?,?,?)", p, w.id, w.ai, kind, txt, ref, json.dumps(sorted({x for x in to if x})), now())

    def projects(self, w):
        return self.all("""SELECT p.id,p.name,p.intro,p.archived,p.created,m.role,m.status,(SELECT count(*) FROM members x WHERE x.project=p.id AND x.status='active') people,
          (SELECT count(*) FROM plans x WHERE x.project=p.id AND x.deleted=0 AND x.status!='done') todo FROM projects p JOIN members m ON m.project=p.id WHERE m.user=? ORDER BY p.archived, p.id DESC""", w.id)

    def new_project(self, w, b):
        if not w.admin:
            raise Err(403, "只有管理员能新建项目")
        p = self.run("INSERT INTO projects(name,intro,owner,created) VALUES(?,?,?,?)", line(b.get("name"), "项目名称", 40), text(b.get("intro"), "简介", 300), w.id, now())
        self.run("INSERT INTO members VALUES(?,?,?,?,?)", p, w.id, "owner", "active", now())
        self.make_dir(p, b["name"], w.id)
        self.say(w, p, "event", "建立了项目")
        return {"id": p}

    def make_dir(self, p, name, owner):
        d = f"{p}-" + (re.sub(r'[\\/:*?"<>|\x00-\x1f]', "", name).strip(" .")[:30].strip(" .") or "项目")
        self.run("UPDATE projects SET dir=? WHERE id=?", d, p)
        for n in (GIVE, BACK):
            (self.root / d / n).mkdir(parents=True, exist_ok=True)
            self.run("INSERT INTO assets(project,parent,folder,name,by,updated) VALUES(?,NULL,1,?,?,?)", p, n, owner, now())

    # ---- 和公司总控台交接：只靠项目文件夹旁边的 .inbox 和 .outbox，网页和 AI 都碰不到这两个地方
    def bridge(self):
        self.take_inbox()
        self.put_outbox()

    def take_inbox(self):
        """公司那边放进 .inbox 的包，每个只收一次。还没有管理员时先留着。"""
        u = self.one("SELECT id,name FROM users WHERE is_admin=1 ORDER BY id LIMIT 1")
        if not u:
            return
        w = Who(u["id"], u["name"], True)
        for d in sorted(x for x in (self.root / ".inbox").iterdir() if not x.name.startswith(".") and x.is_dir() and not x.is_symlink() and (x / "project.json").is_file()):
            k, made, why = "pkg:" + d.name[:80], [], None
            if not self.one("SELECT 1 x FROM meta WHERE k=?", k):
                try:
                    self.tx(self.take_one, w, d, k, made)
                except (Err, OSError, ValueError, KeyError, TypeError, AttributeError) as e:
                    for f in made:  # 没收成就不留半截文件
                        with contextlib.suppress(OSError):
                            f.unlink() if f.is_file() else os.replace(f, self.root / ".trash" / f"part-{secrets.token_hex(4)}")
                    why = e.msg if isinstance(e, Err) else "包的内容不对"
                    self.tx(self.problem, k, d.name, why)
            with contextlib.suppress(OSError):  # 搬不走也没关系，已经记过不会再收
                os.replace(d, self.root / ".trash" / f"inbox-{secrets.token_hex(6)}")

    def problem(self, k, name, why):
        old = self.one("SELECT v FROM meta WHERE k='problems'")
        self.run("INSERT OR REPLACE INTO meta VALUES('problems',?)", json.dumps((json.loads(old["v"]) if old else [])[-19:] + [{"pkg": name, "why": why, "at": now()}], ensure_ascii=False))
        self.run("INSERT OR IGNORE INTO meta VALUES(?,'0')", k)

    @staticmethod
    def ref(v):
        if not isinstance(v, str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,80}", v) or v.lower() == "state":
            raise Err(400, "公司那边的编号不对")
        return v

    def take_one(self, w, d, k, made):
        if (d / "project.json").stat().st_size > 4_000_000:
            raise Err(413, "包太大了")
        info = json.loads((d / "project.json").read_text(encoding="utf-8"))
        self.run("INSERT INTO meta VALUES(?,'1')", k)
        for what in ("link", "back", "taken"):
            if what in info:
                return getattr(self, "from_" + what)(w, info[what])
        ref = self.ref(info["ref"]) if info.get("ref") is not None else None
        old = ref and self.one("SELECT id FROM projects WHERE ref=?", ref)
        files, plans, tasks = (info.get(x) or [] for x in ("files", "plans", "tasks"))
        if len(files) > 50 or len(plans) > 200 or len(tasks) > 200:
            raise Err(400, "一次分享的内容太多了，请分几次")
        for f in files:
            if not (d / GIVE / self.file_name(f["name"])).is_file() or (d / GIVE / f["name"]).is_symlink():
                raise Err(400, "包里缺少文件：" + f["name"])
        if old:
            p = old["id"]
            self.edit(w, p)
        else:
            p = self.new_project(w, info)["id"]
            self.run("UPDATE projects SET ref=? WHERE id=?", ref, p)
            made.append(self.root / self.one("SELECT dir FROM projects WHERE id=?", p)["dir"])
        for f in files:
            tmp = self.root / ".tmp" / secrets.token_hex(8)
            shutil.copyfile(d / GIVE / f["name"], tmp)
            made.insert(0, tmp)
            made.insert(0, self.path(p, self.add_file(w, p, self.top(p, GIVE), f["name"], tmp, note=f.get("note"))["id"]))
        for x in plans:
            r = self.ref(x["ref"])
            if not self.one("SELECT 1 x FROM plans WHERE project=? AND ref=? AND deleted=0", p, r):
                i = self.new_plan(w, p, {q: x[q] for q in ("title", "notes", "start", "due") if q in x})["id"]
                self.run("UPDATE plans SET ref=? WHERE id=?", r, i)
        for x in tasks:
            r = self.ref(x["ref"])
            if not self.one("SELECT 1 x FROM tasks WHERE project=? AND ref=? AND status!='cancelled'", p, r):
                i = self.new_task(w, p, {"title": x["title"], "brief": x.get("brief"), "shared": True})["id"]
                self.run("UPDATE tasks SET ref=? WHERE id=?", r, i)

    def from_link(self, w, x):
        p, ref = num(x["project"], "项目"), self.ref(x["ref"])
        r = self.one("SELECT ref FROM projects WHERE id=?", p)
        if not r:
            raise Err(404, "没有这个协作项目")
        if r["ref"] not in (None, ref) or self.one("SELECT 1 x FROM projects WHERE ref=? AND id!=?", ref, p):
            raise Err(409, "其中一边已经关联了别的项目")
        self.run("UPDATE projects SET ref=? WHERE id=?", ref, p)
        self.say(w, p, "event", "和公司项目关联")
        self.bump(p)

    def mark(self, i):
        """这次通过的编号。退回重做再通过，编号就变了。"""
        return self.one("SELECT max(id) m FROM tasklog WHERE task=? AND kind='accept'", i)["m"]

    def finished(self, x):
        t = self.one("SELECT t.* FROM tasks t JOIN projects p ON p.id=t.project WHERE t.id=? AND p.ref=? AND t.status='done' AND t.shared=1", num(x["task"], "任务"), self.ref(x["ref"]))
        if not t or self.mark(t["id"]) != num(x["mark"], "编号"):
            raise Err(409, "这个任务已经有变化")
        return t

    def from_taken(self, w, x):
        t = self.finished(x)
        self.log(w, t["id"], "note", "公司已收下这份成果")
        self.bump(t["project"])

    def from_back(self, w, x):
        t, why = self.finished(x), text(x.get("text"), "说明", 4000, True)
        self.edit(w, t["project"])
        here = t["doer"] and self.one("SELECT 1 x FROM members WHERE project=? AND user=? AND status='active'", t["project"], t["doer"])
        self.run("UPDATE tasks SET status=?,doer=?,ai=? WHERE id=?", *(("working", t["doer"], t["ai"]) if here else ("open", None, None)), t["id"])
        self.log(w, t["id"], "return", why)
        self.tell(w, t, "公司退回了结果", [t["doer"]])

    def put_outbox(self):
        """给公司看的：有哪些项目，以及关联项目里大家都看得到的任务和“成果”文件。结果通过以后才带正文。"""
        out, seen = self.tx(self.outbox)
        for name, s in out.items():
            f = self.root / ".outbox" / name
            if self.sent.get(name) != s or not f.is_file():
                tmp = self.root / ".outbox" / (name + ".part")
                tmp.write_text(s, encoding="utf-8")
                os.replace(tmp, f)
                self.sent[name] = s
        self.sent.update(seen)  # 写成功了才算送出

    def outbox(self):
        bad = self.one("SELECT v FROM meta WHERE k='problems'")
        rows = self.all("SELECT id,name,dir,archived,ref,rev FROM projects ORDER BY id")
        out = {"state.json": {"v": 1, "ready": not self.empty(), "projects": [{k: r[k] for k in ("id", "name", "archived", "ref")} for r in rows], "problems": json.loads(bad["v"]) if bad else []}}
        seen = {}
        for r in rows:
            if not r["ref"] or (self.sent.get(r["id"]) == r["rev"] and (self.root / ".outbox" / f"{r['ref']}.json").is_file()):
                continue
            tasks = self.all("SELECT t.id,t.ref,t.title,t.status,t.ai,t.updated,t.result,u.name doer FROM tasks t LEFT JOIN users u ON u.id=t.doer WHERE t.project=? AND t.shared=1 ORDER BY t.id", r["id"])
            for t in tasks:
                t["mark"] = self.mark(t["id"]) if t["status"] == "done" else None
                t["result"] = t["result"] if t["status"] == "done" else None
            files = []
            for a in self.plain(r["id"]).values():
                up = [x["name"] for x in self.chain(r["id"], a["id"])]
                if not a["folder"] and up[0] == BACK:
                    files.append({"path": "/".join(up), "size": a["size"], "by": a["by_name"], "ai": a["ai"], "at": a["updated"]})
            out[r["ref"] + ".json"] = {"v": 1, "ref": r["ref"], "id": r["id"], "name": r["name"], "dir": r["dir"], "archived": r["archived"], "tasks": tasks, "files": files}
            seen[r["id"]] = r["rev"]
        return {k: json.dumps(v, ensure_ascii=False) for k, v in out.items()}, seen

    def edit_project(self, w, p, b):
        self.role(w, p, True)
        if "name" in b:
            self.run("UPDATE projects SET name=? WHERE id=?", line(b["name"], "项目名称", 40), p)
        if "intro" in b:
            self.run("UPDATE projects SET intro=? WHERE id=?", text(b["intro"], "简介", 300), p)
        if "instruction" in b:
            self.run("UPDATE projects SET instruction=? WHERE id=?", text(b["instruction"], "指令", 8000), p)
            self.say(w, p, "event", "更新了项目指令")
        if "archived" in b:
            self.run("UPDATE projects SET archived=? WHERE id=?", 1 if b["archived"] is True else 0, p)
        self.bump(p)

    def invite(self, w, p):
        self.edit(w, p, True)
        return {"path": "/join/" + self.link("invite", w.id, project=p), "days": 7}

    def stop_invites(self, w, p):
        self.role(w, p, True)
        self.run("DELETE FROM links WHERE kind='invite' AND project=?", p)

    def invite_info(self, token):
        r = self.open_link(token, "invite")
        return self.one("SELECT p.name project, u.name `by` FROM projects p, users u WHERE p.id=? AND u.id=?", r["project"], r["by"])

    def join(self, w, b):
        r = self.open_link(b.get("token"), "invite")
        p, token = r["project"], None
        if not w:
            uid = self.add_user(b.get("name"), b.get("password"))
            token = self.session(uid)
            w = Who(uid, self.one("SELECT name FROM users WHERE id=?", uid)["name"])
        m = self.one("SELECT status FROM members WHERE project=? AND user=?", p, w.id)
        if not m:
            if self.one("SELECT count(*) n FROM members WHERE project=? AND status='pending'", p)["n"] >= 50:
                raise Err(409, "排队的人太多了，请稍后再试")
            self.run("INSERT INTO members VALUES(?,?,?,?,?)", p, w.id, "member", "pending", now())
            self.bump(p)
        return {"project": p, "status": m["status"] if m else "pending", "session": token}

    def member(self, w, p, uid, action, b):
        me = self.role(w, p, True)
        m = self.one("SELECT * FROM members WHERE project=? AND user=?", p, uid)
        if not m:
            raise Err(404, "没有这个成员")
        if action == "approve":
            if m["status"] != "pending":
                raise Err(409, "已经处理过了")
            self.run("UPDATE members SET status='active' WHERE project=? AND user=?", p, uid)
            self.say(Who(uid, ""), p, "event", "加入了项目")
        elif action == "remove":
            if m["role"] == "owner" or (m["role"] == "admin" and me != "owner"):
                raise Err(403, "不能移除这个人")
            self.run("DELETE FROM members WHERE project=? AND user=?", p, uid)
            self.run("UPDATE keys SET revoked=1 WHERE project=? AND user=?", p, uid)
            self.run("UPDATE tasks SET status='open',doer=NULL,ai=NULL,who=NULL WHERE project=? AND (doer=? OR who=?) AND status IN('open','working')", p, uid, uid)
        elif action == "role":
            if me != "owner" or m["role"] == "owner" or b.get("role") not in ("admin", "member") or m["status"] != "active":
                raise Err(403, "只有项目负责人能改身份")
            self.run("UPDATE members SET role=? WHERE project=? AND user=?", b["role"], p, uid)
        self.bump(p)

    def is_member(self, p, uid):
        if uid is not None and not self.one("SELECT 1 x FROM members WHERE project=? AND user=? AND status='active'", p, uid):
            raise Err(400, "这个人不在项目里")
        return uid

    # ---- 接入自己的 AI
    def new_key(self, w, p, b):
        self.edit(w, p)
        if self.one("SELECT count(*) n FROM keys WHERE project=? AND user=? AND revoked=0 AND expires>?", p, w.id, now())["n"] >= 5:
            raise Err(409, "每人最多接 5 个 AI，先停用不用的")
        t = "collab_" + secrets.token_urlsafe(32)
        i = self.run("INSERT INTO keys(project,user,label,hash,created,expires) VALUES(?,?,?,?,?,?)", p, w.id, line(b.get("label"), "AI 名称", 20), sha(t), now(), now() + 90 * DAY)
        self.bump(p)
        return {"id": i, "key": t}

    def drop_key(self, w, p, k):
        role = self.role(w, p)
        r = self.one("SELECT * FROM keys WHERE id=? AND project=?", k, p)
        if not r or (r["user"] != w.id and role == "member"):
            raise Err(404, "没有这个接入")
        self.run("UPDATE keys SET revoked=1 WHERE id=?", k)
        self.bump(p)

    def by_key(self, token):
        r = self.one("""SELECT k.*,u.name FROM keys k JOIN users u ON u.id=k.user JOIN members m ON m.project=k.project AND m.user=k.user AND m.status='active'
          WHERE k.hash=? AND k.revoked=0 AND k.expires>?""", sha(token), now())
        if not r:
            return None
        if not r["used"] or now() - r["used"] > 60:
            self.run("UPDATE keys SET used=? WHERE id=?", now(), r["id"])
        return Who(r["user"], r["name"], False, r["label"], r["project"])

    # ---- 动态
    def names(self, p):
        return {r["name"]: r["id"] for r in self.all("SELECT u.id,u.name FROM members m JOIN users u ON u.id=m.user WHERE m.project=? AND m.status='active'", p)}

    def mentions(self, p, t):
        return [i for n, i in self.names(p).items() if "@" + n in t]

    def post(self, w, p, b):
        self.edit(w, p)
        t = text(b.get("text"), "留言", 4000, True)
        self.say(w, p, "message", t, None, self.mentions(p, t))
        self.bump(p)

    def drop_post(self, w, p, i):
        role = self.edit(w, p)
        r = self.one("SELECT * FROM feed WHERE id=? AND project=? AND kind='message'", i, p)
        if not r or (r["user"] != w.id and role == "member"):
            raise Err(404, "没有这条留言")
        self.run("DELETE FROM feed WHERE id=?", i)
        self.bump(p)

    # ---- 计划
    def plan_fields(self, p, b):
        f = {}
        if "title" in b: f["title"] = line(b["title"], "标题", 120)
        if "notes" in b: f["notes"] = text(b["notes"], "说明", 8000)
        if "status" in b:
            if b["status"] not in STATUS: raise Err(400, "状态不对")
            f["status"] = b["status"]
        if "priority" in b:
            if b["priority"] not in (0, 1, 2, 3) or isinstance(b["priority"], bool): raise Err(400, "优先级不对")
            f["priority"] = b["priority"]
        if "tags" in b:
            if not isinstance(b["tags"], list) or len(b["tags"]) > 8: raise Err(400, "标签最多 8 个")
            f["tags"] = json.dumps(list(dict.fromkeys(line(t, "标签", 16) for t in b["tags"])), ensure_ascii=False)
        if "start" in b: f["start"] = day(b["start"], "开始日期")
        if "due" in b: f["due"] = day(b["due"], "截止日期")
        if "who" in b: f["who"] = self.is_member(p, num(b["who"], "处理人"))
        if "sort" in b:
            if isinstance(b["sort"], bool) or not isinstance(b["sort"], (int, float)) or abs(b["sort"]) > 1e15: raise Err(400, "排序不对")
            f["sort"] = float(b["sort"])
        return f

    def plan(self, p, i, deleted=0):
        r = self.one("SELECT * FROM plans WHERE id=? AND project=? AND deleted=?", i, p, deleted)
        if not r:
            raise Err(404, "没有这条计划，可能已被删除")
        return r

    @staticmethod
    def dates(start, due):
        if start and due and start > due:
            raise Err(400, "开始日期不能晚于截止日期")

    def new_plan(self, w, p, b):
        self.edit(w, p)
        if self.one("SELECT count(*) n FROM plans WHERE project=? AND deleted=0", p)["n"] >= 2000:
            raise Err(409, "计划太多了，请先整理")
        f = {"title": None, **self.plan_fields(p, {"title": b.get("title"), **b})}
        self.dates(f.get("start"), f.get("due"))
        if w.ai and f.get("status") == "done":
            raise Err(403, "完成要由人来确认")
        f.setdefault("sort", (self.one("SELECT max(sort) m FROM plans WHERE project=?", p)["m"] or 0) + 1024)
        f.update(project=p, by=w.id, ai=w.ai, created=now(), updated=now())
        i = self.run(f"INSERT INTO plans({','.join('`'+k+'`' for k in f)}) VALUES({','.join('?' * len(f))})", *f.values())
        self.say(w, p, "plan", "新建计划：" + f["title"], i, [f.get("who")])
        self.bump(p)
        return {"id": i}

    def edit_plan(self, w, p, i, b):
        self.edit(w, p)
        old, f = self.plan(p, i), self.plan_fields(p, b)
        self.dates(f.get("start", old["start"]), f.get("due", old["due"]))
        if w.ai and f.get("status") == "done":
            raise Err(403, "完成要由人来确认。做完请用 submit_result 交结果，或在计划里留言")
        if f:
            self.run(f"UPDATE plans SET {','.join('`'+k+'`=?' for k in f)},updated=? WHERE id=?", *f.values(), now(), i)
            if f.get("status", old["status"]) != old["status"]:
                self.say(w, p, "plan", {"todo": "放回待开始", "doing": "开始做", "paused": "暂停了", "done": "完成了"}[f["status"]] + "：" + f.get("title", old["title"]), i, [old["who"], old["by"]])
            if f.get("who") and f["who"] != old["who"]:
                self.say(w, p, "plan", "分配计划：" + f.get("title", old["title"]), i, [f["who"]])
            self.bump(p)

    def drop_plan(self, w, p, i, back=False):
        self.edit(w, p)
        self.plan(p, i, 1 if back else 0)
        self.run("UPDATE plans SET deleted=? WHERE id=?", 0 if back else 1, i)
        self.bump(p)

    def comments(self, w, p, i):
        self.role(w, p)
        self.plan(p, i)
        return self.all("SELECT c.id,c.user,c.ai,c.text,c.created,u.name FROM comments c JOIN users u ON u.id=c.user WHERE plan=? ORDER BY c.id", i)

    def comment(self, w, p, i, b):
        self.edit(w, p)
        r, t = self.plan(p, i), text(b.get("text"), "评论", 4000, True)
        self.run("INSERT INTO comments(plan,user,ai,text,created) VALUES(?,?,?,?,?)", i, w.id, w.ai, t, now())
        self.say(w, p, "plan", f"评论了「{r['title']}」：{t[:200]}", i, [r["who"], r["by"], *self.mentions(p, t)])
        self.bump(p)

    # ---- 任务：交给 AI（或人）做的一件事，结果要人确认
    def task(self, w, p, i):
        r = self.one("SELECT * FROM tasks WHERE id=? AND project=?", i, p)
        if not r or not (r["shared"] or r["by"] == w.id):
            raise Err(404, "没有这个任务")
        return r

    def log(self, w, i, kind, t):
        self.run("INSERT INTO tasklog(task,user,ai,kind,text,created) VALUES(?,?,?,?,?,?)", i, w.id, w.ai, kind, t, now())
        self.run("UPDATE tasks SET updated=? WHERE id=?", now(), i)

    def tell(self, w, t, txt, to=()):
        if t["shared"]:
            self.say(w, t["project"], "task", txt + "：" + t["title"], t["id"], to)
        self.bump(t["project"])

    def new_task(self, w, p, b):
        self.edit(w, p)
        brief = text(b.get("brief"), "任务内容", 20000)
        title = line(b.get("title") or brief.split("\n")[0][:60], "标题", 120)
        who, plan = self.is_member(p, num(b.get("who"), "处理人")), num(b.get("plan"), "计划")
        if plan is not None:
            self.plan(p, plan)
        shared = 1 if b.get("shared") is True or (who and who != w.id) else 0
        i = self.run("INSERT INTO tasks(project,title,brief,plan,by,shared,who,created,updated) VALUES(?,?,?,?,?,?,?,?,?)", p, title, brief, plan, w.id, shared, who, now(), now())
        self.log(w, i, "new", "建立任务")
        self.tell(w, self.task(w, p, i), "新建任务", [who])
        return {"id": i}

    def read_task(self, w, p, i):
        self.role(w, p)
        t = self.task(w, p, i)
        t.pop("ref")  # 公司内部的工单编号不给外面看
        t["log"] = self.all("SELECT l.*,u.name FROM tasklog l JOIN users u ON u.id=l.user WHERE task=? ORDER BY l.id", i)
        return t

    def edit_task(self, w, p, i, b):
        role = self.edit(w, p)
        t = self.task(w, p, i)
        if t["by"] != w.id and role == "member":
            raise Err(403, "只有建任务的人或管理员能改")
        if t["status"] not in ("open", "working"):
            raise Err(409, "已经交结果了，先退回再改")
        if "title" in b: self.run("UPDATE tasks SET title=? WHERE id=?", line(b["title"], "标题", 120), i)
        if "brief" in b: self.run("UPDATE tasks SET brief=? WHERE id=?", text(b["brief"], "任务内容", 20000), i)
        if "shared" in b:
            if b["shared"] is not True and (t["doer"] or t["who"] or t["by"]) != t["by"]:
                raise Err(409, "别人正在参与，不能改成私密")
            self.run("UPDATE tasks SET shared=? WHERE id=?", 1 if b["shared"] is True else 0, i)
        if "who" in b:
            who = self.is_member(p, num(b["who"], "处理人"))
            self.run("UPDATE tasks SET who=?,status='open',doer=NULL,ai=NULL,shared=max(shared,?) WHERE id=?", who, 1 if who and who != t["by"] else 0, i)
            self.log(w, i, "note", "转交给 " + self.one("SELECT name FROM users WHERE id=?", who)["name"] if who else "改为谁都可以领")
        self.tell(w, self.task(w, p, i), "更新任务", [num(b.get("who"), "处理人")])

    def claim(self, w, p, i):
        self.edit(w, p)
        t = self.task(w, p, i)
        if t["status"] != "open":
            raise Err(409, "这个任务已经有人领了" if t["status"] == "working" else "这个任务不能领")
        if t["who"] and t["who"] != w.id:
            raise Err(403, "这个任务指定了别人做")
        self.run("UPDATE tasks SET status='working',doer=?,ai=? WHERE id=?", w.id, w.ai, i)
        self.log(w, i, "claim", "开始做")
        self.tell(w, t, "领取任务", [t["by"]])

    def release(self, w, p, i):
        role = self.edit(w, p)
        t = self.task(w, p, i)
        if t["status"] != "working" or (w.id not in (t["doer"], t["by"]) and role == "member"):
            raise Err(409, "现在不能放回")
        self.run("UPDATE tasks SET status='open',doer=NULL,ai=NULL WHERE id=?", i)
        self.log(w, i, "note", "放回待领取")
        self.tell(w, t, "放回任务")

    def progress(self, w, p, i, b):
        self.edit(w, p)
        t = self.task(w, p, i)
        if w.ai and (t["status"] != "working" or t["doer"] != w.id):
            raise Err(409, "先领取任务")
        x = text(b.get("text"), "内容", 8000, True)
        self.log(w, i, "note", x)
        self.bump(p)

    def submit(self, w, p, i, b):
        self.edit(w, p)
        t = self.task(w, p, i)
        if t["status"] != "working" or t["doer"] != w.id:
            raise Err(409, "先领取任务，再交结果")
        x = text(b.get("result"), "结果", 60000, True)
        self.run("UPDATE tasks SET status='review',result=?,ai=coalesce(?,ai) WHERE id=?", x, w.ai, i)
        self.log(w, i, "submit", x)
        self.tell(w, t, "交了结果，等确认", [t["by"]])

    def decide(self, w, p, i, ok, b):
        role = self.edit(w, p)
        t = self.task(w, p, i)
        if w.ai:
            raise Err(403, "结果要由人来确认")
        if t["by"] != w.id and role == "member":
            raise Err(403, "由建任务的人或管理员确认")
        if t["status"] != "review":
            raise Err(409, "现在没有等确认的结果")
        why = text(b.get("text"), "说明", 4000, not ok)
        self.run("UPDATE tasks SET status=? WHERE id=?", "done" if ok else "working", i)
        self.log(w, i, "accept" if ok else "return", why or "通过")
        self.tell(w, t, "通过了结果" if ok else "退回了结果", [t["doer"]])
        if ok and b.get("finish_plan") is True and t["plan"]:
            self.edit_plan(w, p, t["plan"], {"status": "done"})

    def cancel(self, w, p, i):
        role = self.edit(w, p)
        t = self.task(w, p, i)
        if (t["by"] != w.id and role == "member") or w.ai:
            raise Err(403, "只有建任务的人或管理员能取消")
        if t["status"] in ("done", "cancelled"):
            raise Err(409, "任务已经结束")
        self.run("UPDATE tasks SET status='cancelled' WHERE id=?", i)
        self.log(w, i, "note", "取消任务")
        self.tell(w, t, "取消任务", [t["doer"]])

    # ---- 资产：文件用原名放在项目文件夹里，数据库只记名单、说明和谁能看
    def assets(self, w, p, admin):
        """仅管理员可见的文件夹，里面的东西也一起藏起来。AI 永远按普通成员算。"""
        rows = {r["id"]: r for r in self.all("SELECT a.*,u.name `by_name` FROM assets a JOIN users u ON u.id=a.by WHERE project=? AND deleted=0", p)}
        def seen(r):
            hop = 0
            while r:
                if r["admin_only"] and (not admin or w.ai):
                    return False
                if r["parent"] is None:
                    return True
                r, hop = rows.get(r["parent"]), hop + 1
                if hop > 20:
                    return False
            return False
        return {i: r for i, r in rows.items() if seen(r)}

    def plain(self, p):
        """普通成员看得到的文件；对外分享也以这个为准。"""
        return self.assets(Who(0, "", ai="x"), p, False)

    def asset(self, w, p, i, folder=None):
        r = self.assets(w, p, self.role(w, p) != "member").get(i)
        if not r or (folder is not None and bool(r["folder"]) != folder):
            raise Err(404, "没有这个文件或文件夹")
        return r

    def top(self, p, name):
        return self.one("SELECT id FROM assets WHERE project=? AND parent IS NULL AND name=?", p, name)["id"]

    def chain(self, p, i):
        """从最外层到自己。"""
        out = []
        while i is not None:
            r = self.one("SELECT id,parent,name FROM assets WHERE id=? AND project=?", i, p)
            out.insert(0, r)
            i = r["parent"]
        return out

    def path(self, p, i):
        return self.root.joinpath(self.one("SELECT dir FROM projects WHERE id=?", p)["dir"], *[r["name"] for r in self.chain(p, i)])

    def real(self, p, i):
        """要打开的文件。只认项目文件夹里真实存在的文件，不跟着快捷链接走到别处。"""
        f = self.path(p, i)
        if not f.is_file() or not f.resolve().is_relative_to((self.root / self.one("SELECT dir FROM projects WHERE id=?", p)["dir"]).resolve()):
            raise Err(404, "这个文件已经不在项目文件夹里了")
        return f

    def place(self, w, p, parent):
        """能不能往这里放。成员和 AI 只能放进“成果”。不指定位置就放“成果”。"""
        role = self.edit(w, p)
        if parent is None:
            parent = self.top(p, BACK)
        self.asset(w, p, parent, True)
        up = self.chain(p, parent)
        if (role == "member" or w.ai) and up[0]["name"] != BACK:
            raise Err(403, f"“{GIVE}”由管理员整理，请放到“{BACK}”里")
        if len(up) > 6:
            raise Err(400, "文件夹套得太深了")
        return parent

    def move(self, a, b):
        try:
            os.rename(a, b)
        except OSError:
            raise Err(409, "没有成功，文件可能正被电脑上的其他程序打开，关掉再试")

    def free_name(self, p, parent, name, skip=0):
        used = {r["name"].lower() for r in self.all("SELECT name FROM assets WHERE project=? AND parent IS ? AND deleted=0 AND id!=?", p, parent, skip)}
        own = self.one("SELECT name,parent FROM assets WHERE id=? AND deleted=0", skip)
        try:
            there = os.listdir(self.path(p, parent))
        except OSError:
            raise Err(409, "项目文件夹打不开，可能被移走或删掉了")
        used |= {n.lower() for n in there} - ({own["name"].lower()} if own and own["parent"] == parent else set())
        stem, dot, ext = name.rpartition(".")
        if not stem:
            stem, dot, ext = name, "", ""
        out, n = name, 2
        while out.lower() in used:
            out, n = f"{stem} ({n}){dot}{ext}", n + 1
        if sum(len(r["name"]) + 1 for r in self.chain(p, parent)) + len(out) > 170:
            raise Err(400, "名称太长了，请改短一点")
        return out

    @staticmethod
    def file_name(v):
        v = line(v, "名称", 120)
        if re.search(r'[\\/:*?"<>|]', v) or v.startswith((".", "~$")) or v.endswith("."):
            raise Err(400, "名称里不能有 \\ / : * ? \" < > |，开头和结尾也不能是点")
        if re.fullmatch(r"(?i)(con|prn|aux|nul|com\d|lpt\d|desktop\.ini|thumbs\.db)(\..*)?", v):
            raise Err(400, "这个名称是电脑系统保留的，请换一个")
        return v

    def new_folder(self, w, p, b):
        parent = self.place(w, p, num(b.get("parent"), "位置"))
        i = self.put_asset(w, p, parent, self.file_name(b.get("name")), 1, 0)
        self.path(p, i).mkdir()
        return {"id": i}

    def put_asset(self, w, p, parent, name, folder, size, admin_only=0, note=""):
        if self.one("SELECT count(*) n FROM assets WHERE project=? AND deleted=0", p)["n"] >= 5000:
            raise Err(409, "文件太多了，请先整理")
        name = self.free_name(p, parent, name)
        i = self.run("INSERT INTO assets(project,parent,folder,name,size,admin_only,by,ai,updated,note) VALUES(?,?,?,?,?,?,?,?,?,?)", p, parent, folder, name, size, admin_only, w.id, w.ai, now(), note)
        if not folder and i in self.plain(p):
            self.say(w, p, "asset", "添加文件：" + name, i)
        self.bump(p)
        return i

    def can_upload(self, w, p, parent, name, size, admin_only):
        parent, name = self.place(w, p, parent), self.file_name(name)
        if admin_only and (self.role(w, p) == "member" or w.ai):
            raise Err(403, "只有管理员能设为仅管理员可见")
        if size > MAX_FILE:
            raise Err(413, "单个文件最多 30 MB")
        if (self.one("SELECT sum(size) s FROM assets WHERE project=? AND deleted<2", p)["s"] or 0) + size > MAX_PROJECT:
            raise Err(409, "项目空间已用完（2 GB）")
        return parent, name

    def add_file(self, w, p, parent, name, tmp, admin_only=False, note=None):
        size = tmp.stat().st_size
        parent, name = self.can_upload(w, p, parent, name, size, admin_only)
        i = self.put_asset(w, p, parent, name, 0, size, 1 if admin_only else 0, line(note, "说明", 120, False))
        self.move(tmp, self.path(p, i))
        self.run("UPDATE assets SET mtime=? WHERE id=?", int(self.path(p, i).stat().st_mtime), i)
        return {"id": i}

    def own_asset(self, w, p, r):
        if r["parent"] is None:
            raise Err(403, f"“{GIVE}”和“{BACK}”是固定的文件夹")
        if self.role(w, p) == "member" and (r["by"] != w.id or self.chain(p, r["id"])[0]["name"] != BACK):
            raise Err(403, "只有添加的人或管理员能改")

    def edit_asset(self, w, p, i, b):
        role = self.edit(w, p)
        r = self.asset(w, p, i)
        self.own_asset(w, p, r)
        old, parent = self.path(p, i), r["parent"]
        if "parent" in b and b["parent"] != parent:
            parent = self.place(w, p, num(b["parent"], "位置"))
            if i in [x["id"] for x in self.chain(p, parent)]:
                raise Err(400, "不能放进它自己里面")
        name = self.file_name(b["name"]) if "name" in b else r["name"]
        if "admin_only" in b and role == "member":
            raise Err(403, "只有管理员能改可见范围")
        only = (1 if b["admin_only"] is True else 0) if "admin_only" in b else r["admin_only"]
        note = line(b["note"], "说明", 120, False) if "note" in b else r["note"]
        if (parent, name) != (r["parent"], r["name"]):
            name = self.free_name(p, parent, name, i)
        self.run("UPDATE assets SET parent=?,name=?,admin_only=?,note=?,updated=? WHERE id=?", parent, name, only, note, now(), i)
        new = self.path(p, i)
        if new != old:
            self.move(old, new)
        self.bump(p)

    def drop_asset(self, w, p, i, back=False):
        self.edit(w, p)
        if back:
            r = self.one("SELECT * FROM assets WHERE id=? AND project=? AND deleted=1", i, p)
            if not r:
                raise Err(404, "没有这个文件")
            self.asset(w, p, r["parent"], True)
        else:
            r = self.asset(w, p, i)
        self.own_asset(w, p, r)
        trash = self.root / ".trash" / str(i)
        if back:
            self.run("UPDATE assets SET deleted=0,name=? WHERE id=?", self.free_name(p, r["parent"], r["name"], i), i)
            self.move(trash, self.path(p, i))
        else:
            if r["folder"] and self.one("SELECT 1 x FROM assets WHERE parent=? AND deleted=0", i):
                raise Err(409, "文件夹里还有东西，先移走或删掉")
            here = self.path(p, i)
            self.run("UPDATE assets SET deleted=1 WHERE id=?", i)
            self.move(here, trash)
        self.bump(p)

    def scan(self, p, every=10):
        """有人直接在电脑上往项目文件夹里放、改、删文件时，把名单对齐。新放进来的先只有管理员看得到。"""
        t = time.monotonic()
        with self.lock:
            pr = self.one("SELECT id,dir,owner FROM projects WHERE id=? AND archived=0", p)
            if not pr or t - self.scanned.get(p, -1e9) < every:
                return
            self.scanned[p] = t
        top, found = self.root / pr["dir"], {}
        def walk(d, rel):
            for e in os.scandir(d):
                with contextlib.suppress(Err, OSError):
                    if e.is_symlink() or self.file_name(e.name) != e.name or len(rel) > 6 or len(found) > 6000:
                        continue
                    sub = e.is_dir(follow_symlinks=False)
                    st = e.stat(follow_symlinks=False)
                    found[(*rel, e.name.lower())] = (sub, 0 if sub else st.st_size, int(st.st_mtime), e.name)
                    if sub:
                        walk(e.path, (*rel, e.name.lower()))
        try:
            for n in (GIVE, BACK):
                walk(top / n, (n,))
        except OSError:
            return  # 硬盘没接上时什么都不动
        self.tx(self.settle, pr, found)

    def settle(self, pr, found):
        """名字不分大小写，和 Windows 一样。"""
        p, ids, new = pr["id"], {}, 0
        rows = {r["id"]: r for r in self.all("SELECT * FROM assets WHERE project=? AND deleted=0", p)}
        def names(r):
            up = names(rows[r["parent"]]) if r["parent"] in rows else ()
            return (*up, r["name"].lower())
        for r in sorted(rows.values(), key=lambda r: len(names(r))):
            n = names(r)
            f = found.get(n)
            if r["parent"] is None:
                ids[n] = r["id"]
            elif f and f[0] == bool(r["folder"]):
                ids[n] = r["id"]
                if f[3] != r["name"] or (not f[0] and f[1:3] != (r["size"], r["mtime"])):
                    self.run("UPDATE assets SET name=?,size=?,mtime=?,updated=? WHERE id=?", f[3], f[1], f[2], f[2] or now(), r["id"])
                    self.bump(p)
            elif f or not self.path(p, r["id"]).exists():
                self.run("UPDATE assets SET deleted=2 WHERE id=?", r["id"])
                self.bump(p)
            else:
                ids[n] = r["id"]  # 刚刚从网页放进来的，下次再看
        for n, (sub, size, mt, name) in sorted(found.items(), key=lambda x: len(x[0])):
            if n in ids or n[:-1] not in ids or len(ids) > 5000 or not (self.path(p, ids[n[:-1]]) / name).exists():
                continue
            ids[n] = self.run("INSERT INTO assets(project,parent,folder,name,size,admin_only,by,updated,mtime) VALUES(?,?,?,?,?,1,?,?,?)", p, ids[n[:-1]], 1 if sub else 0, name, size, pr["owner"], now(), mt)
            if not sub and (new := new + 1) <= 5:
                self.say(Who(pr["owner"], ""), p, "asset", "从电脑文件夹放入：" + name, ids[n])
            self.bump(p)

    # ---- 对外分享：选几个文件，生成只读链接；不用登录，也看不到项目里别的东西
    def shares(self, p):
        out = self.all("SELECT id,token,title,items,code,created,expires,opens,last FROM shares WHERE project=? AND closed IS NULL AND (expires IS NULL OR expires>?) ORDER BY id DESC", p, now())
        for x in out:
            x["items"] = len(self.share_items(p, x["items"]))
        return out

    def share_items(self, p, items):
        seen = self.plain(p)
        return [seen[i] for i in json.loads(items) if i in seen and kind(seen[i])]

    def new_share(self, w, p, b):
        self.edit(w, p, True)
        items, days = b.get("items"), b.get("days")
        if not isinstance(items, list) or not 1 <= len(items) <= 50 or any(isinstance(i, bool) or not isinstance(i, int) for i in items):
            raise Err(400, "请选 1 到 50 个文件")
        items, seen = list(dict.fromkeys(items)), self.plain(p)
        for i in items:
            if i not in seen:
                raise Err(400, "有文件不在了，或者是仅管理员可见的，不能分享出去")
            if not kind(seen[i]):
                raise Err(400, f"「{seen[i]['name']}」在手机上打不开，请先转成 PDF 再分享")
        if days is not None and (isinstance(days, bool) or not isinstance(days, int) or not 1 <= days <= 365):
            raise Err(400, "有效期不对")
        code = None if b.get("code") is False else f"{secrets.randbelow(10**6):06d}"
        t = secrets.token_urlsafe(16)
        i = self.run("INSERT INTO shares(project,token,title,intro,items,code,by,created,expires) VALUES(?,?,?,?,?,?,?,?,?)", p, t, line(b.get("title"), "标题", 40), text(b.get("intro"), "说明", 300),
                     json.dumps(items), code, w.id, now(), None if days is None else now() + days * DAY)
        self.bump(p)
        return {"id": i, "path": f"/s/{t}/", "code": code}

    def close_share(self, w, p, i):
        self.role(w, p, True)
        if not self.one("SELECT 1 x FROM shares WHERE id=? AND project=?", i, p):
            raise Err(404, "没有这个分享")
        self.run("UPDATE shares SET closed=coalesce(closed,?) WHERE id=?", now(), i)
        self.bump(p)

    def find_share(self, token):
        """打开中的分享和它的内容。关闭、过期、不存在的都一样回答。"""
        x = self.one("SELECT * FROM shares WHERE token=? AND closed IS NULL AND (expires IS NULL OR expires>?)", token, now())
        if x:
            x["items"] = self.share_items(x["project"], x["items"])
            x["pass"] = hmac.new(self.one("SELECT v FROM meta WHERE k='secret'")["v"].encode(), f"{x['id']}:{token}:{x['code']}".encode(), "sha256").hexdigest()
        return x

    def opened(self, i):
        self.run("UPDATE shares SET opens=opens+1,last=? WHERE id=?", now(), i)

    # ---- 一次取全
    def state(self, w, p):
        role = self.role(w, p)
        admin = role != "member"
        pr = self.one("SELECT id,name,intro,instruction,archived,rev,owner,created,dir,ref FROM projects WHERE id=?", p)
        linked = pr.pop("ref") is not None and w.admin
        plans = self.all("SELECT id,title,status,priority,tags,start,due,who,notes,sort,`by`,ai,created,updated,(SELECT count(*) FROM comments c WHERE c.plan=plans.id) talk FROM plans WHERE project=? AND deleted=0 ORDER BY sort,id", p)
        for x in plans:
            x["tags"] = json.loads(x["tags"])
        feed = self.all("SELECT * FROM feed WHERE project=? ORDER BY id DESC LIMIT 200", p)
        seen = self.assets(w, p, admin)
        people = self.all("SELECT u.id,u.name,m.role,m.status,m.created FROM members m JOIN users u ON u.id=m.user WHERE m.project=?" + ("" if admin else " AND m.status='active'") + " ORDER BY m.created", p)
        ais = self.all("SELECT user,label,used FROM keys WHERE project=? AND revoked=0 AND expires>? AND used IS NOT NULL ORDER BY id", p, now())
        for x in people:      # 大家看得到谁带了哪个 AI、十分钟内有没有在用
            x["ais"] = [{"label": k["label"], "on": now() - k["used"] < 600} for k in ais if k["user"] == x["id"] and x["status"] == "active"]
        for x in feed:
            x["to"] = json.loads(x.pop("to_ids"))
        ids = {r["id"] for r in self.all("SELECT id FROM tasks WHERE project=? AND (shared=1 OR `by`=?)", p, w.id)}
        feed = [x for x in feed if not (x["kind"] == "asset" and x["ref"] not in seen) and not (x["kind"] == "task" and x["ref"] not in ids)]
        return {
            "project": pr, "linked": linked, "role": role, "me": w.id, "plans": plans, "feed": feed,
            "people": people,
            "past": self.all("SELECT DISTINCT u.id,u.name FROM users u JOIN feed f ON f.user=u.id WHERE f.project=? AND u.id NOT IN(SELECT user FROM members WHERE project=?)", p, p),
            "tasks": self.all("SELECT id,title,plan,`by`,shared,who,status,doer,ai,created,updated FROM tasks WHERE project=? AND (shared=1 OR `by`=?) ORDER BY updated DESC", p, w.id),
            "assets": [{k: r[k] for k in ("id", "parent", "folder", "name", "size", "admin_only", "by", "by_name", "ai", "updated", "note")} for r in seen.values()],
            "shares": self.shares(p) if admin else [], "place": f"{SHOWN}\\{pr['dir']}" if SHOWN and w.admin else "",
            "used": self.one("SELECT coalesce(sum(size),0) s FROM assets WHERE project=? AND deleted<2", p)["s"], "space": MAX_PROJECT,
            "keys": self.all("SELECT k.id,k.user,k.label,k.created,k.expires,k.used FROM keys k WHERE project=? AND revoked=0 AND expires>?" + ("" if admin else f" AND user={int(w.id)}") + " ORDER BY id", p, now()),
            "invites": self.one("SELECT count(*) n FROM links WHERE kind='invite' AND project=? AND expires>?", p, now())["n"] if admin else 0,
        }

    # ---- 备份：每小时更新当天那份数据库，留 14 天；项目文件夹照样子抄一份，只增不删
    def backup(self, to):
        to = Path(to)
        to.mkdir(parents=True, exist_ok=True)
        name, part = to / time.strftime("collab-%Y%m%d.db"), to / "part.tmp"
        part.unlink(missing_ok=True)
        dst = sqlite3.connect(part)
        with self.lock:
            self.db.backup(dst)
        dst.close()
        os.replace(part, name)
        for old in sorted(to.glob("collab-*.db"))[:-14]:
            old.unlink()
        for here, dirs, files in os.walk(self.root):
            if Path(here) == self.root:
                dirs[:] = [d for d in dirs if not d.startswith(".")]
            out = to / "files" / Path(here).relative_to(self.root)
            for f in files:
                a, b = Path(here) / f, out / f
                with contextlib.suppress(FileNotFoundError):
                    if a.is_symlink() or (b.exists() and b.stat().st_size == a.stat().st_size and int(b.stat().st_mtime) >= int(a.stat().st_mtime)):
                        continue
                    out.mkdir(parents=True, exist_ok=True)
                    shutil.copyfile(a, to / "part.tmp")
                    os.replace(to / "part.tmp", b)
        return True
