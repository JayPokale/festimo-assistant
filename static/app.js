// Festimo Assistant demo UI: customer chat (front of house) + live system console (backstage).
const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

async function api(path, body) {
  const opts = body === undefined ? {} : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) };
  const r = await fetch(path, opts);
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.detail || r.statusText);
  return data;
}

const store = {
  get: (k) => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* private mode */ } },
};

const S = {
  chatId: null, hostName: "", lastId: 0, rendered: new Set(), busy: false, polling: false,
  vendorId: null, tab: "inbox", data: null, inbox: {}, sigs: {}, drafts: {},
  seenFacts: null, freshFacts: new Map(), seenEvents: 0, lastStats: {},
};

const SUGGESTIONS = [
  "Does Sugar & Spark Bakery deliver to Palo Alto?",
  "Can Sugar & Spark bring a cake to Sunnyvale?",
  "Who can cater a party in Redwood City?",
  "Can Sugar & Spark make a gluten-free cake?",
  "Is DJ Nova free on New Year's Eve?",
  "What's Bounce Bay's setup fee?",
  "Can I use my own vendors with Festimo?",
  "Is Festimo available in Seattle?",
];

const SRC = {
  vendor_profile: "vendor profile", vendor_button: "one-click reply",
  vendor_text: "free-text reply · AI-read", ops_review: "ops-reviewed",
};
const LEARNED = new Set(["vendor_button", "vendor_text", "ops_review"]);
const STATUS = { sent: "waiting", reminded: "reminded", clarifying: "clarifying", in_review: "in review", answered: "answered", expired: "expired", discarded: "discarded" };
const CHANNEL = { portal: "portal", email: "email", button: "one-click" };
const ICON = { ask: "✉️", dedup: "🔗", reply: "💬", publish: "🧠", reuse: "♻️", review: "⚑", clarify: "↩", auto_resolve: "✨", notify: "🔔", remind: "⏰", expire: "⌛", email: "📧", error: "⚠️", system: "⚙️", guard: "🛡" };
const AWAITING = new Set(["sent", "reminded", "clarifying"]);

// ------------------------------------------------------------------ helpers
function ago(ts) {
  const s = Date.now() / 1000 - ts;
  if (s < 45) return "just now";
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  if (s < 86400) return `${Math.round(s / 3600)}h ago`;
  return `${Math.round(s / 86400)}d ago`;
}

function md(text) {
  const lines = esc(text)
    .replace(/\*\*(.+?)\*\*/g, "<b>$1</b>")
    .replace(/(^|\s)_(.+?)_(?=\s|$)/gm, "$1<em>$2</em>")
    .split("\n");
  let html = "", list = false;
  for (const l of lines) {
    if (l.startsWith("- ")) {
      if (!list) { html += "<ul>"; list = true; }
      html += `<li>${l.slice(2)}</li>`;
    } else {
      if (list) { html += "</ul>"; list = false; }
      if (l.trim()) html += `<p>${l}</p>`;
    }
  }
  return html + (list ? "</ul>" : "");
}

let toastTimer;
function toast(msg) {
  const t = $("#toast");
  t.textContent = msg;
  t.classList.add("on");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove("on"), 3200);
}

// ------------------------------------------------------------------ chat
function badge(m) {
  switch (m.kind) {
    case "fact": return m.learned ? ["b-learned", "♻ Learned answer"] : ["b-fact", "✓ Verified fact"];
    case "stale": return ["b-stale", "↻ Re-checking"];
    case "pending": return ["b-pending", m.answerer === "ops" ? "Asked Festimo team" : "Asked the vendor"];
    case "update": return ["b-update", "📬 New answer"];
    case "faq": return m.learned ? ["b-learned", "♻ Learned FAQ"] : ["b-faq", "Festimo FAQ"];
    case "discovery": return ["b-fact", "Vendor search"];
    case "clarify": return ["b-plain", "Quick question"];
    case "limit": return ["b-plain", "🛡 Guardrail"];
    case "guard": return ["b-plain", "🛡 Guardrail"];
    case "error": return ["b-pending", "Offline"];
    default: return null;
  }
}

function msgHTML(m) {
  if (m.role === "host") return `<div class="msg host">${esc(m.text)}</div>`;
  const meta = m.meta || {};
  const b = badge(meta);
  const gapAttr = meta.gap_id && meta.kind === "pending" ? ` data-pending-gap="${meta.gap_id}"` : "";
  let h = `<div class="msg bot${meta.kind === "update" ? " update" : ""}"${gapAttr}>`;
  if (b) h += `<span class="badge ${b[0]}">${esc(b[1])}</span>`;
  h += `<div class="body">${md(m.text)}</div>`;
  const p = meta.provenance;
  if (p) h += `<div class="prov"><b>✓</b> Confirmed by the vendor · ${esc(SRC[p.source] || p.source)} · ${ago(p.at)} · fact #${p.fact_id}</div>`;
  if (meta.actions?.length) {
    h += `<div class="actions">${meta.actions.map((a) => `<button class="chip" data-say="${esc(a.text)}">${esc(a.label)}</button>`).join("")}</div>`;
  }
  if (meta.trace?.length) {
    h += `<details class="trace"><summary>How I answered</summary><ol>${meta.trace
      .map(([k, v]) => `<li><b>${esc(k)}</b> · ${esc(v)}</li>`).join("")}</ol></details>`;
  }
  return h + "</div>";
}

function appendMessages(list, live = false) {
  const chat = $("#chat");
  let added = false;
  for (const m of list) {
    if (S.rendered.has(m.id)) continue;
    S.rendered.add(m.id);
    S.lastId = Math.max(S.lastId, m.id);
    chat.insertAdjacentHTML("beforeend", msgHTML(m));
    added = true;
    if (m.meta?.kind === "update" && m.meta.gap_id) {
      chat.querySelectorAll(`[data-pending-gap="${m.meta.gap_id}"] .b-pending`).forEach((el) => {
        el.className = "badge b-plain";
        el.textContent = "✓ Answered below";
      });
      if (live) toast("📬 An answer just came in for this customer");
    }
  }
  if (added) chat.scrollTop = chat.scrollHeight;
}

async function send(text) {
  text = text.trim();
  if (!text || S.busy) return;
  S.busy = true;
  const input = $("#input"), btn = $("#composer button");
  input.value = "";
  btn.disabled = true;
  const chat = $("#chat");
  chat.insertAdjacentHTML("beforeend", `<div class="msg host pending-host">${esc(text)}</div><div class="typing"><i></i><i></i><i></i></div>`);
  chat.scrollTop = chat.scrollHeight;
  try {
    const r = await api(`/api/chats/${S.chatId}/messages`, { text });
    chat.querySelectorAll(".pending-host, .typing").forEach((n) => n.remove());
    appendMessages([r.host, r.bot]);
    await refresh();
    guide(r.bot.meta || {});
  } catch (e) {
    chat.querySelectorAll(".typing").forEach((n) => n.remove());
    toast(e.message);
  } finally {
    S.busy = false;
    btn.disabled = false;
    input.focus();
  }
}

// Steer the backstage view to where the action is (demo guidance).
function guide(meta) {
  if (!["pending", "stale"].includes(meta.kind) || !S.data) return;
  const gid = meta.gap_id ?? S.data.gaps.find((g) => AWAITING.has(g.status))?.id;
  const g = S.data.gaps.find((x) => x.id === gid);
  if (!g) return;
  if (g.answerer === "ops") return switchTab("gaps");
  S.vendorId = g.vendor_id;
  switchTab("inbox");
  loadInbox();
}

async function newChat() {
  const c = await api("/api/chats", {});
  S.chatId = c.id;
  S.hostName = c.host_name;
  S.lastId = 0;
  S.rendered.clear();
  store.set("festimo.chat", c.id);
  $("#chat").innerHTML = "";
  $("#hostName").textContent = c.host_name;
}

// ------------------------------------------------------------------ backstage
function switchTab(tab) {
  S.tab = tab;
  document.querySelectorAll("#tabs button").forEach((b) => b.classList.toggle("on", b.dataset.tab === tab));
  document.querySelectorAll(".pane").forEach((p) => p.classList.toggle("on", p.id === `pane-${tab}`));
  renderBackstage(true);
}

// Re-render a pane only when its data changed, and never while someone is typing in it.
function paint(id, sig, html) {
  const pane = $(`#${id}`);
  const active = document.activeElement;
  if (pane.contains(active) && /INPUT|TEXTAREA/.test(active.tagName) && active.value) return;
  if (S.sigs[id] === sig) return;
  S.sigs[id] = sig;
  const top = pane.scrollTop;
  pane.innerHTML = html;
  pane.scrollTop = top;
  pane.querySelectorAll("[data-key]").forEach((el) => { if (S.drafts[el.dataset.key]) el.value = S.drafts[el.dataset.key]; });
}

function renderStats() {
  const s = S.data.stats;
  const tiles = [
    ["pct", s.answered_pct === null ? "–" : `${s.answered_pct}%`, "Answered from memory"],
    ["learned", s.learned, "Facts learned from humans"],
    ["open", s.open, "Questions out to humans"],
    ["saved", s.saved, "Vendor pings avoided"],
  ];
  const el = $("#stats");
  if (!el.children.length) {
    el.innerHTML = tiles.map(([k, , l]) => `<div class="stat"><div class="n" data-stat="${k}"></div><div class="l">${l}</div></div>`).join("");
  }
  for (const [k, v] of tiles) {
    const n = el.querySelector(`[data-stat="${k}"]`);
    if (n.textContent !== String(v)) {
      const had = n.textContent !== "";
      n.textContent = v;
      if (had) { n.classList.remove("bump"); void n.offsetWidth; n.classList.add("bump"); }
    }
  }
  const awaiting = S.data.gaps.filter((g) => g.answerer === "vendor" && AWAITING.has(g.status)).length;
  const review = S.data.gaps.filter((g) => g.status === "in_review" || (g.answerer === "ops" && AWAITING.has(g.status))).length;
  $("#cInbox").textContent = awaiting || "";
  $("#cReview").textContent = review || "";
  $("#cFacts").textContent = "";
}

function placeholderFor(g) {
  if (g.attribute === "delivers_to") return "…or reply in your own words, e.g. “Yes! Anywhere in Santa Clara County, $25 extra outside San Jose.”";
  if (g.attribute === "available_on") return "…or reply in your own words, e.g. “Booked in the afternoon, but free from 6pm.”";
  if (g.attribute === "custom") return "…or reply in your own words, e.g. “Yes, we can do eggless sponge for $10 extra.”";
  return "Reply in your own words, e.g. “We need about a week's notice.”";
}

function resultLine(g) {
  if (g.status === "answered") return `<div class="result ok">✓ Stored as fact #${g.fact_id}. Waiting hosts were notified automatically.</div>`;
  if (g.status === "in_review") return `<div class="result warn">⚑ Not auto-published: sent to Festimo review (${esc((g.reasons || []).join("; "))})</div>`;
  if (g.status === "expired") return `<div class="result warn">⌛ Expired with no reply. Hosts were told and shown alternatives.</div>`;
  if (g.status === "discarded") return `<div class="result warn">Discarded by ops.</div>`;
  return "";
}

function qCard(g) {
  const open = !!g.token;
  let h = `<div class="card${open ? " open" : ""}" data-gap="${g.id}">
    <div class="card-head"><span class="id">Q#${g.id}</span><span class="pill s-${g.status}">${STATUS[g.status] || g.status}</span>
    <span>${g.waiting} host${g.waiting === 1 ? "" : "s"} waiting</span><span>· ${ago(g.created_at)}</span></div>
    <div class="thread">${g.thread.map((t) => `<div class="bubble ${t.direction}"><small>${t.direction === "out" ? "Festimo assistant" : "You"} · ${CHANNEL[t.channel] || t.channel} · ${ago(t.created_at)}</small>${esc(t.body)}</div>`).join("")}</div>`;
  if (open) {
    h += `<div class="answer-box">`;
    if (g.yesno) {
      h += `<div class="quick">
        <button class="btn yes" data-choice="yes">Yes</button>
        <span class="extra"><button class="btn" data-choice="yes_extra">Yes, extra charge</button><label>$</label><input type="number" min="1" step="1" placeholder="25" data-key="amt-${g.id}"></span>
        <button class="btn no" data-choice="no">No</button></div>`;
    }
    h += `<textarea class="reply" data-key="txt-${g.id}" placeholder="${esc(placeholderFor(g))}"></textarea>
      <div class="row-end"><span class="hint">Free text: AI reads it → grounding checks → fact (or human review)</span>
      <button class="btn primary" data-choice="text">Send reply</button></div></div>`;
  } else {
    h += resultLine(g);
  }
  return h + "</div>";
}

function renderInbox() {
  const vs = S.data.vendors;
  if (!S.vendorId) S.vendorId = (vs.find((v) => v.open) || vs[0]).id;
  const v = vs.find((x) => x.id === S.vendorId) || vs[0];
  const items = S.inbox[v.id];
  const pills = vs.map((x) => `<button class="vpill${x.id === v.id ? " on" : ""}" data-vendor="${x.id}">${esc(x.name)}${x.open ? `<span class="dot">${x.open}</span>` : ""}</button>`).join("");
  const channel = S.data.email_enabled ? "email + vendor portal" : "vendor portal (set SMTP_* in .env to also email)";
  let body = `<div class="section-title">Vendors (fictional demo data)</div><div class="vendors">${pills}</div>
    <div class="vhead"><div><span class="eyebrow light">Viewing as vendor</span><h3>${esc(v.name)}</h3></div>
    <div class="meta">${esc(v.category)} · based in ${esc(v.base_name)} · usually replies ~${v.reply_h}h<br>${esc(v.email)} · ${channel}</div></div>
    <div class="section-title">Questions from Festimo</div>`;
  if (!items) body += `<div class="empty">Loading…</div>`;
  else if (!items.length) body += `<div class="empty">No questions yet. Ask the assistant something it doesn't know about ${esc(v.name)}.</div>`;
  else body += items.map(qCard).join("");
  paint("pane-inbox", JSON.stringify([vs.map((x) => [x.id, x.open]), v.id, items, S.data.email_enabled]), body);
}

function renderFacts() {
  const now = Date.now();
  let h = "";
  for (const v of S.data.vendors) {
    const fs = S.data.facts.filter((f) => f.vendor_id === v.id)
      .sort((a, b) => (a.status === "active" ? 0 : 1) - (b.status === "active" ? 0 : 1) || b.id - a.id);
    if (!fs.length) continue;
    h += `<div class="vblock"><h4>${esc(v.name)} <span>${esc(v.category)} · ${esc(v.base_name)}</span></h4>`;
    for (const f of fs) {
      const fresh = (S.freshFacts.get(f.id) || 0) > now ? " fresh" : "";
      const st = f.stale ? "stale" : f.status;
      h += `<div class="fact ${f.status}${fresh}">
        <div class="attr">${esc(f.attribute)}</div>
        <div class="scope">${esc(f.scope)}</div>
        <div class="tags"><span class="src${LEARNED.has(f.source) ? " learned" : ""}">${esc(SRC[f.source] || f.source)}</span><span class="pill s-${st}">${st}</span></div>
        <div class="when">#${f.id} · ${ago(f.at)}</div>
        <div class="note">${esc(f.note || { yes: "Yes", no: "No", conditional: "Yes, with conditions" }[f.answer] || f.answer)}</div></div>`;
    }
    h += `</div>`;
  }
  const faq = S.data.faq_learned;
  if (faq.length) {
    h += `<div class="section-title">FAQ learned from the Festimo team</div>`;
    h += faq.map((q) => `<div class="fact"><div class="attr">platform</div><div class="scope">${esc(q.q)}</div><div class="tags"><span class="src learned">ops answer</span></div><div class="when">${ago(q.created_at)}</div><div class="note">${esc(q.a)}</div></div>`).join("");
  }
  const sig = JSON.stringify([S.data.facts.map((f) => [f.id, f.status, f.stale]), faq.length, [...S.freshFacts.keys()], Math.floor(now / 30000)]);
  paint("pane-facts", sig, `<div class="section-title">Structured vendor facts (newest supersedes older)</div>` + h);
}

function renderGaps() {
  const gaps = S.data.gaps;
  const review = gaps.filter((g) => g.status === "in_review");
  const ops = gaps.filter((g) => g.answerer === "ops" && AWAITING.has(g.status));
  let h = `<div class="section-title">Review queue: replies the AI wasn't sure about</div>`;
  h += review.length ? review.map((g) => {
    const ex = g.extraction;
    const reading = ex ? `answer: ${ex.answer}\nscope: ${ex.scope?.type}${ex.scope?.counties?.length ? " " + ex.scope.counties.join(", ") : ""}${ex.scope?.center ? ` ${ex.scope.radius_miles}mi of ${ex.scope.center}` : ""}\nnote: ${ex.note}\nquote: “${ex.quote}”` : "(no AI reading)";
    return `<div class="card open" data-gap="${g.id}">
      <div class="card-head"><span class="id">Q#${g.id}</span><span class="pill s-in_review">in review</span><span>${esc(g.who)} · ${esc(g.attribute)}</span></div>
      <div class="thread"><div class="bubble out"><small>Asked</small>${esc(g.question)}</div><div class="bubble in"><small>Vendor wrote</small>${esc(g.reply)}</div></div>
      <div class="kv">${esc(reading)}</div>
      <ul class="reasons">${(g.reasons || []).map((r) => `<li>${esc(r)}</li>`).join("")}</ul>
      <div class="quick" style="margin-top:12px">
        ${ex && ex.answer !== "unclear" ? `<button class="btn primary" data-review="approve">Approve AI reading</button>` : ""}
        <button class="btn yes" data-review="yes">Mark yes</button><button class="btn no" data-review="no">Mark no</button>
        <button class="btn" data-review="reject">Reject</button></div></div>`;
  }).join("") : `<div class="empty">Nothing to review. Confident answers publish automatically.</div>`;

  h += `<div class="section-title">Questions for the Festimo team (not in FAQ)</div>`;
  h += ops.length ? ops.map((g) => `<div class="card open" data-gap="${g.id}">
      <div class="card-head"><span class="id">Q#${g.id}</span><span class="pill s-${g.status}">${STATUS[g.status]}</span><span>${g.waiting} waiting · ${ago(g.created_at)}</span></div>
      <div class="thread"><div class="bubble out"><small>Host asked</small>${esc(g.question)}</div></div>
      <div class="answer-box"><textarea class="reply" data-key="ops-${g.id}" placeholder="Answer once. It becomes an FAQ entry and every waiting host gets it."></textarea>
      <div class="row-end"><span class="hint">Phase 0 of the plan: the same loop, with Festimo staff answering</span><button class="btn primary" data-ops="${g.id}">Answer as Festimo team</button></div></div></div>`).join("")
    : `<div class="empty">No open team questions.</div>`;

  h += `<div class="section-title">All questions</div>`;
  h += gaps.length ? `<table class="gtable"><thead><tr><th>#</th><th>To</th><th>Question</th><th>Status</th><th>Hosts</th><th>Age</th></tr></thead><tbody>${gaps.map((g) => `<tr>
      <td class="mono">${g.id}</td><td>${esc(g.who)}</td><td class="q">${esc(g.question)}</td>
      <td><span class="pill s-${g.status}">${STATUS[g.status] || g.status}</span></td><td class="mono">${g.waiting}</td><td class="mono">${ago(g.created_at)}</td></tr>`).join("")}</tbody></table>`
    : `<div class="empty">No questions asked yet.</div>`;
  paint("pane-gaps", JSON.stringify([gaps.map((g) => [g.id, g.status, g.waiting]), Math.floor(Date.now() / 30000)]), h);
}

function renderActivity() {
  const ev = S.data.events;
  const h = `<div class="section-title">Live event log</div><ul class="feed">${ev.map((e) => `<li class="k-${e.kind}${e.id > S.seenEvents ? " new" : ""}">
      <span class="ic">${ICON[e.kind] || "•"}</span><span class="tx">${esc(e.text)}</span><span class="tm">${ago(e.created_at)}</span></li>`).join("")}</ul>`;
  paint("pane-activity", JSON.stringify([ev[0]?.id, Math.floor(Date.now() / 30000)]), h);
  if (S.tab === "activity" && ev[0]) S.seenEvents = ev[0].id;
}

function trackFreshFacts() {
  const ids = S.data.facts.map((f) => f.id);
  if (S.seenFacts) for (const id of ids) if (!S.seenFacts.has(id)) S.freshFacts.set(id, Date.now() + 4000);
  S.seenFacts = new Set(ids);
  for (const [id, until] of S.freshFacts) if (until < Date.now() - 1000) S.freshFacts.delete(id);
}

function renderBackstage() {
  if (!S.data) return;
  renderStats();
  ({ inbox: renderInbox, facts: renderFacts, gaps: renderGaps, activity: renderActivity })[S.tab]();
}

async function loadInbox() {
  if (!S.vendorId) return;
  const vid = S.vendorId;
  S.inbox[vid] = await api(`/api/vendors/${vid}/inbox`);
  if (S.tab === "inbox") renderInbox();
}

async function refresh() {
  if (S.polling) return;
  S.polling = true;
  try {
    const [st, msgs] = await Promise.all([
      api("/api/state"),
      S.busy ? Promise.resolve([]) : api(`/api/chats/${S.chatId}/messages?after=${S.lastId}`),
    ]);
    S.data = st;
    trackFreshFacts();
    appendMessages(msgs, true);
    if (S.tab === "inbox") {
      if (!S.vendorId) S.vendorId = (st.vendors.find((v) => v.open) || st.vendors[0]).id;
      S.inbox[S.vendorId] = await api(`/api/vendors/${S.vendorId}/inbox`);
    }
    renderBackstage();
  } catch (e) {
    if (/chat not found/.test(e.message)) await newChat();
    else console.warn(e);
  } finally {
    S.polling = false;
  }
}

// ------------------------------------------------------------------ events
function wire() {
  $("#composer").addEventListener("submit", (e) => { e.preventDefault(); send($("#input").value); });
  $("#suggest").innerHTML = SUGGESTIONS.map((s) => `<button class="chip" data-say="${esc(s)}">${esc(s)}</button>`).join("");
  document.addEventListener("click", (e) => {
    const say = e.target.closest("[data-say]");
    if (say) send(say.dataset.say);
  });
  $("#tabs").addEventListener("click", (e) => {
    const b = e.target.closest("button[data-tab]");
    if (b) switchTab(b.dataset.tab);
  });
  document.querySelector(".panes").addEventListener("input", (e) => {
    if (e.target.dataset.key) S.drafts[e.target.dataset.key] = e.target.value;
  });

  $("#pane-inbox").addEventListener("click", async (e) => {
    const vp = e.target.closest("[data-vendor]");
    if (vp) { S.vendorId = +vp.dataset.vendor; renderInbox(); return loadInbox(); }
    const b = e.target.closest("[data-choice]");
    if (!b) return;
    const card = b.closest("[data-gap]");
    const gid = +card.dataset.gap;
    const g = (S.inbox[S.vendorId] || []).find((x) => x.id === gid);
    const body = { token: g.token };
    if (b.dataset.choice === "text") {
      body.text = card.querySelector("textarea").value.trim();
      if (!body.text) return toast("Write a reply first");
    } else {
      body.choice = b.dataset.choice;
      if (body.choice === "yes_extra") {
        body.amount = parseFloat(card.querySelector("input[type=number]").value);
        if (!(body.amount > 0)) return toast("Enter the extra charge in $");
      }
    }
    card.querySelectorAll("button, textarea, input").forEach((x) => (x.disabled = true));
    if (body.text) b.textContent = "AI is reading…";
    try {
      const r = await api(`/api/gaps/${gid}/answer`, body);
      delete S.drafts[`txt-${gid}`];
      delete S.drafts[`amt-${gid}`];
      toast({ published: `🧠 Learned fact #${r.fact_id}. Waiting hosts notified`, in_review: "⚑ AI wasn't sure, so it went to human review", clarifying: "↩ Unclear reply, so the AI asked one follow-up" }[r.status] || r.status);
    } catch (err) {
      toast(err.message);
    }
    S.sigs["pane-inbox"] = null;
    await refresh();
  });

  $("#pane-gaps").addEventListener("click", async (e) => {
    const rv = e.target.closest("[data-review]");
    const op = e.target.closest("[data-ops]");
    if (!rv && !op) return;
    const gid = +e.target.closest("[data-gap]").dataset.gap;
    try {
      if (rv) {
        const r = await api(`/api/gaps/${gid}/review`, { action: rv.dataset.review });
        toast(r.status === "published" ? `🧠 Published fact #${r.fact_id}` : "Discarded");
      } else {
        const text = (S.drafts[`ops-${gid}`] || "").trim();
        if (!text) return toast("Write an answer first");
        await api(`/api/gaps/${gid}/ops-answer`, { text });
        delete S.drafts[`ops-${gid}`];
        toast("🧠 Learned a new FAQ answer. Waiting hosts notified");
      }
    } catch (err) {
      toast(err.message);
    }
    S.sigs["pane-gaps"] = null;
    document.activeElement?.blur();
    await refresh();
  });

  $("#newHost").addEventListener("click", async () => {
    await newChat();
    toast(`Now chatting as ${S.hostName}. Ask something another customer already asked`);
    $("#input").focus();
  });

  $("#advance").addEventListener("click", async () => {
    await api("/api/demo/advance", { hours: 24 });
    toast("⏩ 24 hours later: reminders sent, unanswered questions expire after 72h");
    await refresh();
  });

  let armed = false;
  $("#reset").addEventListener("click", async (e) => {
    if (!armed) {
      armed = true;
      e.target.textContent = "Sure? click again";
      setTimeout(() => { armed = false; e.target.textContent = "Reset"; }, 3000);
      return;
    }
    armed = false;
    e.target.textContent = "Reset";
    await api("/api/demo/reset", {});
    S.inbox = {}; S.sigs = {}; S.drafts = {}; S.seenFacts = null; S.vendorId = null;
    await newChat();
    await refresh();
    toast("Demo data reset");
  });
}

async function init() {
  wire();
  const params = new URLSearchParams(location.search);
  if (params.get("vendor")) S.vendorId = +params.get("vendor");
  const saved = store.get("festimo.chat");
  if (saved) {
    try {
      const c = await api(`/api/chats/${saved}`);
      S.chatId = c.id;
      S.hostName = c.host_name;
      $("#hostName").textContent = c.host_name;
    } catch { /* stale id after reset */ }
  }
  if (!S.chatId) await newChat();
  await refresh();
  setInterval(refresh, 1500);
}

init();
