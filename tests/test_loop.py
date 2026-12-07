"""The self-learning loop end to end, with the LLM steps scripted."""
import pytest

from festimo import config
from festimo import pipeline as bot
from festimo.knowledge import gaps, kb
from festimo.store import db

PA = dict(intent="vendor_fact", vendor="Sugar & Spark Bakery", attribute="delivers_to", location="Palo Alto",
          question="Do you deliver to Palo Alto?")


def updates(chat_id):
    return [m for m in db.rows("SELECT * FROM messages WHERE chat_id=? AND role='bot'", chat_id)
            if '"update"' in m["meta"]]


def open_gap_for(chat="A"):
    _, r = bot.handle(chat, "q")
    return r, gaps.get(r["meta"]["gap_id"])


def test_miss_asks_once_dedups_then_learns_and_reuses(understand):
    understand(**PA)
    r1, g = open_gap_for("A")
    assert r1["meta"]["kind"] == "pending"
    _, r2 = bot.handle("B", "can they bring a cake to Palo Alto?")
    assert r2["meta"]["kind"] == "pending" and r2["meta"]["gap_id"] == g["id"]
    assert db.scalar("SELECT COUNT(*) FROM vmsgs WHERE direction='out'") == 1  # vendor pinged once
    assert gaps.waiting(g["id"]) == 2

    res = gaps.vendor_buttons(g["id"], g["token"], "yes_extra", 25)
    assert res["status"] == "published"
    assert len(updates("A")) == 1 and len(updates("B")) == 1
    assert "$25" in updates("A")[0]["text"]

    understand(**{**PA, "location": "94301"})  # same place, different words
    _, r3 = bot.handle("C", "deliver to 94301?")
    assert r3["meta"]["kind"] == "fact" and r3["meta"]["learned"]
    assert db.scalar("SELECT COUNT(*) FROM gaps") == 1


def test_token_and_double_answer_are_rejected(understand):
    understand(**PA)
    _, g = open_gap_for()
    with pytest.raises(gaps.Forbidden):
        gaps.vendor_buttons(g["id"], "nope", "yes")
    gaps.vendor_buttons(g["id"], g["token"], "yes")
    with pytest.raises(gaps.Conflict):
        gaps.vendor_buttons(g["id"], g["token"], "no")


def test_region_rule_answers_other_pending_questions(understand, extracted):
    understand(**{**PA, "location": "Mountain View"})
    _, mv = open_gap_for("A")
    understand(**{**PA, "location": "Los Altos"})
    _, la = open_gap_for("B")
    reply = "Yes! Anywhere in Santa Clara County, $25 extra outside San Jose."
    extracted(answer="conditional", conditions=[{"type": "surcharge", "amount": 25}],
              scope={"type": "county", "counties": ["Santa Clara County"]},
              note="Delivers anywhere in Santa Clara County; $25 extra outside San Jose.",
              quote="Anywhere in Santa Clara County, $25 extra outside San Jose")
    assert gaps.vendor_text(mv["id"], mv["token"], reply)["status"] == "published"
    assert gaps.get(la["id"])["status"] == "answered"  # never had to ask about Los Altos
    assert len(updates("B")) == 1
    understand(**{**PA, "location": "Gilroy"})
    _, r = bot.handle("C", "q")
    assert r["meta"]["kind"] == "fact"


def test_unclear_reply_clarifies_once_then_goes_to_review(understand, extracted):
    understand(**PA)
    _, g = open_gap_for()
    extracted(answer="unclear", quote="")
    assert gaps.vendor_text(g["id"], g["token"], "call me")["status"] == "clarifying"
    assert gaps.vendor_text(g["id"], g["token"], "maybe?")["status"] == "in_review"
    assert gaps.review(g["id"], "yes")["status"] == "published"
    assert kb.lookup(g["vendor_id"], "delivers_to", g["target"])["source"] == "ops_review"


def test_platform_gap_is_answered_by_ops_and_becomes_faq(understand, monkeypatch):
    monkeypatch.setattr(bot, "chat_json", lambda *a, **k: bot.FaqPick())
    understand(intent="platform", question="Can I use my own vendors?")
    _, r = bot.handle("A", "Can I use my own vendors?")
    assert r["meta"]["kind"] == "pending" and r["meta"]["answerer"] == "ops"
    gaps.ops_answer(r["meta"]["gap_id"], "Yes, you can invite your own vendors.")
    assert db.scalar("SELECT COUNT(*) FROM faq WHERE source='ops'") == 1
    assert "invite your own vendors" in updates("A")[0]["text"]


def test_sla_reminds_then_expires(understand):
    understand(**PA)
    _, g = open_gap_for()
    db.run("UPDATE gaps SET created_at=created_at-? WHERE id=?", config.REMIND_AFTER_S + 1, g["id"])
    gaps.sla_tick()
    assert gaps.get(g["id"])["status"] == "reminded"
    db.run("UPDATE gaps SET created_at=created_at-? WHERE id=?", config.EXPIRE_AFTER_S, g["id"])
    gaps.sla_tick()
    assert gaps.get(g["id"])["status"] == "expired"
    assert "hasn't replied" in updates("A")[0]["text"]


def test_stale_fact_is_answered_and_reverified(understand):
    understand(intent="vendor_fact", vendor="Bounce Bay", attribute="setup_fee", question="Setup fee?")
    _, r = bot.handle("A", "setup fee?")
    assert r["meta"]["kind"] == "stale"
    assert db.scalar("SELECT COUNT(*) FROM gaps WHERE status='sent'") == 1


def test_host_daily_limit(understand, monkeypatch):
    monkeypatch.setattr(config, "HOST_DAILY_ASK_LIMIT", 1)
    understand(**PA)
    bot.handle("A", "q")
    understand(**{**PA, "location": "Gilroy"})
    _, r = bot.handle("A", "q")
    assert r["meta"]["kind"] == "limit"
