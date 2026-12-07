import os

# Offline, local-fallback test environment: no LLM, no Postgres/Qdrant/Redis servers. Set before any
# festimo import (python-dotenv never overrides variables that already exist).
for _k, _v in {"LLM_BASE_URL": "", "LLM_API_KEY": "", "PG_DSN": "", "QDRANT_URL": "", "QDRANT_PATH": "",
               "REDIS_URL": "", "LLM_BURST_BACKOFF": "0", "APP_PASSWORD": ""}.items():
    os.environ[_k] = _v

import pytest  # noqa: E402

from festimo.cache import get_cache  # noqa: E402
from festimo.knowledge import extract, index, seed  # noqa: E402
from festimo.query import understanding  # noqa: E402
from festimo.store import db  # noqa: E402


@pytest.fixture(autouse=True)
def fresh_db(tmp_path):
    db.init(str(tmp_path / "test.db"))
    seed.seed()
    index.rebuild()                 # in-memory Qdrant fallback + hash embedder (light mode)
    get_cache().invalidate_all()
    yield


@pytest.fixture
def understand(monkeypatch):
    """Script the NLU step: understand(**fields) sets what the next message 'means'."""
    box = {}
    monkeypatch.setattr(understanding, "understand",
                        lambda text, history=None: understanding.Understanding(**box["u"]))

    def set_(**u):
        box["u"] = {"question": "q", **u}

    return set_


@pytest.fixture
def extracted(monkeypatch):
    """Script the reply extractor."""
    box = {}
    monkeypatch.setattr(extract, "extract", lambda gap, vendor, reply: extract.Extraction(**box["x"]))

    def set_(**x):
        box["x"] = x

    return set_
