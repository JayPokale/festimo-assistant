from fastapi.testclient import TestClient

from festimo.api.main import app
from festimo.knowledge import gaps

PA = dict(intent="vendor_fact", vendor="Sugar & Spark Bakery", attribute="delivers_to", location="Palo Alto",
          question="Do you deliver to Palo Alto?")


def _open(client):
    cid = client.post("/api/chats", json={}).json()["id"]
    r = client.post(f"/api/chats/{cid}/messages", json={"text": "q"}).json()["bot"]
    return gaps.get(r["meta"]["gap_id"])


def test_inbound_email_checks_sender_and_threads_by_reply_address(understand, extracted):
    c = TestClient(app)  # no lifespan: the test DB fixture is already initialised
    understand(**PA)
    g = _open(c)
    to = f"ask+{g['id']}.{g['token']}@reply.festimo.ai"
    body = "Yes, $25 extra.\n\nOn Mon, Festimo wrote:\n> Do you deliver to Palo Alto?"
    assert c.post("/api/webhooks/email", json={"sender": "mallory@evil.test", "to": to, "text": body}).status_code == 403
    extracted(answer="conditional", conditions=[{"type": "surcharge", "amount": 25}],
              note="$25 extra charge.", quote="Yes, $25 extra")
    r = c.post("/api/webhooks/email", json={"sender": "Maria <sugarsparkbakery@example.com>", "to": to, "text": body})
    assert r.status_code == 200 and r.json()["status"] == "published"
    assert gaps.get(g["id"])["reply"] == "Yes, $25 extra."  # quoted history stripped


def test_vendor_answer_api_rejects_bad_token(understand):
    c = TestClient(app)
    understand(**PA)
    g = _open(c)
    assert c.post(f"/api/gaps/{g['id']}/answer", json={"token": "x", "choice": "yes"}).status_code == 403
    assert c.post(f"/api/gaps/{g['id']}/answer", json={"token": g["token"], "choice": "yes"}).status_code == 200
    assert c.post(f"/api/gaps/{g['id']}/answer", json={"token": g["token"], "choice": "no"}).status_code == 409


def test_state_endpoint_shape(understand):
    c = TestClient(app)
    s = c.get("/api/state").json()
    assert {"stats", "vendors", "facts", "gaps", "events"} <= s.keys()
    assert len(s["vendors"]) == 6 and any(f["stale"] for f in s["facts"])
