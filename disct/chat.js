const $ = (id) => document.getElementById(id);
const [token, first, incFlag] = location.hash.slice(1).split(":");
let inc = false, pick = first || "", org = null, chatId = null, busy = true, ready = false;

function call(message, on) {
  const port = chrome.runtime.connect({ name: "cas-chat" });
  port.onMessage.addListener((m) => { on(m); if (["loaded", "done", "error", "redeemed"].includes(m.type)) port.disconnect(); });
  port.onDisconnect.addListener(() => on({ type: "error", message: "The extension restarted. Press ↻." }));
  port.postMessage(message);
}
const make = (tag, props, ...kids) => { const n = Object.assign(document.createElement(tag), props); n.append(...kids); return n; };
// Draws one message: formatted text, then a card per file.
function paintMsg(el, who, text, files = []) {
  const bubble = make("div", { className: "bubble" });
  if (who === "you") { if (text) bubble.append(make("p", { textContent: text })); }
  else if (text) bubble.append(md(text));
  for (const name of files) {
    const ext = (/\.([a-z0-9]{1,8})$/i.exec(name)?.[1] || "file").toUpperCase();
    bubble.append(make("div", { className: "file" }, make("span", { className: "badge" }, make("b", { textContent: ext.slice(0, 4) })), make("span", { className: "name", textContent: name, title: name })));
  }
  el.replaceChildren(bubble);
  if (who === "claude" && text) {
    const copy = make("button", { type: "button", className: "copy", textContent: "Copy" });
    copy.addEventListener("click", () => navigator.clipboard.writeText(text).then(() => copy.textContent = "Copied", () => copy.textContent = "Couldn't copy"));
    el.append(copy);
  }
}
const add = (who, text, files) => {
  const el = make("div", { className: `msg ${who}` });
  paintMsg(el, who, text, files);
  $("log").append(el);
  $("log").scrollTop = $("log").scrollHeight;
  return el;
};

// Draft and chosen chat live in session storage, so the panel in every tab shows the same ones.
const key = (name) => `cas:chat:${name}:${inc ? "inc" : "main"}`;
const save = (name, value) => chrome.storage.session.set({ [key(name)]: value });
const grow = () => { const t = $("input"); t.style.height = "auto"; t.style.height = `${t.scrollHeight}px`; };
async function restore() {
  const got = await chrome.storage.session.get([key("draft"), key("pick")]);
  $("input").value = got[key("draft")] || "";
  pick ||= got[key("pick")] || "";
  grow();
}
chrome.storage.onChanged.addListener((changes, area) => {
  const c = area === "session" && changes[key("draft")];
  if (c && !document.hasFocus()) { $("input").value = c.newValue || ""; grow(); }
});
const setBusy = (v) => { busy = v; $("send").disabled = $("pick").disabled = $("reload").disabled = $("main").disabled = $("inc").disabled = v; };

function load() {
  if (!ready) return;
  setBusy(true);
  org = null;
  $("who").textContent = "Loading…";
  call({ type: "load", pick, inc }, (m) => {
    setBusy(false);
    $("log").textContent = "";
    if (m.type === "error") {
      $("who").textContent = "";
      if (pick && pick !== "new") { pick = ""; save("pick", ""); load(); return; } // saved chat is gone or belongs to another account
      add("err", m.message);
      return;
    }
    ({ org, id: chatId } = m);
    const auto = !pick && m.id ? `Current: ${m.name || "Untitled"}` : "Current chat (auto)";
    const options = [new Option(auto, ""), new Option("+ New chat", "new"), ...m.list.map((c) => new Option(c.name, c.id))];
    $("pick").replaceChildren(...options);
    $("pick").value = pick;
    $("who").textContent = m.email;
    for (const x of m.messages) add(x.who, x.text, x.files);
    $("log").scrollTop = $("log").scrollHeight;
  });
}

$("pick").addEventListener("change", () => { pick = $("pick").value; save("pick", pick); load(); });
$("input").addEventListener("input", () => { save("draft", $("input").value); grow(); });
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
  restore().then(load);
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
  save("draft", "");
  grow();
  add("you", text);
  const reply = add("claude", "");
  reply.firstChild.append(make("span", { className: "dots" }, make("i"), make("i"), make("i")));
  let got = "", files = [], sent = false;
  call({ type: "send", org, id: chatId, text, inc }, (m) => {
    const log = $("log"), atEnd = log.scrollHeight - log.scrollTop - log.clientHeight < 40;
    if (m.type === "sending") { sent = true; chatId = m.id; if (pick === "new") pick = m.id; save("pick", m.id); }
    else if (m.type === "text") { got += m.text; paintMsg(reply, "claude", got, files); }
    else if (m.type === "files") { files = m.files; paintMsg(reply, "claude", got, files); }
    else if (m.type === "done") { if (!got && !files.length) paintMsg(reply, "claude", "(no text reply, check the chat on claude.ai)"); setBusy(false); }
    else if (m.type === "error") {
      if (got) add("err", m.message); else { paintMsg(reply, "err", m.message); reply.classList.add("err"); }
      if (!sent) { $("input").value = text; save("draft", text); grow(); }
      setBusy(false);
    }
    if (atEnd) log.scrollTop = log.scrollHeight;
  });
});
// isComposing: don't send while an IME (Vietnamese Telex, Japanese...) is still composing.
$("input").addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); $("form").requestSubmit(); }
});
addEventListener("message", (e) => { if (e.data === "cas-open" && !busy) restore().then(load); });

paint(!!incFlag);
call({ type: "redeem", token }, (m) => {
  if (m.ok) { ready = true; restore().then(load); }
  else document.body.textContent = "Open this chat from the account bubble.";
});
