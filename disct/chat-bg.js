// "Chat with Claude" on any website. Uses claude.ai's private web API (unversioned, can change)
// with the signed-in account's cookies. All claude.ai assumptions live in this file.
const ORIGIN = "https://claude.ai";
const TABS = "https://claude.ai/*";
const ROOT = "00000000-0000-4000-8000-000000000000";
const tokens = new Set();
export const panelTabs = new Set(); // suppresses the "Claude has finished" alert for panel messages

const claudeTabs = async (inc = false) => (await chrome.tabs.query({ url: TABS }))
  .filter((t) => t.incognito === inc && !t.discarded)
  .sort((a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0));

// Run the fetch inside an already-open claude.ai tab. Resolves null only if nothing received it,
// so falling back can never send a message twice.
function viaTab(tabId, path, init) {
  return new Promise((resolve, reject) => {
    const port = chrome.tabs.connect(tabId, { name: "cas-relay" });
    const enc = new TextEncoder();
    let ctrl, started = false;
    const body = new ReadableStream({ start: (c) => { ctrl = c; } });
    const fail = (e) => { if (!started) reject(e); else try { ctrl.error(e); } catch {} };
    port.onMessage.addListener((m) => {
      if (m.status) { started = true; resolve(new Response([204, 205, 304].includes(m.status) ? null : body, { status: m.status })); }
      else if (m.chunk !== undefined) ctrl.enqueue(enc.encode(m.chunk));
      else if (m.done) { ctrl.close(); port.disconnect(); }
      else { fail(new Error(m.error)); port.disconnect(); }
    });
    port.onDisconnect.addListener(() => {
      const why = chrome.runtime.lastError?.message || "";
      if (!started && why.includes("Receiving end does not exist")) resolve(null);
      else fail(new Error("The claude.ai tab closed or reloaded mid-request."));
    });
    port.postMessage({ path, init });
  });
}

async function incognitoHelp(tab) {
  if (!await chrome.extension.isAllowedIncognitoAccess()) return "Turn on “Allow in Incognito” on this extension's Details page, then reload the incognito tab.";
  return tab ? "Reload the claude.ai tab in your incognito window, then press ↻." : "Open claude.ai in an incognito window, then press ↻.";
}

async function api(path, body, inc = false) {
  const init = body
    ? { method: "POST", headers: { "content-type": "application/json", accept: "text/event-stream, application/json" }, body: JSON.stringify(body) }
    : { headers: { accept: "application/json" } };
  const [tab] = await claudeTabs(inc);
  if (tab && path.endsWith("/completion")) panelTabs.add(tab.id);
  let res = tab && await viaTab(tab.id, path, init);
  // Incognito never falls back: a direct fetch would use the normal window's account.
  if (!res && inc) throw new Error(await incognitoHelp(tab));
  res ||= await fetch(ORIGIN + path, { ...init, credentials: "include", cache: "no-store" });
  if (res.ok) return res;
  if (res.status === 401) throw new Error("Not signed in to claude.ai.");
  if (res.status === 403) throw new Error("claude.ai refused the request (403). Keep one claude.ai tab open (pinned is fine), reload it, then retry.");
  if (res.status === 429) throw new Error("Usage limit reached on this account.");
  throw new Error(`claude.ai answered ${res.status}: ${(await res.text()).slice(0, 200)}`);
}

async function account(inc) {
  const { account: acc } = await (await api("/api/bootstrap", null, inc)).json();
  if (!acc) throw new Error("Not signed in to claude.ai.");
  const orgs = (acc.memberships || []).map((m) => m.organization).filter(Boolean);
  const chat = orgs.filter((o) => o.capabilities?.includes("chat"));
  const pool = chat.length ? chat : orgs;
  let storeId; // incognito keeps its own cookie store
  if (inc) {
    const [tab] = await claudeTabs(true);
    storeId = (await chrome.cookies.getAllCookieStores()).find((s) => s.tabIds.includes(tab?.id))?.id;
  }
  const cookie = await chrome.cookies.get({ url: ORIGIN, name: "lastActiveOrg", ...(storeId && { storeId }) });
  const org = pool.find((o) => o.uuid === cookie?.value) || pool[0];
  if (!org) throw new Error("No organization found for this account.");
  return { org: org.uuid, email: acc.email_address };
}

const base = (org) => `/api/organizations/${org}/chat_conversations`;
const conversation = async (org, id, inc) =>
  (await api(`${base(org)}/${id}?tree=True&rendering_mode=messages&render_all_tools=true&consistency=strong`, null, inc)).json();

function filesOf(m) {
  const names = [...(m.files_v2?.length ? m.files_v2 : m.files || []), ...(m.attachments || [])]
    .map((f) => f.file_name || (f.file_kind === "image" ? "image" : f.file_type ? `pasted.${f.file_type.split("/").pop()}` : "file"));
  for (const c of m.content || []) {
    if (c.type !== "tool_use") continue;
    const paths = c.name === "present_files" ? c.input?.filepaths || [] : c.name === "create_file" && c.input?.path?.includes("/outputs/") ? [c.input.path] : [];
    names.push(...paths.map((p) => p.split("/").pop()));
    if (c.name === "artifacts" && c.input?.title) names.push(c.input.title);
  }
  return [...new Set(names)];
}

// Messages form a tree (edits and retries branch), so walk up from the current leaf.
function thread(conv) {
  const all = conv.chat_messages || [];
  const byId = new Map(all.map((m) => [m.uuid, m]));
  const path = [];
  for (let m = byId.get(conv.current_leaf_message_uuid); m && path.length < 20; m = byId.get(m.parent_message_uuid)) path.unshift(m);
  return (path.length ? path : all.slice(-20)).map((m) => {
    const files = filesOf(m);
    const text = ((m.content || []).filter((c) => c.type === "text").map((c) => c.text).join("\n\n") || m.text || "")
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, (_, alt) => `[image: ${alt || "untitled"}]`);
    return { who: m.sender === "human" ? "you" : "claude", text: text || (files.length ? "" : "(non-text content)"), files };
  });
}

async function load(pick, inc) {
  const { org, email } = await account(inc);
  const list = (await (await api(`${base(org)}?limit=30`, null, inc)).json())
    .sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)))
    .map((c) => ({ id: c.uuid, name: c.name || "Untitled" }));
  if (pick === "new") return { org, email, list, id: null, messages: [] };
  // "Current chat" = the one open in your most recent claude.ai tab, else the last updated one.
  const open = (await claudeTabs(inc)).map((t) => /\/chat\/([0-9a-f-]{36})/.exec(t.url)?.[1]).find(Boolean);
  let id = pick || open || list[0]?.id || null, conv = null;
  if (id) {
    try { conv = await conversation(org, id, inc); }
    catch (e) { if (pick || id !== open || !list[0]) throw e; id = list[0].id; conv = await conversation(org, id, inc); }
  }
  return { org, email, list, id, name: conv?.name, messages: conv ? thread(conv) : [] };
}

async function send({ org, id, text, inc }, emit) {
  if ((await account(inc)).org !== org) throw new Error("The active account changed. Press ↻ and send again.");
  let parent = ROOT, model;
  if (id) {
    const conv = await conversation(org, id, inc);
    parent = conv.current_leaf_message_uuid || ROOT;
    model = conv.model;
  } else {
    id = crypto.randomUUID();
    await api(base(org), { uuid: id, name: text.slice(0, 60) }, inc);
  }
  const res = await api(`${base(org)}/${id}/completion`, {
    prompt: text, parent_message_uuid: parent, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    attachments: [], files: [], sync_sources: [], rendering_mode: "messages", ...(model && { model }),
  }, inc);
  emit({ type: "sending", id });
  const reader = res.body.getReader(), dec = new TextDecoder();
  let buf = "";
  for (;;) {
    const { done, value } = await reader.read();
    buf += done ? "\n" : dec.decode(value, { stream: true });
    const lines = buf.split("\n");
    buf = lines.pop();
    for (const line of lines) {
      if (!line.startsWith("data:")) continue;
      let d;
      try { d = JSON.parse(line.slice(5)); } catch { continue; }
      if (d.type === "error") throw new Error(d.error?.message || "Claude returned an error.");
      const piece = d.delta?.type === "text_delta" ? d.delta.text : d.type === "completion" ? d.completion : "";
      if (piece) emit({ type: "text", text: piece });
    }
    if (done) break;
  }
  // Files made during the reply only show up in the saved conversation.
  try {
    const last = thread(await conversation(org, id, inc)).at(-1);
    if (last?.who === "claude" && last.files.length) emit({ type: "files", files: last.files });
  } catch {} // the reply itself already arrived
  // The open page doesn't notice messages sent from here, so tell tabs showing this chat.
  for (const t of await claudeTabs(inc)) if (t.url?.includes(`/chat/${id}`)) chrome.tabs.sendMessage(t.id, { cas: "chat:stale", id }).catch(() => {});
  emit({ type: "done" });
}

chrome.runtime.onConnect.addListener((port) => {
  if (port.name === "cas-token") {
    const token = crypto.randomUUID();
    tokens.add(token);
    port.postMessage({ token });
    return;
  }
  // Only our own chat page may read or send; content scripts and web pages may not.
  if (port.name !== "cas-chat" || !port.sender?.url?.startsWith(chrome.runtime.getURL("chat.html"))) return;
  const emit = (m) => { try { port.postMessage(m); } catch {} }; // panel gone: keep reading so the reply still saves
  port.onMessage.addListener(async (m) => {
    const alive = setInterval(() => chrome.runtime.getPlatformInfo(), 20000);
    try {
      if (m.type === "redeem") emit({ type: "redeemed", ok: tokens.delete(m.token) });
      else if (m.type === "load") emit({ type: "loaded", ...(await load(m.pick, !!m.inc)) });
      else if (m.type === "send") await send(m, emit);
    } catch (e) {
      emit({ type: "error", message: e.message });
    } finally {
      clearInterval(alive);
    }
  });
});
