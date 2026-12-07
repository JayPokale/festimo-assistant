import os
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent

_env = ROOT / ".env"
if _env.exists():
    for _line in _env.read_text().splitlines():
        _line = _line.strip()
        if _line and not _line.startswith("#") and "=" in _line:
            _k, _v = _line.split("=", 1)
            os.environ.setdefault(_k.strip(), _v.strip())

LLM_BASE_URL = os.getenv("LLM_BASE_URL", "http://47.29.24.146:8002/v1")
LLM_MODEL = os.getenv("LLM_MODEL", "qwen-122b")
LLM_API_KEY = os.getenv("LLM_API_KEY", "")

DB_PATH = os.getenv("DB_PATH", str(ROOT / "festimo.db"))
SECRET = os.getenv("APP_SECRET", "dev-secret-change-me")
PUBLIC_URL = os.getenv("PUBLIC_URL", "http://localhost:8000").rstrip("/")

REMIND_AFTER_S = int(os.getenv("REMIND_AFTER_S", 24 * 3600))
EXPIRE_AFTER_S = int(os.getenv("EXPIRE_AFTER_S", 72 * 3600))
HOST_DAILY_ASK_LIMIT = int(os.getenv("HOST_DAILY_ASK_LIMIT", 5))
VENDOR_DAILY_ASK_LIMIT = int(os.getenv("VENDOR_DAILY_ASK_LIMIT", 10))

SMTP_HOST = os.getenv("SMTP_HOST", "")
SMTP_PORT = int(os.getenv("SMTP_PORT", 587))
SMTP_USER = os.getenv("SMTP_USER", "")
SMTP_PASS = os.getenv("SMTP_PASS", "")
SMTP_FROM = os.getenv("SMTP_FROM", "")
VENDOR_EMAIL_OVERRIDE = os.getenv("VENDOR_EMAIL_OVERRIDE", "")
REPLY_DOMAIN = os.getenv("REPLY_DOMAIN", "")
