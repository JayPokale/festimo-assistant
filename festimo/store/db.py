"""SQL store for vendors, facts, questions and chats.

Same pattern as rag-chatbot's rates DB: Postgres when PG_DSN is set and reachable, otherwise a local
SQLite file, so the demo runs anywhere. Queries are written once with `?` placeholders; the Postgres
path rewrites them to `%s` and fetches new ids with RETURNING. Facts are bitemporal (valid_from /
valid_to + status), like rag-chatbot's gst_rates table.
"""
import json
import sqlite3
import threading
import time

from ..config import get_settings
from ..logging_utils import get_logger

log = get_logger("store")
lock = threading.RLock()
_conn = None
backend = "none"  # postgres | sqlite

TABLES = ["vendors", "attributes", "facts", "faq", "gaps", "gap_subs", "vmsgs", "chats", "messages", "events"]
_ID_TABLES = {"vendors", "facts", "faq", "gaps", "vmsgs", "messages", "events"}

SCHEMA = """
CREATE TABLE IF NOT EXISTS vendors(id INTEGER PRIMARY KEY, name TEXT, category TEXT, base TEXT,
  email TEXT, blurb TEXT, reply_h REAL);
CREATE TABLE IF NOT EXISTS attributes(key TEXT PRIMARY KEY, label TEXT, scope TEXT, yesno INTEGER,
  ttl_days INTEGER, template TEXT);
CREATE TABLE IF NOT EXISTS facts(id INTEGER PRIMARY KEY, vendor_id INTEGER, attribute TEXT, scope TEXT,
  scope_key TEXT, value TEXT, source TEXT, gap_id INTEGER, status TEXT DEFAULT 'active',
  valid_from REAL, valid_to REAL, expires_at REAL, prev_id INTEGER);
CREATE INDEX IF NOT EXISTS facts_lookup ON facts(vendor_id, attribute, status);
CREATE TABLE IF NOT EXISTS faq(id INTEGER PRIMARY KEY, q TEXT, a TEXT, source TEXT, created_at REAL);
CREATE TABLE IF NOT EXISTS gaps(id INTEGER PRIMARY KEY, answerer TEXT, vendor_id INTEGER, attribute TEXT,
  target TEXT, scope TEXT, scope_key TEXT, question TEXT, status TEXT, token TEXT, created_at REAL,
  reminded_at REAL, answered_at REAL, fact_id INTEGER, reply TEXT, extraction TEXT, reasons TEXT,
  clarified INTEGER DEFAULT 0, origin_chat TEXT);
CREATE TABLE IF NOT EXISTS gap_subs(gap_id INTEGER, chat_id TEXT, created_at REAL, notified_at REAL,
  PRIMARY KEY(gap_id, chat_id));
CREATE TABLE IF NOT EXISTS vmsgs(id INTEGER PRIMARY KEY, gap_id INTEGER, direction TEXT, channel TEXT,
  body TEXT, created_at REAL);
CREATE TABLE IF NOT EXISTS chats(id TEXT PRIMARY KEY, host_name TEXT, created_at REAL);
CREATE TABLE IF NOT EXISTS messages(id INTEGER PRIMARY KEY, chat_id TEXT, role TEXT, text TEXT, meta TEXT,
  created_at REAL);
CREATE TABLE IF NOT EXISTS events(id INTEGER PRIMARY KEY, kind TEXT, text TEXT, created_at REAL);
"""


def _pg(sql: str) -> str:
    return (sql.replace("INTEGER PRIMARY KEY,", "BIGSERIAL PRIMARY KEY,")
               .replace(" REAL", " DOUBLE PRECISION").replace("?", "%s"))


def init(path: str | None = None) -> str:
    """Open the store. An explicit `path` forces SQLite (tests). Returns the backend name."""
    global _conn, backend
    dsn = "" if path else get_settings().pg_dsn
    if dsn:
        try:
            import psycopg
            from psycopg.rows import dict_row

            _conn = psycopg.connect(dsn, connect_timeout=3, autocommit=True, row_factory=dict_row)
            _conn.execute(_pg(SCHEMA))
            backend = "postgres"
            log.info("connected postgres")
            return backend
        except Exception as e:
            log.warning("postgres unavailable (%s); using SQLite", e)
    _conn = sqlite3.connect(path or get_settings().sqlite_path, check_same_thread=False, isolation_level=None)
    _conn.row_factory = sqlite3.Row
    _conn.execute("PRAGMA journal_mode=WAL")
    _conn.executescript(SCHEMA)
    backend = "sqlite"
    return backend


def drop_all() -> None:
    with lock:
        if backend == "postgres":
            _conn.execute(f"DROP TABLE IF EXISTS {', '.join(TABLES)} CASCADE")
            _conn.execute(_pg(SCHEMA))
        else:
            _conn.executescript("".join(f"DROP TABLE IF EXISTS {t};" for t in TABLES))
            _conn.executescript(SCHEMA)


def _exec(sql: str, args):
    if backend == "postgres":
        return _conn.execute(_pg(sql), args)
    return _conn.execute(sql, args)


def rows(sql: str, *args) -> list[dict]:
    with lock:
        return [dict(r) for r in _exec(sql, args).fetchall()]


def one(sql: str, *args) -> dict | None:
    r = rows(sql, *args)
    return r[0] if r else None


def scalar(sql: str, *args):
    with lock:
        r = _exec(sql, args).fetchone()
    if r is None:
        return None
    return next(iter(r.values())) if isinstance(r, dict) else r[0]


def run(sql: str, *args) -> int | None:
    """Execute a write. For an INSERT into a table with an id column, returns the new id."""
    with lock:
        if backend == "postgres":
            s = sql.lstrip()
            table = s.split("(")[0].split()[-1] if s.upper().startswith("INSERT INTO") else ""
            if table in _ID_TABLES:
                return _exec(sql + " RETURNING id", args).fetchone()["id"]
            _exec(sql, args)
            return None
        return _exec(sql, args).lastrowid


def now() -> float:
    return time.time()


def J(x) -> str:
    return json.dumps(x)


def L(s):
    return json.loads(s) if s else None


def event(kind: str, text: str) -> None:
    run("INSERT INTO events(kind, text, created_at) VALUES(?,?,?)", kind, text, now())
