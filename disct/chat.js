const $ = (id) => document.getElementById(id);
const [token, first, incFlag] = location.hash.slice(1).split(":");
let inc = false, pick = first || "", org = null, chatId = null, busy = true, ready = false;

function call(message, on) {
  const port = chrome.runtime.connect({ name: "cas-chat" });
  port.onMessage.addListener((m) => { on(m); if (["loaded", "done", "error", "redeemed"].includes(m.type)) port.disconnect(); });
  port.onDisconnect.addListener(() => on({ type: "error", message: "The extension restarted. Press ↻." }));
  port.postMessage(message);
}
const add = (cls, text) => {
  const el = Object.assign(document.createElement("div"), { className: `msg ${cls}`, textContent: text });
  $("log").appendChild(el);
  $("log").scrollTop = $("log").scrollHeight;
  return el;
};
const setBusy = (v) => { busy = v; $("send").disabled = $("pick").disabled = $("reload").disabled = $("main").disabled = $("inc").disabled = v; };

function load() {
  if (!ready) return;
  setBusy(true);
  org = null;
  $("who").textContent = "Loading…";
  call({ type: "load", pick, inc }, (m) => {
    setBusy(false);
    $("log").textContent = "";
    if (m.type === "error") { $("who").textContent = ""; add("err", m.message); return; }
    ({ org, id: chatId } = m);
    const auto = !pick && m.id ? `Current: ${m.name || "Untitled"}` : "Current chat (auto)";
    const options = [new Option(auto, ""), new Option("+ New chat", "new"), ...m.list.map((c) => new Option(c.name, c.id))];
    $("pick").replaceChildren(...options);
    $("pick").value = pick;
    $("who").textContent = m.email;
    for (const x of m.messages) add(x.who, x.text);
  });
}

$("pick").addEventListener("change", () => { pick = $("pick").value; load(); });
$("reload").addEventListener("click", load);
function paint(v) {
  inc = v;
  document.body.classList.toggle("inc", v);
  $("main").setAttribute("aria-pressed", String(!v));
  $("inc").setAttribute("aria-pressed", String(v));
  $("input").placeholder = v ? "Message Claude (incognito account)" : "Message Claude";
}
function source(v) {
  if (v === inc) return;
  paint(v);
  pick = "";
  $("pick").replaceChildren();
  $("log").textContent = "";
  load();
}
const close = () => parent.postMessage("cas-close", "*");
$("close").addEventListener("click", close);
addEventListener("keydown", (e) => { if (e.key === "Escape" && !e.isComposing) close(); });
$("main").addEventListener("click", () => source(false));
$("inc").addEventListener("click", () => source(true));
$("form").addEventListener("submit", (e) => {
  e.preventDefault();
  const text = $("input").value.trim();
  if (!text || busy || !org) return;
  setBusy(true);
  $("input").value = "";
  add("you", text);
  const reply = add("claude", "…");
  let got = false, sent = false;
  call({ type: "send", org, id: chatId, text, inc }, (m) => {
    const log = $("log"), atEnd = log.scrollHeight - log.scrollTop - log.clientHeight < 40;
    if (m.type === "sending") { sent = true; chatId = m.id; if (pick === "new") pick = m.id; }
    else if (m.type === "text") { reply.textContent = (got ? reply.textContent : "") + m.text; got = true; }
    else if (m.type === "done") { if (!got) reply.textContent = "(no text reply, check the chat on claude.ai)"; setBusy(false); }
    else if (m.type === "error") {
      if (got) add("err", m.message); else { reply.textContent = m.message; reply.classList.add("err"); }
      if (!sent) $("input").value = text;
      setBusy(false);
    }
    if (atEnd) log.scrollTop = log.scrollHeight;
  });
});
// isComposing: don't send while an IME (Vietnamese Telex, Japanese...) is still composing.
$("input").addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); $("form").requestSubmit(); }
});
addEventListener("message", (e) => { if (e.data === "cas-open" && !busy) load(); });

paint(!!incFlag);
call({ type: "redeem", token }, (m) => {
  if (m.ok) { ready = true; load(); }
  else document.body.textContent = "Open this chat from the account bubble.";
});
