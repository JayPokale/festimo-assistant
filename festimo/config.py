"""Central config (from rag-chatbot): merges .env + configs/*.yaml. Single source of truth.

Every external store is optional. Leave PG_DSN / QDRANT_URL / REDIS_URL empty and the app runs on
SQLite + embedded Qdrant + in-memory cache; `./demo.sh` fills them in when docker compose is up.
"""
from __future__ import annotations

import os
from functools import lru_cache
from pathlib import Path
from typing import Any

import yaml

ROOT = Path(__file__).resolve().parent.parent

try:
    from dotenv import load_dotenv

    load_dotenv(ROOT / ".env")
except Exception:  # dotenv optional
    pass
CONFIG_DIR = ROOT / "configs"
DATA_DIR = Path(os.getenv("FESTIMO_DATA_DIR") or (ROOT / "data"))


def _yaml(name: str) -> dict[str, Any]:
    path = CONFIG_DIR / name
    if not path.exists():
        return {}
    return yaml.safe_load(path.read_text()) or {}


class Settings:
    """Env-backed runtime settings + yaml knobs."""

    def __init__(self) -> None:
        # LLM (OpenAI-compatible; self-hosted vLLM qwen-122b for Festimo)
        self.llm_base_url = os.getenv("LLM_BASE_URL", "http://47.29.24.146:8002/v1")
        self.llm_api_key = os.getenv("LLM_API_KEY", "EMPTY")
        self.llm_model = os.getenv("LLM_MODEL", "qwen-122b")
        self.llm_model_small = os.getenv("LLM_MODEL_SMALL") or self.llm_model
        self.embed_model = os.getenv("EMBED_MODEL", "BAAI/bge-m3")
        self.rerank_model = os.getenv("RERANK_MODEL", "BAAI/bge-reranker-v2-m3")

        # stores: server when configured + reachable, else the local fallback
        self.qdrant_url = os.getenv("QDRANT_URL", "")
        self.qdrant_path = os.getenv("QDRANT_PATH", str(ROOT / "qdrant_data"))
        self.qdrant_collection = os.getenv("QDRANT_COLLECTION", "festimo_kb")
        self.pg_dsn = os.getenv("PG_DSN", "")
        self.sqlite_path = os.getenv("DB_PATH", str(ROOT / "festimo.db"))
        self.redis_url = os.getenv("REDIS_URL", "")

        self.cache_enabled = os.getenv("CACHE_ENABLED", "true").lower() == "true"

        # yaml knobs
        self.pipeline = _yaml("pipeline.yaml")
        self.models = _yaml("models.yaml")

    def p(self, *keys: str, default: Any = None) -> Any:
        """Nested pipeline.yaml getter: settings.p('retrieval','rerank_top_n')."""
        node: Any = self.pipeline
        for k in keys:
            if not isinstance(node, dict) or k not in node:
                return default
            node = node[k]
        return node


@lru_cache
def get_settings() -> Settings:
    return Settings()


# ---- Festimo knowledge-loop settings -------------------------------------------------------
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
