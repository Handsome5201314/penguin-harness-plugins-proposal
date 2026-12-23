"""管理员忘了密码时用：docker exec project-collab python3 admin.py reset <称呼>，得到一天内有效、只能用一次的重设链接。"""
import sys
from store import Store

if len(sys.argv) != 3 or sys.argv[1] != "reset":
    sys.exit(__doc__)
s = Store.__new__(Store)
import sqlite3, threading
from store import DATA
s.db, s.lock = sqlite3.connect(DATA / "collab.db", isolation_level=None), threading.RLock()
s.db.row_factory = sqlite3.Row
u = s.one("SELECT id FROM users WHERE name=?", sys.argv[2])
if not u:
    sys.exit("没有这个人")
print("http://localhost:18792/reset/" + s.tx(lambda: s.link("reset", u["id"], user=u["id"], days=1)))
