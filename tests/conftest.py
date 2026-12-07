import pytest

from app import bot, db, extract, seed


@pytest.fixture(autouse=True)
def fresh_db(tmp_path):
    db.init(str(tmp_path / "test.db"))
    seed.seed()
    yield


@pytest.fixture
def understand(monkeypatch):
    """Script the NLU step: understand(**fields) sets what the next message 'means'."""
    box = {}

    def fake(chat_id, text):
        return bot.Understanding(**box["u"])

    monkeypatch.setattr(bot, "understand", fake)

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
