import { panelTabs } from "./chat-bg.js";
var __defProp = Object.defineProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};

// src/shared/env.ts
var CLAUDE_ORIGIN = true ? "https://claude.ai" : "https://claude.ai";
var parsed = new URL(CLAUDE_ORIGIN);
var CLAUDE_HOST = parsed.hostname;
var CLAUDE_TAB_PATTERN = `${parsed.protocol}//${parsed.hostname}/*`;
var CLAUDE_API_PATTERN = `${parsed.protocol}//${parsed.hostname}/api/*`;

// src/background/claudeApi.ts
var SESSION_COOKIE = "sessionKey";
var ORG_COOKIE = "lastActiveOrg";
var IDENTITY_PATH = "/api/bootstrap";
var LOGIN_PATH = "/login";
var PRESERVED_COOKIES = /* @__PURE__ */ new Set(["__cf_bm", "cf_clearance", "_cfuvid"]);
var defaultFetch = (input, init) => fetch(input, init);
var AuthError = class extends Error {
  constructor(status) {
    super(`claude.ai answered ${status}`);
    this.status = status;
    this.name = "AuthError";
  }
  status;
};
var NetworkError = class extends Error {
  constructor(message2) {
    super(message2);
    this.name = "NetworkError";
  }
};
var str = (v) => typeof v === "string" && v.length > 0 ? v : void 0;
var strs = (v) => Array.isArray(v) ? v.filter((x) => typeof x === "string") : [];
function planLabel(org) {
  const tier = org.rateLimitTier ?? "";
  const caps = org.capabilities ?? [];
  if (tier.includes("max_20x")) return "Max 20x";
  if (tier.includes("max_5x")) return "Max 5x";
  if (caps.includes("claude_max")) return "Max";
  if (caps.includes("raven")) return "Team";
  if (caps.includes("enterprise")) return "Enterprise";
  if (caps.includes("claude_pro")) return "Pro";
  return "Free";
}
function parseIdentity(json, preferredOrgUuid) {
  const account = json?.account;
  const uuid = str(account?.uuid);
  const email = str(account?.email_address);
  if (!uuid || !email) throw new Error("Unexpected identity response: missing account uuid or email");
  const memberships = Array.isArray(account?.memberships) ? account.memberships : [];
  const orgs = memberships.map((m) => m.organization).filter((o) => !!o && typeof o.uuid === "string");
  const chatOrgs = orgs.filter((o) => strs(o.capabilities).includes("chat"));
  const pool = chatOrgs.length > 0 ? chatOrgs : orgs;
  const org = pool.find((o) => o.uuid === preferredOrgUuid) ?? pool[0];
  return {
    accountUuid: uuid,
    email,
    name: str(account?.full_name) ?? str(account?.display_name) ?? email,
    orgUuid: str(org?.uuid) ?? "",
    orgName: str(org?.name) ?? "",
    plan: planLabel({ capabilities: strs(org?.capabilities), rateLimitTier: str(org?.rate_limit_tier) ?? null })
  };
}
async function getJson(fetchImpl, path) {
  let res;
  try {
    res = await fetchImpl(`${CLAUDE_ORIGIN}${path}`, {
      credentials: "include",
      cache: "no-store",
      headers: { accept: "application/json" }
    });
  } catch (e) {
    throw new NetworkError(e instanceof Error ? e.message : String(e));
  }
  if (res.status === 401 || res.status === 403) throw new AuthError(res.status);
  if (!res.ok) throw new NetworkError(`claude.ai answered ${res.status}`);
  try {
    return await res.json();
  } catch {
    throw new NetworkError("claude.ai answered with a non-JSON body");
  }
}
async function whoAmI(opts = {}) {
  const json = await getJson(opts.fetchImpl ?? defaultFetch, IDENTITY_PATH);
  if (json?.account === null) throw new AuthError(401);
  return parseIdentity(json, opts.preferredOrgUuid);
}
var usagePath = (orgUuid) => `/api/organizations/${encodeURIComponent(orgUuid)}/usage`;
async function fetchUsageJson(orgUuid, fetchImpl = defaultFetch) {
  return getJson(fetchImpl, usagePath(orgUuid));
}
function isResourceMiss(apiUrl, statusCode, resourceId) {
  if (statusCode !== 403 && statusCode !== 404) return false;
  let u;
  try {
    u = new URL(apiUrl);
  } catch {
    return false;
  }
  return u.origin === CLAUDE_ORIGIN && u.pathname.startsWith("/api/") && u.pathname.toLowerCase().includes(resourceId.toLowerCase());
}
var loginUrl = () => `${CLAUDE_ORIGIN}${LOGIN_PATH}`;
function hostMatchesClaude(cookieDomain) {
  const d = cookieDomain.replace(/^\./, "");
  return d === CLAUDE_HOST || CLAUDE_HOST.endsWith(`.${d}`);
}

// src/background/serial.ts
function createSerialQueue() {
  let chain = Promise.resolve();
  return (fn) => {
    const run = chain.then(fn);
    chain = run.catch(() => void 0);
    return run;
  };
}

// src/background/bubble.ts
var KEY = "cas:bubble";
var COMPLETION = /\/chat_conversations\/[^/?]+\/(retry_)?completion(\?|$)/;
var DOCK_KEY = /^cas:(prompt:(last|snippets)|note:(universal|account:[\w-]+))$/;
var serial = createSerialQueue();
var load = async () => ({ pos: null, hidden: false, done: null, ...(await chrome.storage.local.get(KEY))[KEY] });
var view = (s) => ({ pos: s.pos, hidden: s.hidden, done: s.done && { at: s.done.at, private: s.done.private } });
async function push(msg) {
  const tabs = await chrome.tabs.query({});
  await Promise.allSettled(tabs.map((t) => t.id === void 0 ? Promise.resolve() : chrome.tabs.sendMessage(t.id, msg)));
}
var change = (fn) => serial(async () => {
  const next = fn(await load());
  if (!next) return;
  await chrome.storage.local.set({ [KEY]: next });
  await push({ cas: "bubble:view", view: view(next) });
});
var seen = (tabId) => change((s) => s.done && (tabId === void 0 || s.done.tabId === tabId) ? { ...s, done: null } : null);
var refreshBubbles = () => push({ cas: "bubble:refresh" });
async function openChat(finished) {
  const done = finished ? (await load()).done : null;
  const tab = done ? await chrome.tabs.get(done.tabId).catch(() => void 0) : void 0;
  await seen();
  return { pick: /\/chat\/([0-9a-f-]{36})/.exec(tab?.url ?? "")?.[1] ?? "", incognito: tab?.incognito };
}
async function handle(msg, sender) {
  const fromClaude = (sender.url ?? "").startsWith(CLAUDE_TAB_PATTERN.replace(/\*$/, ""));
  switch (msg.cas) {
    case "bubble:get":
      return view(await load());
    case "bubble:move": {
      const clamp = (n) => Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 1;
      await change((s) => ({ ...s, pos: { x: clamp(msg.pos.x), y: clamp(msg.pos.y) } }));
      return null;
    }
    case "bubble:seen":
      await seen();
      return null;
    case "bubble:chat":
      return openChat(msg.finished);
    case "dock:get":
      return fromClaude ? chrome.storage.local.get(msg.keys.filter((k) => DOCK_KEY.test(k))) : {};
    case "dock:set":
      if (fromClaude) await chrome.storage.local.set(Object.fromEntries(Object.entries(msg.items).filter(([k]) => DOCK_KEY.test(k))));
      return null;
  }
}
function installBubble() {
  void chrome.storage.local.setAccessLevel?.({ accessLevel: "TRUSTED_CONTEXTS" })?.catch(() => console.warn("Could not lock extension storage"));
  chrome.runtime.onMessage.addListener((msg, sender, respond) => {
    if (typeof msg?.cas !== "string" || !sender.tab) return false;
    void handle(msg, sender).then(respond, () => respond(null));
    return true;
  });
  chrome.webRequest.onCompleted.addListener(
    (d) => {
      if (d.method === "POST" && COMPLETION.test(d.url) && panelTabs.delete(d.tabId)) return;
      if (d.method !== "POST" || d.statusCode !== 200 || d.tabId < 0 || !COMPLETION.test(d.url)) return;
      void (async () => {
        const tab = await chrome.tabs.get(d.tabId);
        const win = await chrome.windows.get(tab.windowId);
        if (tab.active && win.focused) return;
        await chrome.notifications.create(`cas-done:${tab.id}`, { type: "basic", iconUrl: "icons/icon-128.png", title: "Claude has finished", message: tab.incognito ? "Reply ready in Incognito" : "Click to open the chat" });
        await change((s) => ({ ...s, done: { at: Date.now(), tabId: d.tabId, private: tab.incognito } }));
      })().catch(() => console.warn("Could not announce a finished reply"));
    },
    { urls: [CLAUDE_API_PATTERN], types: ["xmlhttprequest"] }
  );
  chrome.notifications.onClicked.addListener((id) => {
    if (!id.startsWith("cas-done:")) return;
    void chrome.notifications.clear(id);
    void chrome.tabs.update(Number(id.slice(9)), { active: true }).then((t) => chrome.windows.update(t.windowId, { focused: true })).catch(() => void 0);
  });
  chrome.tabs.onActivated.addListener((info) => void seen(info.tabId));
  chrome.tabs.onRemoved.addListener((tabId) => void seen(tabId));
  chrome.commands?.onCommand.addListener((command) => {
    if (command === "toggle-bubble") void change((s) => ({ ...s, hidden: !s.hidden }));
    if (command === "open-chat") void chrome.tabs.query({ active: true, lastFocusedWindow: true }).then(([t]) => t && chrome.tabs.sendMessage(t.id, { cas: "panel:toggle" })).catch(() => void 0);
  });
}

// src/shared/types.ts
var ACCOUNT_COLORS = ["#c96442", "#7d8b4e", "#5b7aa6", "#8e5a8a", "#b0893e", "#4f8f87"];

// src/background/accounts.ts
var STORE_KEY = "cas:state";
var RESOURCE_MAP_LIMIT = 500;
var DEFAULT_PREFS = { theme: "system", style: "app", inPageSwitcher: true, badge: true };
var PUBLIC_MAIL = /* @__PURE__ */ new Set([
  "gmail.com",
  "googlemail.com",
  "outlook.com",
  "hotmail.com",
  "live.com",
  "icloud.com",
  "me.com",
  "yahoo.com",
  "proton.me",
  "protonmail.com"
]);
var isImage = (v, max) => typeof v === "string" && v.length <= max && /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/]+=*$/.test(v);
var UnsupportedStoreVersion = class extends Error {
};
function emptyState() {
  return { version: 1, accounts: {}, order: [], activeId: null, resourceMap: {}, prefs: { ...DEFAULT_PREFS } };
}
function migrate(raw) {
  if (raw === void 0 || raw === null) return emptyState();
  const r = raw;
  if (r.version !== 1) throw new UnsupportedStoreVersion(`Unsupported store version ${String(r.version)}`);
  return { ...emptyState(), ...r, prefs: sanitizePrefs({ ...DEFAULT_PREFS, ...r.prefs ?? {} }) };
}
var capitalize = (s) => s.charAt(0).toUpperCase() + s.slice(1);
function defaultLabel(identity) {
  const [local = "", domain = ""] = identity.email.toLowerCase().split("@");
  const base = !domain || PUBLIC_MAIL.has(domain) ? local : domain.split(".")[0] ?? local;
  return capitalize(base);
}
function pickLabel(identity, taken) {
  const first = defaultLabel(identity);
  if (!taken.has(first)) return first;
  const second = capitalize((identity.email.split("@")[0] ?? "").toLowerCase());
  if (second && !taken.has(second)) return second;
  let n = 2;
  while (taken.has(`${first} ${n}`)) n++;
  return `${first} ${n}`;
}
function orderedAccounts(state) {
  return state.order.map((id) => state.accounts[id]).filter((a) => a !== void 0);
}
function toPublic(a) {
  const { cookies: _cookies, ...rest } = a;
  const e = _cookies.find((c) => c.name === "sessionKey")?.expirationDate;
  return e ? { ...rest, expiresAt: e * 1e3 } : rest;
}
function sanitizePrefs(p) {
  return {
    theme: p.theme === "dark" || p.theme === "light" ? p.theme : "system",
    style: p.style === "cli" ? "cli" : "app",
    inPageSwitcher: Boolean(p.inPageSwitcher),
    badge: Boolean(p.badge),
    ...p.compact ? { compact: true } : {},
    ...p.recent ? { recent: true } : {},
    ...p.privacyMode ? { privacyMode: true } : {},
    ...Number(p.blur) > 0 ? { blur: Math.min(20, Number(p.blur)) } : {},
    ...Number(p.dim) > 0 ? { dim: Math.min(80, Number(p.dim)) } : {},
    ...[0, 70, 80, 90].includes(p.nudgeAt ?? -1) ? { nudgeAt: p.nudgeAt } : {},
    ...["sunset", "ocean", "forest"].includes(p.scene ?? "") ? { scene: p.scene } : {},
    ...isImage(p.background, 1e6) ? { background: p.background } : {},
    ...typeof p.lastBackupAt === "number" && Number.isFinite(p.lastBackupAt) && p.lastBackupAt > 0 ? { lastBackupAt: p.lastBackupAt } : {}
  };
}
function firstFreeColor(used) {
  for (let i = 0; i < ACCOUNT_COLORS.length; i++) if (!used.has(i)) return i;
  return used.size % ACCOUNT_COLORS.length;
}
var AccountStore = class {
  constructor(area = chrome.storage.local) {
    this.area = area;
  }
  area;
  serial = createSerialQueue();
  async load() {
    const got = await this.area.get(STORE_KEY);
    return migrate(got[STORE_KEY]);
  }
  /** Read-modify-write, serialized so concurrent callers never lose each other's writes. */
  update(fn) {
    return this.serial(async () => {
      const s = await this.load();
      fn(s);
      await this.area.set({ [STORE_KEY]: s });
      return s;
    });
  }
  async list() {
    return orderedAccounts(await this.load());
  }
  async get(id) {
    return (await this.load()).accounts[id];
  }
  async upsert(identity, cookies, now2) {
    let out;
    await this.update((s) => {
      const prev = s.accounts[identity.accountUuid];
      const others = Object.values(s.accounts).filter((a) => a.id !== identity.accountUuid);
      const account = {
        id: identity.accountUuid,
        email: identity.email,
        name: identity.name,
        label: prev?.label ?? pickLabel(identity, new Set(others.map((a) => a.label))),
        color: prev?.color ?? firstFreeColor(new Set(others.map((a) => a.color))),
        ...prev?.lastUsedAt ? { lastUsedAt: prev.lastUsedAt } : {},
        ...prev?.note ? { note: prev.note } : {},
        ...prev?.avatar ? { avatar: prev.avatar } : {},
        // every switch re-saves the account: keep the picture
        plan: identity.plan,
        orgUuid: identity.orgUuid,
        cookies,
        savedAt: now2,
        status: "ok"
      };
      s.accounts[account.id] = account;
      if (!s.order.includes(account.id)) s.order.push(account.id);
      out = { account, isNew: !prev };
    });
    return out;
  }
  async setCookies(id, cookies, now2) {
    await this.update((s) => {
      const a = s.accounts[id];
      if (!a) return;
      a.cookies = cookies;
      a.savedAt = now2;
      a.status = "ok";
    });
  }
  async setActive(id) {
    await this.update((s) => {
      for (const x of [s.activeId, id]) if (x && x !== null && s.accounts[x] && s.activeId !== id) s.accounts[x].lastUsedAt = Date.now();
      s.activeId = id !== null && s.accounts[id] ? id : null;
    });
  }
  async setStatus(id, status) {
    await this.update((s) => {
      const a = s.accounts[id];
      if (a) a.status = status;
    });
  }
  async rename(id, label) {
    await this.update((s) => {
      const a = s.accounts[id];
      if (!a) return;
      const trimmed = label.trim().slice(0, 32);
      a.label = trimmed || defaultLabel(a);
    });
  }
  /** Adds backed-up accounts; a copy saved more recently here wins. */
  async merge(list) {
    let n = 0;
    await this.update((s) => {
      for (const a of list) {
        if (typeof a?.id !== "string" || typeof a.email !== "string" || !Array.isArray(a.cookies)) continue;
        if (typeof a.savedAt !== "number" || !Number.isFinite(a.savedAt)) continue;
        const prev = s.accounts[a.id];
        if (prev && prev.savedAt >= a.savedAt) continue;
        const { avatar, ...rest } = a;
        s.accounts[a.id] = { ...rest, ...isImage(avatar, 1e5) ? { avatar } : {} };
        if (!s.order.includes(a.id)) s.order.push(a.id);
        n++;
      }
    });
    return n;
  }
  /** Merges a complete version-1 store snapshot without replacing newer local account sessions. */
  async mergeSnapshot(incoming) {
    let merged = 0;
    await this.update((s) => {
      if (!incoming || incoming.version !== 1 || !incoming.accounts || typeof incoming.accounts !== "object") return;
      for (const [id, a] of Object.entries(incoming.accounts)) {
        if (typeof id !== "string" || !a || a.id !== id || typeof a.email !== "string" || !Array.isArray(a.cookies) || typeof a.savedAt !== "number" || !Number.isFinite(a.savedAt)) continue;
        const prev = s.accounts[id];
        if (prev && prev.savedAt >= a.savedAt) continue;
        const { avatar, ...rest } = a;
        s.accounts[id] = { ...rest, ...isImage(avatar, 1e5) ? { avatar } : {} };
        if (!s.order.includes(id)) s.order.push(id);
        merged++;
      }
      for (const id of incoming.order ?? []) {
        if (typeof id === "string" && s.accounts[id] && !s.order.includes(id)) s.order.push(id);
      }
      for (const [key, remembered] of Object.entries(incoming.resourceMap ?? {})) {
        if (!remembered || !s.accounts[remembered.accountId] || !Number.isFinite(remembered.at)) continue;
        const current = s.resourceMap[key];
        if (!current || remembered.at > current.at) s.resourceMap[key] = { ...remembered };
      }
      if (!s.activeId && incoming.activeId && s.accounts[incoming.activeId]) s.activeId = incoming.activeId;
      s.prefs = sanitizePrefs({ ...s.prefs, ...incoming.prefs ?? {} });
      const entries = Object.entries(s.resourceMap).sort(([, a], [, b]) => b.at - a.at);
      for (const [key] of entries.slice(RESOURCE_MAP_LIMIT)) delete s.resourceMap[key];
    });
    return merged;
  }
  async setNote(id, note) {
    await this.update((s) => {
      const a = s.accounts[id];
      if (!a) return;
      const text = note.trim().slice(0, 200);
      if (text) a.note = text;
      else delete a.note;
    });
  }
  async setColor(id, color) {
    await this.update((s) => {
      const a = s.accounts[id];
      if (!a) return;
      const n = ACCOUNT_COLORS.length;
      a.color = (Math.trunc(color) % n + n) % n;
    });
  }
  async setAvatar(id, avatar) {
    await this.update((s) => {
      const a = s.accounts[id];
      if (!a) return;
      if (avatar === null) delete a.avatar;
      else if (isImage(avatar, 1e5)) a.avatar = avatar;
    });
  }
  async remove(id) {
    await this.update((s) => {
      delete s.accounts[id];
      s.order = s.order.filter((x) => x !== id);
      if (s.activeId === id) s.activeId = null;
      for (const [key, r] of Object.entries(s.resourceMap)) if (r.accountId === id) delete s.resourceMap[key];
    });
  }
  async reorder(order) {
    await this.update((s) => {
      const known = order.filter((id, i) => s.accounts[id] !== void 0 && order.indexOf(id) === i);
      s.order = [...known, ...s.order.filter((id) => !known.includes(id))];
    });
  }
  async rememberResource(resourceKey, accountId, now2 = Date.now()) {
    await this.update((s) => {
      if (!s.accounts[accountId]) return;
      s.resourceMap[resourceKey] = { accountId, at: now2 };
      const entries = Object.entries(s.resourceMap);
      if (entries.length <= RESOURCE_MAP_LIMIT) return;
      entries.sort(([, a], [, b]) => b.at - a.at);
      for (const [key] of entries.slice(RESOURCE_MAP_LIMIT)) delete s.resourceMap[key];
    });
  }
  async resourceAccount(resourceKey) {
    return (await this.load()).resourceMap[resourceKey]?.accountId;
  }
  async updatePrefs(patch) {
    await this.update((s) => {
      s.prefs = sanitizePrefs({ ...s.prefs, ...patch });
    });
  }
};

// src/background/cookieJar.ts
var cookieJar_exports = {};
__export(cookieJar_exports, {
  clear: () => clear,
  cookieUrl: () => cookieUrl,
  hasLiveSession: () => hasLiveSession,
  isExpired: () => isExpired,
  restore: () => restore,
  selectedOrg: () => selectedOrg,
  snapshot: () => snapshot,
  toStored: () => toStored
});
var asChrome = (v) => v;
function toStored(c) {
  const s = {
    name: c.name,
    value: c.value,
    domain: c.domain,
    path: c.path,
    secure: c.secure,
    httpOnly: c.httpOnly,
    sameSite: String(c.sameSite ?? "unspecified"),
    hostOnly: c.hostOnly
  };
  if (c.expirationDate !== void 0) s.expirationDate = c.expirationDate;
  return s;
}
function cookieUrl(c) {
  return `${c.secure ? "https" : "http"}://${c.domain.replace(/^\./, "")}${c.path || "/"}`;
}
function isExpired(c, nowMs) {
  return c.expirationDate !== void 0 && c.expirationDate * 1e3 <= nowMs;
}
function hasLiveSession(cookies, nowMs) {
  return cookies.some((c) => c.name === SESSION_COOKIE && c.value !== "" && !isExpired(c, nowMs));
}
function selectedOrg(cookies) {
  return cookies.find((c) => c.name === ORG_COOKIE && c.value !== "")?.value ?? null;
}
async function claudeCookies(storeId) {
  const all = await chrome.cookies.getAll({ domain: CLAUDE_HOST, ...storeId ? { storeId } : {} });
  return all.filter((c) => !PRESERVED_COOKIES.has(c.name));
}
async function snapshot(storeId) {
  return (await claudeCookies(storeId)).map(toStored);
}
async function clear(storeId) {
  const doomed = await claudeCookies(storeId);
  await Promise.all(
    doomed.map((c) => chrome.cookies.remove({ url: cookieUrl(c), name: c.name, ...c.storeId ? { storeId: c.storeId } : {} }))
  );
  return doomed.length;
}
async function restore(cookies, nowMs = Date.now(), storeId) {
  let restored = 0;
  for (const c of cookies) {
    if (PRESERVED_COOKIES.has(c.name) || isExpired(c, nowMs)) continue;
    const details = {
      url: cookieUrl(c),
      name: c.name,
      value: c.value,
      path: c.path,
      secure: c.secure,
      httpOnly: c.httpOnly,
      sameSite: asChrome(c.sameSite)
    };
    if (storeId) details.storeId = storeId;
    if (!c.hostOnly) details.domain = c.domain;
    if (c.expirationDate !== void 0) details.expirationDate = c.expirationDate;
    const set = await chrome.cookies.set(details);
    if (!set) throw new Error(`Chrome refused to restore cookie ${c.name}`);
    restored++;
  }
  return restored;
}

// src/background/switcher.ts
async function reloadClaudeTabs(exceptTabId) {
  const tabs = await chrome.tabs.query({ url: CLAUDE_TAB_PATTERN });
  const ids = tabs.filter((t) => !t.incognito).map((t) => t.id).filter((id) => id !== void 0 && id !== exceptTabId);
  const results = await Promise.allSettled(ids.map((id) => chrome.tabs.reload(id)));
  return results.filter((r) => r.status === "fulfilled").length;
}
async function saveCurrentSession(deps) {
  const cookies = await deps.jar.snapshot();
  if (!hasLiveSession(cookies, deps.now())) return { savedTo: null, cookies, isNew: false };
  let identity;
  try {
    identity = await deps.api.whoAmI(selectedOrg(cookies));
  } catch (e) {
    if (e instanceof AuthError && e.status === 401) return { savedTo: null, cookies, isNew: false };
    throw e;
  }
  const fresh = await deps.jar.snapshot();
  const { account, isNew } = await deps.store.upsert(identity, fresh, deps.now());
  return { savedTo: account.id, cookies: fresh, isNew };
}
var message = (e) => e instanceof Error ? e.message : String(e);
var Switcher = class {
  constructor(deps, onChange = () => {
  }) {
    this.deps = deps;
    this.onChange = onChange;
  }
  deps;
  onChange;
  running = null;
  pending = null;
  target = null;
  get switchingTo() {
    return this.target;
  }
  /** Queues a switch. While one runs, only the latest request waits; earlier waiting ones resolve "superseded". */
  switchTo(accountId) {
    return new Promise((resolve) => {
      if (this.pending) this.pending.resolve({ status: "superseded", accountId: this.pending.accountId });
      this.pending = { accountId, resolve };
      if (!this.running) this.running = this.drain();
    });
  }
  async idle() {
    while (this.running) await this.running;
  }
  notify(...args) {
    try {
      this.onChange(...args);
    } catch {
      console.warn("Switcher onChange listener failed");
    }
  }
  async drain() {
    try {
      while (this.pending) {
        const job = this.pending;
        this.pending = null;
        this.target = job.accountId;
        this.notify(job.accountId);
        let result;
        try {
          result = await this.run(job.accountId);
        } catch (e) {
          result = { status: "error", accountId: job.accountId, message: message(e) };
        }
        this.target = null;
        job.resolve(result);
        this.notify(null, result);
      }
    } finally {
      this.running = null;
    }
  }
  async run(accountId) {
    const { jar, store: store2, api, tabs, now: now2 } = this.deps;
    const target = await store2.get(accountId);
    if (!target) return { status: "error", accountId, message: "Unknown account" };
    if (!hasLiveSession(target.cookies, now2())) {
      await store2.setStatus(accountId, "signedOut");
      return { status: "signedOut", accountId };
    }
    const previous = await saveCurrentSession(this.deps);
    if (previous.savedTo === accountId) {
      await store2.setActive(accountId);
      return { status: "switched", accountId, reloadedTabs: 0 };
    }
    const rollback = async () => {
      try {
        await jar.clear();
        await jar.restore(previous.cookies, now2());
        return true;
      } catch {
        console.warn("Could not restore the previous claude.ai session");
        return false;
      }
    };
    const failure = (text, restored) => ({
      status: "error",
      accountId,
      message: restored ? text : `${text} (restoring the previous session also failed)`
    });
    try {
      await jar.clear();
      await jar.restore(target.cookies, now2());
    } catch (e) {
      return failure(message(e), await rollback());
    }
    let identity;
    try {
      identity = await api.whoAmI(target.orgUuid);
    } catch (e) {
      const restored = await rollback();
      if (e instanceof AuthError) {
        await store2.setStatus(accountId, "signedOut");
        return { status: "signedOut", accountId };
      }
      return failure(message(e), restored);
    }
    if (identity.accountUuid !== accountId) {
      return failure(`The saved session belongs to ${identity.email}`, await rollback());
    }
    try {
      await store2.setCookies(accountId, await jar.snapshot(), now2());
      await store2.setActive(accountId);
    } catch (e) {
      return failure(message(e), await rollback());
    }
    const reloadedTabs = await tabs.reloadClaudeTabs().catch(() => 0);
    return { status: "switched", accountId, reloadedTabs };
  }
};

// src/background/addAccount.ts
var ADD_FLOW_KEY = "cas:addFlow";
var ADD_FLOW_TIMEOUT_MS = 15 * 60 * 1e3;
function toPublicAdd(s) {
  const base = { phase: s.phase, targetAccountId: null, savedAccountId: null, isNew: false, mismatchEmail: null, message: null };
  switch (s.phase) {
    case "waitingLogin":
      return { ...base, targetAccountId: s.targetAccountId, message: s.message ?? null };
    case "saved":
      return { ...base, savedAccountId: s.accountId, isNew: s.isNew };
    case "mismatch":
      return { ...base, targetAccountId: s.targetAccountId, mismatchEmail: s.identity.email };
    case "error":
      return { ...base, message: s.message };
    default:
      return base;
  }
}
var AddAccountFlow = class {
  constructor(deps, onChange = () => {
  }) {
    this.deps = deps;
    this.onChange = onChange;
  }
  deps;
  onChange;
  serial = createSerialQueue();
  state() {
    return this.serial(async () => {
      let s = await this.read();
      if (s.phase === "waitingLogin") {
        await this.tryComplete(s);
        s = await this.read();
        if (s.phase === "waitingLogin" && this.deps.now() - s.startedAt > ADD_FLOW_TIMEOUT_MS && !hasLiveSession(await this.deps.jar.snapshot(), this.deps.now())) {
          await this.cancelNow(s);
          s = await this.read();
        }
      }
      return toPublicAdd(s);
    });
  }
  isWaiting() {
    return this.serial(async () => ["waitingLogin", "mismatch"].includes((await this.read()).phase));
  }
  start(targetAccountId = null) {
    return this.serial(async () => {
      const current = await this.read();
      if (current.phase === "waitingLogin" || current.phase === "mismatch") return;
      let previous;
      try {
        previous = await saveCurrentSession(this.deps);
      } catch (e) {
        await this.write({ phase: "error", message: e instanceof Error ? e.message : String(e) });
        return;
      }
      await this.write({
        phase: "waitingLogin",
        loginTabId: null,
        previousCookies: previous.cookies,
        previousActiveId: previous.savedTo,
        targetAccountId,
        startedAt: this.deps.now()
      });
      await this.deps.jar.clear();
      const loginTabId = await this.deps.openLoginTab(loginUrl());
      const s = await this.read();
      if (s.phase === "waitingLogin") await this.write({ ...s, loginTabId });
    });
  }
  onCookieChanged(info) {
    if (info.removed || info.cookie.name !== SESSION_COOKIE || !hostMatchesClaude(info.cookie.domain)) return Promise.resolve();
    return this.serial(async () => {
      const s = await this.read();
      if (s.phase === "waitingLogin") await this.tryComplete(s);
    });
  }
  resolveMismatch(addAsNew) {
    return this.serial(async () => {
      const s = await this.read();
      if (s.phase !== "mismatch") return;
      if (addAsNew) await this.saveAndFinish(s.identity, s.cookies, s.loginTabId);
      else await this.cancelNow(s);
    });
  }
  cancel() {
    return this.serial(async () => {
      const s = await this.read();
      if (s.phase === "waitingLogin" || s.phase === "mismatch") await this.cancelNow(s);
      else if (s.phase !== "idle") await this.write({ phase: "idle" });
    });
  }
  dismiss() {
    return this.serial(async () => {
      const s = await this.read();
      if (s.phase === "saved" || s.phase === "error") await this.write({ phase: "idle" });
    });
  }
  // --- internals (call only from inside serial())
  async read() {
    const got = await this.deps.session.get(ADD_FLOW_KEY);
    return got[ADD_FLOW_KEY] ?? { phase: "idle" };
  }
  async write(s) {
    await this.deps.session.set({ [ADD_FLOW_KEY]: s });
    try {
      this.onChange(toPublicAdd(s));
    } catch {
      console.warn("AddAccountFlow onChange listener failed");
    }
  }
  async tryComplete(s) {
    const cookies = await this.deps.jar.snapshot();
    if (!hasLiveSession(cookies, this.deps.now())) return this.setMessage(s, void 0);
    let identity;
    try {
      identity = await this.deps.api.whoAmI(selectedOrg(cookies));
    } catch {
      return this.setMessage(s, await this.unverifiedMessage(s.previousActiveId));
    }
    const fresh = await this.deps.jar.snapshot();
    if (s.targetAccountId && identity.accountUuid !== s.targetAccountId) {
      await this.write({
        phase: "mismatch",
        identity,
        cookies: fresh,
        targetAccountId: s.targetAccountId,
        previousCookies: s.previousCookies,
        previousActiveId: s.previousActiveId,
        loginTabId: s.loginTabId
      });
      return;
    }
    await this.saveAndFinish(identity, fresh, s.loginTabId);
  }
  /** Writes only when the message changes, so repeated checks don't re-broadcast the same state. */
  async setMessage(s, message2) {
    if (s.message === message2) return;
    const { message: _previous, ...rest } = s;
    await this.write(message2 === void 0 ? rest : { ...rest, message: message2 });
  }
  async unverifiedMessage(previousActiveId) {
    const previous = previousActiveId === null ? void 0 : await this.deps.store.get(previousActiveId);
    const back = previous ? `go back to ${previous.label}` : "go back to being signed out";
    return `Signed in, but claude.ai's identity check failed \u2014 reopen this popup to try again, or Cancel to ${back}.`;
  }
  async saveAndFinish(identity, cookies, loginTabId) {
    const { account, isNew } = await this.deps.store.upsert(identity, cookies, this.deps.now());
    await this.deps.store.setActive(account.id);
    await this.write({ phase: "saved", accountId: account.id, isNew });
    await this.deps.tabs.reloadClaudeTabs(loginTabId ?? void 0);
  }
  async cancelNow(s) {
    await this.deps.jar.clear();
    await this.deps.jar.restore(s.previousCookies, this.deps.now());
    await this.deps.store.setActive(s.previousActiveId);
    if (s.loginTabId !== void 0 && s.loginTabId !== null) await this.deps.closeTab(s.loginTabId).catch(() => void 0);
    await this.write({ phase: "idle" });
    await this.deps.tabs.reloadClaudeTabs();
  }
};

// src/background/privateWindow.ts
var KEY2 = "cas:private";
var serial2 = createSerialQueue();
var read = async () => (await chrome.storage.session.get(KEY2))[KEY2];
var write = (login) => chrome.storage.session.set({ [KEY2]: login });
var sessionOf = (cookies) => cookies.find((c) => c.name === SESSION_COOKIE);
var storeOf = async (tabIds) => (await chrome.cookies.getAllCookieStores()).find((s) => s.tabIds.some((id) => tabIds.includes(id)))?.id;
var privateClaudeTabIds = async () => (await chrome.tabs.query({ url: CLAUDE_TAB_PATTERN })).filter((t) => t.incognito).flatMap((t) => t.id === void 0 ? [] : [t.id]);
var privateAccountId = () => serial2(async () => (await read())?.holder ?? null);
var privateIdle = () => serial2(async () => void 0);
var privateTracked = () => serial2(async () => await read() !== void 0);
var openPrivate = (deps, accountId) => serial2(() => open(deps, accountId));
async function open(deps, accountId) {
  if (!await chrome.extension.isAllowedIncognitoAccess())
    throw new Error("First turn on \u201CAllow in Incognito\u201D (Brave: \u201CAllow in Private\u201D) on this extension\u2019s Details page.");
  const current = await read();
  const claudeTabs = await privateClaudeTabIds();
  const ours = current === void 0 ? [] : await chrome.tabs.query({ windowId: current.windowId }).catch(() => []);
  const tabIds = [...claudeTabs, ...ours.flatMap((t) => t.incognito && t.id !== void 0 ? [t.id] : [])];
  const openStore = tabIds.length > 0 ? await storeOf(tabIds) : void 0;
  const signedIn = openStore !== void 0 && hasLiveSession(await snapshot(openStore), deps.now());
  const keep = signedIn && current?.holder !== null;
  if (keep && current?.holder !== accountId) {
    const holder = current?.holder ? await deps.store.get(current.holder) : void 0;
    throw new Error(`Close your private claude.ai window first. Incognito is already using ${holder?.label ?? "another account"}.`);
  }
  const openTabId = claudeTabs[0];
  if (keep && openTabId !== void 0) {
    const tab = await chrome.tabs.update(openTabId, { active: true });
    if (tab?.windowId !== void 0) await chrome.windows.update(tab.windowId, { focused: true });
    return;
  }
  await saveCurrentSession(deps).catch(() => void 0);
  const account = await deps.store.get(accountId);
  if (!account || !hasLiveSession(account.cookies, deps.now())) throw new Error("That account is signed out \u2014 sign in again.");
  const win = await chrome.windows.create({ incognito: true, url: "about:blank" });
  const windowId = win?.id;
  const tabId = win?.tabs?.[0]?.id;
  if (windowId === void 0 || tabId === void 0) throw new Error("Chrome would not open a private window.");
  try {
    const storeId = await storeOf([tabId]);
    if (!storeId) throw new Error("Chrome would not open a private window.");
    if (keep && current) {
      await write({ ...current, windowId });
    } else {
      await clear(storeId);
      await restore(account.cookies, deps.now(), storeId);
      await write({ accountId, holder: accountId, windowId, storeId, sessionKey: sessionOf(account.cookies).value });
    }
    await chrome.tabs.update(tabId, { url: loginUrl().replace(/\/login.*$/, "/new") });
  } catch (e) {
    await chrome.windows.remove(windowId).catch(() => void 0);
    throw e;
  }
}
var privateReport = (deps, tabId, holder) => serial2(async () => {
  const current = await read();
  if (!current || await storeOf([tabId]) !== current.storeId) return null;
  const session = sessionOf(await snapshot(current.storeId));
  if (holder !== current.accountId || !session || session.value === current.sessionKey) {
    await write({ ...current, holder });
    if (holder !== null || !session) return null;
    const account = await deps.store.get(current.accountId);
    if (!account || sessionOf(account.cookies)?.value !== session.value) return null;
    await deps.store.setStatus(account.id, "signedOut");
    return "signedOut";
  }
  await keepRenewed(deps, current.accountId, current.sessionKey, session);
  await write({ ...current, holder, sessionKey: session.value });
  return null;
});
async function keepRenewed(deps, accountId, oldKey, session) {
  const account = await deps.store.get(accountId);
  if (account && sessionOf(account.cookies)?.value === oldKey) {
    await deps.store.setCookies(accountId, [...account.cookies.filter((c) => c.name !== SESSION_COOKIE), session], deps.now());
  }
  if (sessionOf(await deps.jar.snapshot())?.value === oldKey) await deps.jar.restore([session], deps.now());
}
async function onPrivateCookieChanged(info) {
  if (info.removed || info.cookie.name !== SESSION_COOKIE) return;
  if (info.cookie.storeId !== (await read())?.storeId) return;
  const push2 = { type: "private:check" };
  await Promise.allSettled((await privateClaudeTabIds()).map((id) => chrome.tabs.sendMessage(id, push2)));
}
var onWindowRemoved = () => serial2(async () => {
  if ((await chrome.windows.getAll()).every((w) => !w.incognito)) await chrome.storage.session.remove(KEY2);
});

// src/shared/resourceKey.ts
var UUID = "[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}";
var ROUTES = [
  { kind: "codeArtifact", re: /^\/code\/artifact\/([A-Za-z0-9_-]+)\/?$/ },
  { kind: "artifact", re: /^\/artifact\/([A-Za-z0-9_-]+)\/?$/ },
  { kind: "chat", re: new RegExp(`^/chat/(${UUID})/?$`), uuid: true },
  { kind: "project", re: new RegExp(`^/project/(${UUID})/?$`), uuid: true }
];
function parseResourceUrl(url) {
  let u;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (u.origin !== CLAUDE_ORIGIN) return null;
  for (const { kind, re, uuid } of ROUTES) {
    const m = re.exec(u.pathname);
    if (!m?.[1]) continue;
    const id = uuid ? m[1].toLowerCase() : m[1];
    return { kind, id, key: `${kind}:${id}` };
  }
  return null;
}

// src/background/rescue.ts
var RescueTracker = class {
  constructor(store2) {
    this.store = store2;
  }
  store;
  misses = /* @__PURE__ */ new Map();
  /** Returns the tab to notify (first miss for that resource), else null. */
  async onApiCompleted(d, pageUrlOf) {
    if (d.tabId < 0 || d.statusCode !== 403 && d.statusCode !== 404) return null;
    const pageUrl = await pageUrlOf(d.tabId);
    const ref = pageUrl ? parseResourceUrl(pageUrl) : null;
    if (!pageUrl || !ref || !isResourceMiss(d.url, d.statusCode, ref.id)) return null;
    const previous = this.misses.get(d.tabId);
    this.misses.set(d.tabId, { ref });
    return previous?.ref.key === ref.key ? null : d.tabId;
  }
  onTabUpdated(tabId, change2) {
    const m = this.misses.get(tabId);
    if (!m) return;
    if (change2.status === "loading" || change2.url !== void 0 && parseResourceUrl(change2.url)?.key !== m.ref.key) {
      this.misses.delete(tabId);
    }
  }
  onTabRemoved(tabId) {
    this.misses.delete(tabId);
  }
  miss(tabId) {
    return this.misses.get(tabId);
  }
  /** A link opened as another account before: offer it without waiting for a "not found". */
  async remembered(url) {
    const ref = parseResourceUrl(url);
    if (!ref) return null;
    const s = await this.store.load();
    const id = s.resourceMap[ref.key]?.accountId;
    const account = id ? s.accounts[id] : void 0;
    if (!account || !s.activeId || account.id === s.activeId) return null;
    return { resourceKey: ref.key, kind: ref.kind, currentAccountId: s.activeId, candidates: [toPublic(account)], rememberedAccountId: account.id, before: true };
  }
  async info(tabId) {
    const m = this.misses.get(tabId);
    if (!m) return null;
    const s = await this.store.load();
    const remembered = s.resourceMap[m.ref.key]?.accountId ?? null;
    const candidates = orderedAccounts(s).filter((a) => a.id !== s.activeId).map(toPublic).sort((a, b) => Number(b.id === remembered) - Number(a.id === remembered));
    return { resourceKey: m.ref.key, kind: m.ref.kind, currentAccountId: s.activeId, candidates, rememberedAccountId: remembered };
  }
};
async function openAs(store2, switchTo, resourceKey, accountId) {
  await store2.rememberResource(resourceKey, accountId);
  return switchTo(accountId);
}

// src/background/backup.ts
var b64 = (b) => btoa(Array.from(b, (x) => String.fromCharCode(x)).join(""));
var unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
async function keyFrom(passphrase, salt) {
  const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(passphrase), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "PBKDF2", salt, iterations: 6e5, hash: "SHA-256" }, base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}
async function sealValue(value, passphrase) {
  if (passphrase.length < 8) throw new Error("Use a passphrase of at least 8 characters.");
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await keyFrom(passphrase, salt), new TextEncoder().encode(JSON.stringify(value)));
  return JSON.stringify({ v: 1, salt: b64(salt), iv: b64(iv), data: b64(new Uint8Array(data)) });
}
async function unsealValue(text, passphrase) {
  try {
    const f = JSON.parse(text);
    const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(f.iv) }, await keyFrom(passphrase, unb64(f.salt)), unb64(f.data));
    return JSON.parse(new TextDecoder().decode(plain));
  } catch {
    throw new Error("Wrong passphrase, or not a backup file.");
  }
}
async function seal(accounts, passphrase) {
  return sealValue(accounts, passphrase);
}
async function unseal(text, passphrase) {
  const value = await unsealValue(text, passphrase);
  if (!Array.isArray(value)) throw new Error("Wrong passphrase, or not a backup file.");
  return value;
}

// src/shared/usageFormat.ts
function levelOf(percent) {
  if (percent >= 90) return "crit";
  if (percent >= 70) return "warn";
  return "ok";
}

// src/background/usage.ts
var USAGE_KEY = "cas:usage";
var USAGE_ALARM = "cas:usage-refresh";
var USAGE_PERIOD_MIN = 15;
var USAGE_MAX_AGE_MS = 6e4;
var BADGE_WARN = "#e5a83b";
var BADGE_CRIT = "#ff6b80";
var KNOWN_MODELS = ["fable", "opus", "sonnet", "haiku"];
var RANK = { session: 0, weekly_all: 1 };
var pct = (v) => typeof v === "number" && Number.isFinite(v) ? Math.max(0, Math.min(100, v)) : null;
var str2 = (v) => typeof v === "string" && v.length > 0 ? v : null;
var obj = (v) => v !== null && typeof v === "object" ? v : null;
var sortLimits = (l) => [...l].sort((a, b) => (RANK[a.kind] ?? 2) - (RANK[b.kind] ?? 2));
function parseUsage(json) {
  const o = obj(json);
  if (!o) return [];
  if (Array.isArray(o.limits)) {
    const out2 = [];
    for (const raw of o.limits) {
      const r = obj(raw);
      const percent = pct(r?.percent);
      if (!r || percent === null) continue;
      const kind = str2(r.kind) ?? "unknown";
      const model = str2(obj(obj(r.scope)?.model)?.display_name);
      const label = kind === "session" ? "5h" : kind === "weekly_all" ? "week" : model;
      if (!label) continue;
      out2.push({ kind, label, percent, resetsAt: str2(r.resets_at) });
    }
    if (out2.length > 0) return sortLimits(out2);
  }
  const out = [];
  const windowLimit = (key, kind, label) => {
    const w = obj(o[key]);
    const percent = pct(w?.utilization);
    if (w && percent !== null) out.push({ kind, label, percent, resetsAt: str2(w.resets_at) });
  };
  windowLimit("five_hour", "session", "5h");
  windowLimit("seven_day", "weekly_all", "week");
  for (const m of KNOWN_MODELS) windowLimit(`seven_day_${m}`, "weekly_scoped", m.charAt(0).toUpperCase() + m.slice(1));
  return sortLimits(out);
}
function badgeFor(snapshot2, enabled) {
  if (!enabled || !snapshot2 || snapshot2.limits.length === 0) return { text: "", color: null };
  const max = Math.max(...snapshot2.limits.map((l) => l.percent));
  const level = levelOf(max);
  if (level === "ok") return { text: "", color: null };
  return { text: `${Math.round(max)}%`, color: level === "crit" ? BADGE_CRIT : BADGE_WARN };
}
var UsageService = class {
  constructor(deps) {
    this.deps = deps;
  }
  deps;
  serial = createSerialQueue();
  async all() {
    const got = await this.deps.area.get(USAGE_KEY);
    return got[USAGE_KEY] ?? {};
  }
  /** Fetches the active account's usage unless its snapshot is younger than `maxAgeMs`. Serialized. */
  refreshActive(maxAgeMs = 0) {
    return this.serial(() => this.doRefresh(maxAgeMs));
  }
  /** A removed account's numbers go with it. Serialized with refreshes, so one can't write them back. */
  forget(accountId) {
    return this.serial(async () => {
      const all = await this.all();
      if (!(accountId in all)) return;
      delete all[accountId];
      await this.deps.area.set({ [USAGE_KEY]: all });
    });
  }
  async updateBadge() {
    const s = await this.deps.store.load();
    const all = await this.all();
    const b = badgeFor(s.activeId ? all[s.activeId] : void 0, s.prefs.badge);
    await this.deps.setBadge(b.text, b.color);
  }
  async doRefresh(maxAgeMs) {
    const s = await this.deps.store.load();
    const active = s.activeId ? s.accounts[s.activeId] : void 0;
    if (!active || active.status !== "ok" || !active.orgUuid) return false;
    const all = await this.all();
    const prev = all[active.id];
    if (prev && this.deps.now() - prev.fetchedAt < maxAgeMs) return false;
    let limits;
    try {
      limits = parseUsage(await this.deps.fetchUsage(active.orgUuid));
    } catch {
      return false;
    }
    if (limits.length === 0) return false;
    const next = {};
    for (const { id } of orderedAccounts(s)) {
      const snap = all[id];
      if (snap) next[id] = snap;
    }
    next[active.id] = { limits, fetchedAt: this.deps.now() };
    await this.deps.area.set({ [USAGE_KEY]: next });
    await this.updateBadge();
    return true;
  }
};

// src/background/fileBackup.ts
var FULL_BACKUP_FORMAT = "cas-full-backup";
var FULL_BACKUP_SCHEMA = 2;
var LAST_BACKUP_KEY = "cas:backup:last";
var LAST_BACKUP_ACCOUNT_IDS_KEY = "cas:backup:lastAccountIds";
var isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
function pickNotesAndPrompts(all) {
  const notes = {};
  for (const [key, value] of Object.entries(all)) {
    if (key.startsWith("cas:note:") && typeof value === "string") notes[key] = value.slice(0, 2e4);
  }
  const last = all["cas:prompt:last"];
  const rawSnippets = all["cas:prompt:snippets"];
  const prompts = {};
  if (isObject(last) && typeof last.text === "string" && typeof last.at === "number" && Number.isFinite(last.at)) {
    prompts.last = { text: last.text.slice(0, 2e4), at: last.at };
  }
  if (Array.isArray(rawSnippets)) {
    prompts.snippets = rawSnippets.filter(
      (item) => isObject(item) && typeof item.id === "string" && typeof item.text === "string" && typeof item.createdAt === "number" && Number.isFinite(item.createdAt)
    ).slice(0, 30).map((item) => ({ id: item.id, text: item.text.slice(0, 2e4), createdAt: item.createdAt }));
  }
  return { notes, prompts };
}
async function createFullBackup(store2, area, tracker2, passphrase, extensionVersion = chrome.runtime.getManifest().version, now2 = Date.now()) {
  const [stored, usage2, all] = await Promise.all([store2.load(), tracker2.exportState(), area.get()]);
  const payload = {
    app: "account-switcher-claude",
    schemaVersion: FULL_BACKUP_SCHEMA,
    exportedAt: now2,
    extensionVersion,
    store: stored,
    usage: usage2,
    ...pickNotesAndPrompts(all)
  };
  const file = {
    format: FULL_BACKUP_FORMAT,
    schemaVersion: FULL_BACKUP_SCHEMA,
    encrypted: await sealValue(payload, passphrase)
  };
  await store2.updatePrefs({ lastBackupAt: now2 });
  await area.set({ [LAST_BACKUP_KEY]: now2, [LAST_BACKUP_ACCOUNT_IDS_KEY]: Object.keys(stored.accounts) });
  return JSON.stringify(file, null, 2);
}
function validatePayload(value) {
  if (!isObject(value) || value.app !== "account-switcher-claude" || value.schemaVersion !== FULL_BACKUP_SCHEMA || typeof value.exportedAt !== "number" || !Number.isFinite(value.exportedAt) || !isObject(value.store) || value.store.version !== 1 || !isObject(value.store.accounts) || !isObject(value.usage) || !isObject(value.notes) || !isObject(value.prompts)) {
    throw new Error("This backup has an unsupported or invalid structure.");
  }
  return value;
}
async function restoreFullBackup(store2, area, tracker2, text, passphrase) {
  let file;
  try {
    file = JSON.parse(text);
  } catch {
    throw new Error("That file is not valid JSON.");
  }
  if (!isObject(file) || file.format !== FULL_BACKUP_FORMAT || file.schemaVersion !== FULL_BACKUP_SCHEMA || typeof file.encrypted !== "string") {
    throw new Error("That is not a supported Account Switcher full backup.");
  }
  const payload = validatePayload(await unsealValue(file.encrypted, passphrase));
  const accountsMerged = await store2.mergeSnapshot(payload.store);
  await tracker2.importState(payload.usage);
  const current = await area.get();
  const set = {};
  let notesRestored = 0;
  for (const [key, value] of Object.entries(payload.notes)) {
    if (!key.startsWith("cas:note:") || typeof value !== "string") continue;
    if (typeof current[key] !== "string") {
      set[key] = value.slice(0, 2e4);
      notesRestored++;
    }
  }
  if (payload.prompts.last && current["cas:prompt:last"] === void 0) set["cas:prompt:last"] = payload.prompts.last;
  if (Array.isArray(payload.prompts.snippets)) {
    const existing = Array.isArray(current["cas:prompt:snippets"]) ? current["cas:prompt:snippets"] : [];
    const merged = [...existing, ...payload.prompts.snippets].filter(
      (item) => isObject(item) && typeof item.id === "string" && typeof item.text === "string" && typeof item.createdAt === "number"
    );
    set["cas:prompt:snippets"] = [...new Map(merged.map((item) => [item.id, item])).values()].slice(-30);
  }
  if (Object.keys(set).length) await area.set(set);
  const backedUpAt = payload.exportedAt;
  await store2.updatePrefs({ lastBackupAt: backedUpAt });
  await area.set({ [LAST_BACKUP_KEY]: backedUpAt, [LAST_BACKUP_ACCOUNT_IDS_KEY]: Object.keys(payload.store.accounts) });
  return { accountsMerged, notesRestored };
}
function csvCell(value) {
  const text = String(value);
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}
async function buildUsageCsv(tracker2) {
  const state = await tracker2.exportState();
  const rows = [[
    "accountId",
    "day",
    "firstOpenedAt",
    "lastOpenedAt",
    "activeMs",
    "opens",
    "switches",
    "requests"
  ]];
  for (const [accountId, record] of Object.entries(state.accounts)) {
    rows.push([
      accountId,
      record.today.day,
      record.today.firstOpenedAt ?? "",
      record.today.lastOpenedAt ?? "",
      record.today.activeMs,
      record.today.opens,
      record.today.switches,
      record.today.requests
    ]);
    for (const bucket of Object.values(record.history)) {
      rows.push([
        accountId,
        bucket.day,
        bucket.firstOpenedAt ?? "",
        bucket.lastOpenedAt ?? "",
        bucket.activeMs,
        bucket.opens,
        bucket.switches,
        bucket.requests
      ]);
    }
  }
  return rows.map((row) => row.map(csvCell).join(",")).join("\r\n");
}
async function downloadTextFile(text, filename, mime = "text/plain;charset=utf-8") {
  const url = `data:${mime},${encodeURIComponent(text)}`;
  return chrome.downloads.download({ url, filename, saveAs: true, conflictAction: "uniquify" });
}

// src/background/usageTracker.ts
var USAGE_TRACKER_KEY = "cas:usage:v1";
var USAGE_TICK_ALARM = "cas:usage-tick";
var USAGE_TICK_PERIOD_MIN = 1;
var MAX_ACTIVE_DELTA_MS = 2 * 6e4;
var ROLLING_WINDOW_MS = 5 * 60 * 6e4;
var HISTORY_DAYS = 7;
var queue = createSerialQueue();
var finite = (value) => typeof value === "number" && Number.isFinite(value);
var safeCount = (value) => finite(value) ? Math.max(0, Math.floor(value)) : 0;
var dayOrdinal = (day) => {
  const [year, month, date] = day.split("-").map(Number);
  return Date.UTC(year ?? 1970, (month ?? 1) - 1, date ?? 1) / 864e5;
};
function localDay(nowMs) {
  const d = new Date(nowMs);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}
function emptyBucket(day) {
  return { day, firstOpenedAt: null, lastOpenedAt: null, activeMs: 0, opens: 0, switches: 0, requests: 0 };
}
function emptyRecord(day) {
  return {
    today: emptyBucket(day),
    history: {},
    window: null,
    cooldownUntil: null,
    pinned: false,
    dailyLimitMs: null,
    tags: []
  };
}
function cleanBucket(value, day) {
  const raw = value && typeof value === "object" ? value : {};
  return {
    day,
    firstOpenedAt: finite(raw.firstOpenedAt) ? raw.firstOpenedAt : null,
    lastOpenedAt: finite(raw.lastOpenedAt) ? raw.lastOpenedAt : null,
    activeMs: safeCount(raw.activeMs),
    opens: safeCount(raw.opens),
    switches: safeCount(raw.switches),
    requests: safeCount(raw.requests)
  };
}
function cleanRecord(value, today) {
  const raw = value && typeof value === "object" ? value : {};
  const history = {};
  if (raw.history && typeof raw.history === "object") {
    for (const [day, bucket] of Object.entries(raw.history)) {
      if (/^\d{4}-\d{2}-\d{2}$/.test(day) && day < today) history[day] = cleanBucket(bucket, day);
    }
  }
  const w = raw.window;
  const window = w && typeof w === "object" && finite(w.startedAt) && finite(w.resetAt) ? { startedAt: w.startedAt, resetAt: w.resetAt, count: safeCount(w.count) } : null;
  const defaultUrl = typeof raw.defaultUrl === "string" && /^https:\/\/claude\.ai\//.test(raw.defaultUrl) ? raw.defaultUrl.slice(0, 2048) : void 0;
  const rawToday = raw.today && typeof raw.today === "object" ? raw.today : null;
  const todayBucket = rawToday?.day === today ? cleanBucket(rawToday, today) : emptyBucket(today);
  if (rawToday && typeof rawToday.day === "string" && rawToday.day < today && /^\d{4}-\d{2}-\d{2}$/.test(rawToday.day)) {
    history[rawToday.day] = cleanBucket(rawToday, rawToday.day);
  }
  return {
    today: todayBucket,
    history,
    window,
    cooldownUntil: finite(raw.cooldownUntil) ? raw.cooldownUntil : null,
    pinned: Boolean(raw.pinned),
    dailyLimitMs: finite(raw.dailyLimitMs) && raw.dailyLimitMs > 0 ? raw.dailyLimitMs : null,
    tags: Array.isArray(raw.tags) ? [...new Set(raw.tags.filter((x) => typeof x === "string").map((x) => x.trim().slice(0, 32)).filter(Boolean))].slice(0, 20) : [],
    ...defaultUrl ? { defaultUrl } : {}
  };
}
function reconcileRecord(record, nowMs) {
  const today = localDay(nowMs);
  if (record.today.day !== today) {
    if (/^\d{4}-\d{2}-\d{2}$/.test(record.today.day) && record.today.day < today) {
      record.history[record.today.day] = record.today;
    }
    record.today = emptyBucket(today);
  }
  for (const key of Object.keys(record.history)) {
    const age = dayOrdinal(today) - dayOrdinal(key);
    if (!Number.isFinite(age) || age < 1 || age > HISTORY_DAYS) delete record.history[key];
  }
  const w = record.window;
  if (w && (!finite(w.startedAt) || !finite(w.resetAt) || w.startedAt > nowMs + 6e4 || w.resetAt <= w.startedAt || nowMs >= w.resetAt)) record.window = null;
  if (record.cooldownUntil !== null && (!finite(record.cooldownUntil) || record.cooldownUntil <= nowMs || record.cooldownUntil > nowMs + 30 * 864e5)) {
    record.cooldownUntil = null;
  }
  record.today.activeMs = safeCount(record.today.activeMs);
  record.today.opens = safeCount(record.today.opens);
  record.today.switches = safeCount(record.today.switches);
  record.today.requests = safeCount(record.today.requests);
  return record;
}
var UsageTracker = class {
  constructor(area = chrome.storage.local, now2 = Date.now) {
    this.area = area;
    this.now = now2;
  }
  area;
  now;
  async load() {
    const day = localDay(this.now());
    const raw = (await this.area.get(USAGE_TRACKER_KEY))[USAGE_TRACKER_KEY];
    const accounts = {};
    if (raw?.accounts && typeof raw.accounts === "object") {
      for (const [id, value] of Object.entries(raw.accounts)) accounts[id] = reconcileRecord(cleanRecord(value, day), this.now());
    }
    const active = raw?.active && typeof raw.active === "object" && typeof raw.active.accountId === "string" && finite(raw.active.tabId) && finite(raw.active.startedAt) && raw.active.startedAt <= this.now() + 6e4 ? { accountId: raw.active.accountId, tabId: raw.active.tabId, startedAt: raw.active.startedAt } : null;
    return { version: 1, accounts, active };
  }
  async save(state) {
    await this.area.set({ [USAGE_TRACKER_KEY]: state });
  }
  record(state, accountId) {
    state.accounts[accountId] ??= emptyRecord(localDay(this.now()));
    return reconcileRecord(state.accounts[accountId], this.now());
  }
  async flush(state, nowMs) {
    const active = state.active;
    if (!active) return;
    const record = this.record(state, active.accountId);
    const delta = Math.min(Math.max(0, nowMs - active.startedAt), MAX_ACTIVE_DELTA_MS);
    record.today.activeMs += delta;
    state.active = { ...active, startedAt: nowMs };
  }
  clearActiveTab(tabId) {
    return queue(async () => {
      const state = await this.load();
      if (state.active?.tabId !== tabId) return;
      await this.flush(state, this.now());
      state.active = null;
      await this.save(state);
    });
  }
  flushActive() {
    return queue(async () => {
      const state = await this.load();
      await this.flush(state, this.now());
      await this.save(state);
    });
  }
  setActive(accountId, tabId) {
    return queue(async () => {
      const now2 = this.now();
      const state = await this.load();
      await this.flush(state, now2);
      if (accountId === null || tabId === null) {
        state.active = null;
      } else {
        this.record(state, accountId);
        state.active = { accountId, tabId, startedAt: now2 };
      }
      await this.save(state);
    });
  }
  recordOpen(accountId) {
    return queue(async () => {
      const now2 = this.now();
      const state = await this.load();
      const r = this.record(state, accountId);
      r.today.opens++;
      r.today.firstOpenedAt ??= now2;
      r.today.lastOpenedAt = now2;
      await this.save(state);
    });
  }
  recordSwitch(accountId) {
    return queue(async () => {
      const now2 = this.now();
      const state = await this.load();
      const r = this.record(state, accountId);
      r.today.switches++;
      r.today.firstOpenedAt ??= now2;
      r.today.lastOpenedAt = now2;
      await this.save(state);
    });
  }
  recordRequest(accountId) {
    return queue(async () => {
      const now2 = this.now();
      const state = await this.load();
      const r = this.record(state, accountId);
      r.today.requests++;
      if (!r.window) r.window = { startedAt: now2, resetAt: now2 + ROLLING_WINDOW_MS, count: 0 };
      r.window.count++;
      await this.save(state);
    });
  }
  setCooldown(accountId, durationMs) {
    return queue(async () => {
      const state = await this.load();
      const r = this.record(state, accountId);
      r.cooldownUntil = durationMs === null ? null : this.now() + Math.max(0, Math.min(durationMs, 7 * 864e5));
      await this.save(state);
    });
  }
  resetWindow(accountId) {
    return queue(async () => {
      const state = await this.load();
      this.record(state, accountId).window = null;
      await this.save(state);
    });
  }
  setMeta(accountId, patch) {
    return queue(async () => {
      const state = await this.load();
      const r = this.record(state, accountId);
      if (patch.pinned !== void 0) r.pinned = Boolean(patch.pinned);
      if (patch.dailyLimitMs !== void 0) r.dailyLimitMs = finite(patch.dailyLimitMs) && patch.dailyLimitMs > 0 ? Math.min(patch.dailyLimitMs, 24 * 60 * 6e4) : null;
      if (patch.tags !== void 0) r.tags = [...new Set(patch.tags.filter((x) => typeof x === "string").map((x) => x.trim().slice(0, 32)).filter(Boolean))].slice(0, 20);
      if (patch.defaultUrl !== void 0) {
        if (patch.defaultUrl === "") delete r.defaultUrl;
        else if (/^https:\/\/claude\.ai\//.test(patch.defaultUrl)) r.defaultUrl = patch.defaultUrl.slice(0, 2048);
      }
      await this.save(state);
    });
  }
  forget(accountId) {
    return queue(async () => {
      const state = await this.load();
      delete state.accounts[accountId];
      if (state.active?.accountId === accountId) state.active = null;
      await this.save(state);
    });
  }
  async getAllSummaries() {
    return queue(async () => {
      const now2 = this.now();
      const state = await this.load();
      await this.flush(state, now2);
      const out = {};
      for (const [accountId, record] of Object.entries(state.accounts)) {
        const activeMsToday = record.today.activeMs;
        const cooldown = record.cooldownUntil !== null && record.cooldownUntil > now2;
        const status = cooldown ? "cooldown" : state.active?.accountId === accountId ? "active" : record.today.firstOpenedAt === null ? "unused" : activeMsToday < 30 * 6e4 ? "light" : activeMsToday < 2 * 60 * 6e4 ? "moderate" : "heavy";
        out[accountId] = {
          ...record,
          accountId,
          activeMsToday,
          status,
          overSoftLimit: record.dailyLimitMs !== null && activeMsToday >= record.dailyLimitMs
        };
      }
      await this.save(state);
      return out;
    });
  }
  async getSummary(accountId) {
    const all = await this.getAllSummaries();
    return all[accountId] ?? null;
  }
  async digest(totalAccounts) {
    const all = await this.getAllSummaries();
    const records = Object.values(all);
    return {
      usedAccounts: records.filter((r) => r.today.firstOpenedAt !== null).length,
      totalAccounts,
      activeMs: records.reduce((sum, r) => sum + r.activeMsToday, 0),
      readyAccounts: Math.max(0, totalAccounts - records.filter((r) => r.cooldownUntil !== null && r.cooldownUntil > this.now()).length),
      opens: records.reduce((sum, r) => sum + r.today.opens, 0),
      switches: records.reduce((sum, r) => sum + r.today.switches, 0),
      requests: records.reduce((sum, r) => sum + r.today.requests, 0),
      day: localDay(this.now())
    };
  }
  /** Lazily heals timestamps on every wake/alarm, even when no account is currently active. */
  reconcileAll() {
    return queue(async () => {
      const state = await this.load();
      for (const record of Object.values(state.accounts)) reconcileRecord(record, this.now());
      await this.flush(state, this.now());
      await this.save(state);
    });
  }
  exportState() {
    return queue(async () => {
      const state = await this.load();
      await this.flush(state, this.now());
      await this.save(state);
      return structuredClone(state);
    });
  }
  async importState(incoming) {
    await queue(async () => {
      const current = await this.load();
      const raw = incoming && typeof incoming === "object" ? incoming : {};
      if (!raw.accounts || typeof raw.accounts !== "object") return;
      for (const [id, value] of Object.entries(raw.accounts)) {
        const incomingRecord = cleanRecord(value, localDay(this.now()));
        const existing = current.accounts[id];
        if (!existing) {
          current.accounts[id] = incomingRecord;
          continue;
        }
        const chooseIncoming = incomingRecord.today.activeMs > existing.today.activeMs;
        if (chooseIncoming) existing.today = incomingRecord.today;
        for (const [day, bucket] of Object.entries(incomingRecord.history)) {
          const cur = existing.history[day];
          if (!cur || bucket.activeMs > cur.activeMs) existing.history[day] = bucket;
        }
        if (incomingRecord.cooldownUntil && (!existing.cooldownUntil || incomingRecord.cooldownUntil > existing.cooldownUntil)) {
          existing.cooldownUntil = incomingRecord.cooldownUntil;
        }
        existing.pinned ||= incomingRecord.pinned;
        existing.tags = [.../* @__PURE__ */ new Set([...existing.tags, ...incomingRecord.tags])].slice(0, 20);
        reconcileRecord(existing, this.now());
      }
      await this.save(current);
    });
  }
};

// src/background/updater.ts
var PRE_UPDATE_BACKUP_KEY = "cas:preUpdateBackup";
var MIGRATION_VERSION_KEY = "cas:migrations:version";
var UPDATE_INFO_KEY = "cas:updateInfo";
var UPDATE_CHECK_ALARM = "cas:update-check";
var UPDATE_CHECK_PERIOD_MIN = 24 * 60;
var validVersion = (v) => {
  const normalized = v.trim().replace(/^v/i, "").split("-", 1)[0] ?? "";
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(normalized);
  return match ? match.slice(1).map(Number) : null;
};
function compareVersions(a, b) {
  const av = validVersion(a);
  const bv = validVersion(b);
  if (!av || !bv) return 0;
  for (let i = 0; i < 3; i++) {
    if (av[i] !== bv[i]) return (av[i] ?? 0) > (bv[i] ?? 0) ? 1 : -1;
  }
  return 0;
}
async function createPreUpdateBackup(area = chrome.storage.local, previousVersion = chrome.runtime.getManifest().version, now2 = Date.now()) {
  const all = await area.get();
  const data = Object.fromEntries(Object.entries(all).filter(([key]) => key !== PRE_UPDATE_BACKUP_KEY));
  const snapshot2 = { schemaVersion: 1, capturedAt: now2, previousVersion, data };
  await area.set({ [PRE_UPDATE_BACKUP_KEY]: snapshot2 });
  return snapshot2;
}
async function restorePreUpdateBackup(area = chrome.storage.local) {
  const value = (await area.get(PRE_UPDATE_BACKUP_KEY))[PRE_UPDATE_BACKUP_KEY];
  if (!value || value.schemaVersion !== 1 || !value.data || typeof value.data !== "object") return false;
  const current = await area.get();
  const remove = Object.keys(current).filter((key) => key !== PRE_UPDATE_BACKUP_KEY && !(key in value.data));
  if (remove.length) await area.remove(remove);
  await area.set(value.data);
  return true;
}
async function runMigrations(area = chrome.storage.local) {
  const got = await area.get(MIGRATION_VERSION_KEY);
  let version = typeof got[MIGRATION_VERSION_KEY] === "number" ? got[MIGRATION_VERSION_KEY] : 0;
  if (version < 1) {
    const usage2 = (await area.get(USAGE_TRACKER_KEY))[USAGE_TRACKER_KEY];
    if (!usage2 || typeof usage2 !== "object") {
      await area.set({ [USAGE_TRACKER_KEY]: { version: 1, accounts: {}, active: null } });
    }
    version = 1;
    await area.set({ [MIGRATION_VERSION_KEY]: version });
  }
  return version;
}
async function handleInstalled(details, area = chrome.storage.local) {
  if (details.reason === "update") await createPreUpdateBackup(area, details.previousVersion ?? "unknown");
  await runMigrations(area);
}
async function checkLatestRelease(area = chrome.storage.local, currentVersion = chrome.runtime.getManifest().version, fetcher = fetch, now2 = Date.now()) {
  let info;
  try {
    const response = await fetcher("https://api.github.com/repos/TatSatMuaSaoBang/account-switcher-claude/releases/latest", {
      headers: { Accept: "application/vnd.github+json" },
      cache: "no-store"
    });
    if (!response.ok) throw new Error(`GitHub returned HTTP ${response.status}`);
    const release = await response.json();
    const latestVersion = typeof release.tag_name === "string" ? release.tag_name.replace(/^v/i, "") : null;
    if (!latestVersion || !validVersion(latestVersion)) throw new Error("The latest release has no valid version tag.");
    info = {
      checkedAt: now2,
      currentVersion,
      latestVersion,
      releaseUrl: typeof release.html_url === "string" ? release.html_url : null,
      updateAvailable: compareVersions(latestVersion, currentVersion) > 0
    };
  } catch (error) {
    info = {
      checkedAt: now2,
      currentVersion,
      latestVersion: null,
      releaseUrl: null,
      updateAvailable: false,
      error: error instanceof Error ? error.message : String(error)
    };
  }
  await area.set({ [UPDATE_INFO_KEY]: info });
  return info;
}
async function scheduleUpdateCheck() {
  const existing = await chrome.alarms.get(UPDATE_CHECK_ALARM);
  if (!existing) await chrome.alarms.create(UPDATE_CHECK_ALARM, { periodInMinutes: UPDATE_CHECK_PERIOD_MIN });
}

// src/background/router.ts
var REQUEST_TYPES = {
  getState: true,
  switch: true,
  "addAccount:start": true,
  "addAccount:cancel": true,
  "addAccount:resolveMismatch": true,
  "addAccount:dismiss": true,
  "account:update": true,
  "account:remove": true,
  "account:reorder": true,
  "prefs:update": true,
  "private:open": true,
  "private:hello": true,
  "backup:export": true,
  "backup:import": true,
  "usage:getAll": true,
  "usage:cooldown": true,
  "usage:resetWindow": true,
  "usage:setMeta": true,
  "backup:exportFull": true,
  "backup:importFull": true,
  "backup:exportCsv": true,
  "update:check": true,
  "update:restorePreUpdate": true,
  "private:report": true,
  "rescue:get": true,
  "rescue:openAs": true
};
var PAGE_REQUESTS = /* @__PURE__ */ new Set([
  "getState",
  "rescue:get",
  "switch",
  "addAccount:start",
  "rescue:openAs",
  "private:hello",
  "private:report",
  "usage:cooldown",
  "usage:resetWindow"
]);
function fromPage(sender) {
  return sender.tab !== void 0 && !(sender.url ?? "").startsWith(chrome.runtime.getURL(""));
}
function isRequest(msg) {
  if (typeof msg !== "object" || msg === null) return false;
  const type = msg.type;
  return typeof type === "string" && Object.hasOwn(REQUEST_TYPES, type);
}
async function buildUiState(deps) {
  const s = await deps.store.load();
  const accounts = orderedAccounts(s).map(toPublic);
  const all = await deps.usage.all();
  const usage2 = {};
  for (const a of accounts) {
    const snap = all[a.id];
    if (snap) usage2[a.id] = snap;
  }
  const privateId = await deps.privateAccount?.();
  const [activity, activityDigest, serviceHealth2] = await Promise.all([
    deps.tracker.getAllSummaries(),
    deps.tracker.digest(accounts.length),
    deps.serviceHealth.all()
  ]);
  const updateInfo = (await deps.area.get(UPDATE_INFO_KEY))[UPDATE_INFO_KEY];
  const preUpdateBackupAvailable = Boolean((await deps.area.get(PRE_UPDATE_BACKUP_KEY))[PRE_UPDATE_BACKUP_KEY]);
  const lastBackupAccountIds = (await deps.area.get(LAST_BACKUP_ACCOUNT_IDS_KEY))[LAST_BACKUP_ACCOUNT_IDS_KEY];
  const backupNeedsUpdate = Array.isArray(lastBackupAccountIds) && accounts.some((account) => !lastBackupAccountIds.includes(account.id));
  return {
    ...privateId ? { privateId } : {},
    activity,
    activityDigest,
    serviceHealth: serviceHealth2,
    ...updateInfo ? { updateInfo } : {},
    preUpdateBackupAvailable,
    backupNeedsUpdate,
    accounts,
    activeId: s.activeId,
    prefs: s.prefs,
    switchingTo: deps.switcher.switchingTo,
    lastSwitch: deps.lastSwitch(),
    add: await deps.addFlow.state(),
    usage: usage2,
    error: deps.lastError()
  };
}
async function broadcastPush(push2) {
  await chrome.runtime.sendMessage(push2).catch(() => void 0);
  const tabs = await chrome.tabs.query({ url: CLAUDE_TAB_PATTERN });
  await Promise.allSettled(tabs.map((t) => t.id === void 0 ? Promise.resolve() : chrome.tabs.sendMessage(t.id, push2)));
}
async function refreshUsage(deps, maxAgeMs) {
  await deps.switcher.idle();
  if (await deps.addFlow.isWaiting()) return false;
  return deps.usage.refreshActive(maxAgeMs);
}
function createRouter(deps) {
  const ok = (data) => ({ ok: true, data });
  const fail = (error) => ({ ok: false, error });
  const mutate = async (fn) => {
    await fn();
    await deps.broadcast();
    return ok(null);
  };
  const afterSwitch = async (fn) => {
    await deps.privateIdle?.();
    await deps.switcher.idle();
    await fn();
  };
  const cancelPendingAdd = async () => {
    if (await deps.addFlow.isWaiting()) await afterSwitch(() => deps.addFlow.cancel());
  };
  const updateToolbarBadge = async () => {
    const accountId = (await deps.store.load()).activeId;
    const summary = accountId ? await deps.tracker.getSummary(accountId) : null;
    if (summary?.overSoftLimit) {
      await chrome.action.setBadgeText({ text: "!" });
      await chrome.action.setBadgeBackgroundColor({ color: "#e5484d" });
    } else {
      await deps.usage.updateBadge();
    }
  };
  async function route(req, sender) {
    switch (req.type) {
      case "getState": {
        if (!fromPage(sender)) {
          void refreshUsage(deps, USAGE_MAX_AGE_MS).then((fetched) => fetched ? deps.broadcast() : void 0).catch(() => console.warn("Could not refresh usage"));
        }
        return ok(await buildUiState(deps));
      }
      case "switch":
        await deps.privateIdle?.();
        await cancelPendingAdd();
        void deps.switcher.switchTo(req.accountId);
        return ok(null);
      case "addAccount:start":
        return mutate(() => afterSwitch(() => deps.addFlow.start(req.targetAccountId ?? null)));
      case "addAccount:cancel":
        return mutate(() => afterSwitch(() => deps.addFlow.cancel()));
      case "addAccount:resolveMismatch":
        return mutate(() => afterSwitch(() => deps.addFlow.resolveMismatch(req.addAsNew)));
      case "addAccount:dismiss":
        return mutate(() => deps.addFlow.dismiss());
      case "account:update":
        return mutate(async () => {
          if (req.patch.label !== void 0) await deps.store.rename(req.accountId, req.patch.label);
          if (req.patch.note !== void 0) await deps.store.setNote(req.accountId, req.patch.note);
          if (req.patch.color !== void 0) await deps.store.setColor(req.accountId, req.patch.color);
          if (req.patch.avatar !== void 0) await deps.store.setAvatar(req.accountId, req.patch.avatar);
        });
      case "account:remove":
        return mutate(async () => {
          await deps.store.remove(req.accountId);
          await deps.usage.forget(req.accountId);
          await deps.tracker.forget(req.accountId);
          await deps.serviceHealth.clear(req.accountId);
        });
      case "account:reorder":
        return mutate(() => deps.store.reorder(req.order));
      case "prefs:update":
        return mutate(async () => {
          await deps.store.updatePrefs(req.patch);
          await updateToolbarBadge();
        });
      case "private:open":
        await deps.switcher.idle();
        await deps.openPrivate?.(req.accountId);
        return ok(null);
      case "private:hello":
        return ok(sender.tab?.incognito ? await deps.privateTracked?.() ?? false : false);
      case "private:report": {
        if (!sender.tab?.incognito || sender.tab.id === void 0) return fail("Only a private tab can report its login");
        await deps.switcher.idle();
        if (await deps.privateReport?.(sender.tab.id, req.accountId) === "signedOut") {
          deps.setError?.("That account is signed out \u2014 sign in again.");
          await deps.broadcast();
        }
        return ok((req.accountId ? (await deps.store.get(req.accountId))?.color : null) ?? null);
      }
      case "backup:export":
        return ok(await seal(await deps.store.list(), req.passphrase));
      case "backup:import": {
        const added = await deps.store.merge(await unseal(req.data, req.passphrase));
        await deps.broadcast();
        return ok(added);
      }
      case "usage:getAll":
        return ok({ summaries: await deps.tracker.getAllSummaries(), digest: await deps.tracker.digest((await deps.store.list()).length) });
      case "usage:cooldown":
        return mutate(() => deps.tracker.setCooldown(req.accountId, req.durationMs));
      case "usage:resetWindow":
        return mutate(() => deps.tracker.resetWindow(req.accountId));
      case "usage:setMeta":
        return mutate(async () => {
          await deps.tracker.setMeta(req.accountId, req.patch);
          await updateToolbarBadge();
        });
      case "backup:exportFull": {
        const data = await createFullBackup(deps.store, deps.area, deps.tracker, req.passphrase);
        await deps.broadcast();
        return ok(data);
      }
      case "backup:importFull": {
        const result = await restoreFullBackup(deps.store, deps.area, deps.tracker, req.data, req.passphrase);
        await deps.broadcast();
        return ok(result);
      }
      case "backup:exportCsv":
        return ok(await downloadTextFile(await buildUsageCsv(deps.tracker), "claude-usage.csv", "text/csv;charset=utf-8"));
      case "update:check": {
        const info = await checkLatestRelease(deps.area);
        await deps.broadcast();
        return ok(info);
      }
      case "update:restorePreUpdate": {
        const restored = await restorePreUpdateBackup(deps.area);
        await deps.broadcast();
        return ok(restored);
      }
      case "rescue:get": {
        const tabId = sender.tab?.id;
        return ok(tabId === void 0 ? null : await deps.rescue.info(tabId) ?? await deps.rescue.remembered(sender.url ?? ""));
      }
      case "rescue:openAs":
        if (parseResourceUrl(sender.url ?? "")?.key !== req.resourceKey) return fail("Nothing to open on this tab");
        await deps.privateIdle?.();
        await cancelPendingAdd();
        void openAs(deps.store, (id) => deps.switcher.switchTo(id), req.resourceKey, req.accountId).catch(
          () => console.warn("Open as failed")
        );
        return ok(null);
      default:
        return fail(`Unknown request ${req.type}`);
    }
  }
  return async function handle3(req, sender) {
    if (fromPage(sender) && !PAGE_REQUESTS.has(req.type)) return fail("Not available from a claude.ai page");
    try {
      return await route(req, sender);
    } catch (e) {
      return fail(e instanceof Error ? e.message : String(e));
    }
  };
}

// src/background/serviceHealth.ts
var KEY3 = "cas:service-health:v1";
function header(headers, name) {
  return headers?.find((h) => h.name?.toLowerCase() === name.toLowerCase())?.value;
}
function parseRetryAfter(value, nowMs) {
  if (!value) return null;
  const seconds = Number(value.trim());
  if (Number.isFinite(seconds) && seconds >= 0) return nowMs + Math.min(seconds, 24 * 60 * 60) * 1e3;
  const date = Date.parse(value);
  return Number.isFinite(date) && date > nowMs ? Math.min(date, nowMs + 24 * 60 * 6e4) : null;
}
var ServiceHealthTracker = class {
  constructor(area = chrome.storage.local, now2 = Date.now) {
    this.area = area;
    this.now = now2;
  }
  area;
  now;
  async all() {
    const raw = (await this.area.get(KEY3))[KEY3];
    if (!raw || typeof raw !== "object") return {};
    const state = raw;
    const now2 = this.now();
    for (const [id, item] of Object.entries(state)) {
      if (!item || !Number.isFinite(item.lastAt) || now2 - item.lastAt > 7 * 864e5) delete state[id];
      else if (item.retryAfter !== null && (!Number.isFinite(item.retryAfter) || item.retryAfter <= now2)) item.retryAfter = null;
    }
    return state;
  }
  async record(accountId, status, headers) {
    const state = await this.all();
    const now2 = this.now();
    const challenge = status === 403 && (header(headers, "cf-mitigated") === "challenge" || header(headers, "server")?.toLowerCase().includes("cloudflare") === true);
    const retryAfter = status === 429 ? parseRetryAfter(header(headers, "retry-after"), now2) : null;
    state[accountId] = {
      accountId,
      lastStatus: status,
      lastAt: now2,
      retryAfter,
      challenge,
      detail: status === 429 ? retryAfter ? "Server requested a cooldown until the indicated time." : "Rate limit reported by the server." : challenge ? "A browser security challenge was returned. Complete it in the affected tab." : `HTTP ${status}`
    };
    await this.area.set({ [KEY3]: state });
  }
  async clear(accountId) {
    const state = await this.all();
    delete state[accountId];
    await this.area.set({ [KEY3]: state });
  }
};

// src/background/index.ts
var store = new AccountStore(chrome.storage.local);
var now = () => Date.now();
var tracker = new UsageTracker(chrome.storage.local, now);
var reloadWithDefaultUrl = async () => {
  const reloaded = await reloadClaudeTabs();
  const activeId = (await store.load()).activeId;
  const defaultUrl = activeId ? (await tracker.getSummary(activeId))?.defaultUrl : void 0;
  if (defaultUrl) {
    const [activeTab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    if (activeTab?.id !== void 0 && activeTab.url?.startsWith("https://claude.ai/")) {
      await chrome.tabs.update(activeTab.id, { url: defaultUrl });
    }
  }
  return reloaded;
};
var serviceHealth = new ServiceHealthTracker(chrome.storage.local, now);
var lastSwitch = null;
var lastError = null;
var switchDeps = {
  jar: cookieJar_exports,
  store,
  api: { whoAmI: (org) => whoAmI({ preferredOrgUuid: org ?? null }) },
  tabs: { reloadClaudeTabs: reloadWithDefaultUrl },
  now
};
var usage = new UsageService({
  store,
  area: chrome.storage.local,
  fetchUsage: (org) => fetchUsageJson(org),
  now,
  setBadge: async (text, color) => {
    await chrome.action.setBadgeText({ text });
    if (color) await chrome.action.setBadgeBackgroundColor({ color });
  }
});
var pushState = () => void broadcast().catch(() => console.warn("Could not send the latest state"));
var refreshUsageAndBroadcast = () => void refreshUsage(routerDeps, 0).then(() => restoreBadge()).catch(() => console.warn("Could not refresh usage")).then(() => broadcast()).catch(() => console.warn("Could not send the latest state"));
var switcher = new Switcher(switchDeps, (switchingTo, result) => {
  if (switchingTo !== null) {
    lastError = null;
    void tracker.setActive(null, null).catch(() => void 0);
  }
  if (result?.status === "switched") {
    lastSwitch = { accountId: result.accountId, reloadedTabs: result.reloadedTabs, at: now() };
    void tracker.recordSwitch(result.accountId).catch(() => console.warn("Could not record account switch"));
    void refreshForegroundActivity().catch(() => void 0);
    refreshUsageAndBroadcast();
    return;
  }
  if (result?.status === "signedOut") lastError = "That account is signed out \u2014 sign in again.";
  if (result?.status === "error") lastError = result.message;
  void refreshForegroundActivity().catch(() => void 0);
  pushState();
});
var addFlow = new AddAccountFlow(
  {
    ...switchDeps,
    session: chrome.storage.session,
    openLoginTab: async (url) => (await chrome.tabs.create({ url, active: true })).id ?? null,
    closeTab: (id) => chrome.tabs.remove(id)
  },
  (s) => {
    if (s.phase !== "idle") void tracker.setActive(null, null).catch(() => void 0);
    else void refreshForegroundActivity().catch(() => void 0);
    if (s.phase === "saved") {
      lastError = null;
      refreshUsageAndBroadcast();
    } else pushState();
  }
);
var rescue = new RescueTracker(store);
var routerDeps = {
  store,
  switcher,
  addFlow,
  rescue,
  usage,
  tracker,
  serviceHealth,
  area: chrome.storage.local,
  broadcast,
  openPrivate: (id) => openPrivate(switchDeps, id),
  privateIdle,
  privateAccount: privateAccountId,
  privateTracked,
  privateReport: (tabId, accountId) => privateReport(switchDeps, tabId, accountId),
  setError: (message2) => lastError = message2,
  lastSwitch: () => lastSwitch,
  lastError: () => lastError
};
var handle2 = createRouter(routerDeps);
async function broadcast() {
  void refreshBubbles().catch(() => void 0);
  await broadcastPush({ type: "state", state: await buildUiState(routerDeps) });
}
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!isRequest(msg)) return false;
  void handle2(msg, sender).then(sendResponse).catch(() => sendResponse({ ok: false, error: "The extension could not handle that request" }));
  return true;
});
installBubble();
chrome.cookies.onChanged.addListener((info) => {
  void addFlow.onCookieChanged(info).catch(() => console.warn("Could not check the new claude.ai login"));
  void onPrivateCookieChanged(info).catch(() => console.warn("Could not check the private login"));
});
chrome.windows.onRemoved.addListener(() => {
  void onWindowRemoved().catch(() => console.warn("Could not check the private windows"));
});
var isClaudeUrl = (value) => {
  if (!value) return false;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && (url.hostname === "claude.ai" || url.hostname.endsWith(".claude.ai"));
  } catch {
    return false;
  }
};
var SEEN_TABS_KEY = "cas:usage:seenTabs";
async function setFocusedTab(tabId) {
  if (tabId === void 0) {
    await tracker.setActive(null, null);
    return;
  }
  const tab = await chrome.tabs.get(tabId).catch(() => void 0);
  if (!tab || tab.incognito || !isClaudeUrl(tab.url)) {
    await tracker.setActive(null, null);
    return;
  }
  if (switcher.switchingTo !== null || await addFlow.isWaiting()) {
    await tracker.setActive(null, null);
    return;
  }
  const window = await chrome.windows.get(tab.windowId).catch(() => void 0);
  if (!window?.focused) {
    await tracker.setActive(null, null);
    return;
  }
  const state = await store.load();
  if (!state.activeId) {
    await tracker.setActive(null, null);
    return;
  }
  const seen2 = (await chrome.storage.session.get(SEEN_TABS_KEY))[SEEN_TABS_KEY];
  const keys = Array.isArray(seen2) ? seen2.filter((x) => typeof x === "string") : [];
  const seenKey = `${localDay(now())}:${state.activeId}:${tabId}`;
  if (!keys.includes(seenKey)) {
    keys.push(seenKey);
    await chrome.storage.session.set({ [SEEN_TABS_KEY]: keys.slice(-1e3) });
    await tracker.recordOpen(state.activeId);
  }
  await tracker.setActive(state.activeId, tabId);
}
async function refreshForegroundActivity() {
  const tabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  await setFocusedTab(tabs[0]?.id);
}
chrome.tabs.onActivated.addListener((info) => {
  void setFocusedTab(info.tabId).catch(() => console.warn("Could not update active Claude dwell timer"));
});
chrome.windows.onFocusChanged.addListener((windowId) => {
  if (windowId === chrome.windows.WINDOW_ID_NONE) {
    void tracker.setActive(null, null).catch(() => void 0);
    return;
  }
  void chrome.tabs.query({ active: true, windowId }).then((tabs) => setFocusedTab(tabs[0]?.id)).catch(() => console.warn("Could not inspect the focused browser window"));
});
chrome.tabs.onUpdated.addListener((tabId, change2, tab) => {
  rescue.onTabUpdated(tabId, change2);
  if (change2.status === "complete" && tab.active) {
    void setFocusedTab(tabId).catch(() => console.warn("Could not resume Claude dwell timer"));
  }
});
chrome.tabs.onRemoved.addListener((tabId) => {
  rescue.onTabRemoved(tabId);
  void tracker.clearActiveTab(tabId).catch(() => console.warn("Could not stop the closed tab activity timer"));
  void chrome.storage.session.get(SEEN_TABS_KEY).then(async (got) => {
    const keys = Array.isArray(got[SEEN_TABS_KEY]) ? got[SEEN_TABS_KEY].filter((key) => typeof key === "string" && !key.endsWith(`:${tabId}`)) : [];
    await chrome.storage.session.set({ [SEEN_TABS_KEY]: keys });
  }).catch(() => void 0);
});
chrome.webRequest.onBeforeRequest.addListener(
  (details) => {
    if (details.method !== "POST" || !details.url.includes("/completion") || details.tabId < 0) return;
    void chrome.tabs.get(details.tabId).then(async (tab) => {
      if (tab.incognito || !isClaudeUrl(tab.url) || switcher.switchingTo !== null || await addFlow.isWaiting()) return;
      const activeId = (await store.load()).activeId;
      if (activeId) await tracker.recordRequest(activeId);
    }).catch(() => void 0);
  },
  { urls: [CLAUDE_API_PATTERN], types: ["xmlhttprequest"] }
);
chrome.webRequest.onCompleted.addListener(
  (details) => {
    void (async () => {
      if ((details.statusCode === 429 || details.statusCode === 403) && details.tabId >= 0) {
        const tab = await chrome.tabs.get(details.tabId).catch(() => void 0);
        if (tab && !tab.incognito && isClaudeUrl(tab.url)) {
          const accountId = (await store.load()).activeId;
          if (accountId) {
            await serviceHealth.record(accountId, details.statusCode, details.responseHeaders);
            await broadcast();
          }
        }
      }
    })().catch(() => console.warn("Could not record server health response"));
    void rescue.onApiCompleted(details, async (tabId) => (await chrome.tabs.get(tabId).catch(() => void 0))?.url).then(async (tabId) => {
      if (tabId === null) return;
      const info = await rescue.info(tabId);
      if (!info) return;
      const push2 = { type: "rescue:show", rescue: info };
      await chrome.tabs.sendMessage(tabId, push2).catch(() => void 0);
    }).catch(() => console.warn("Could not check a claude.ai link"));
  },
  { urls: [CLAUDE_API_PATTERN], types: ["xmlhttprequest"] },
  ["responseHeaders"]
);
void chrome.alarms.get(USAGE_ALARM).then((alarm) => alarm ? void 0 : chrome.alarms.create(USAGE_ALARM, { periodInMinutes: USAGE_PERIOD_MIN })).catch(() => console.warn("Could not schedule the usage refresh"));
void chrome.alarms.get(USAGE_TICK_ALARM).then((alarm) => alarm ? void 0 : chrome.alarms.create(USAGE_TICK_ALARM, { periodInMinutes: USAGE_TICK_PERIOD_MIN })).catch(() => console.warn("Could not schedule the activity heartbeat"));
void scheduleUpdateCheck().catch(() => console.warn("Could not schedule release checks"));
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === USAGE_ALARM) {
    void refreshUsage(routerDeps, 0).then((fetched) => fetched ? broadcast() : void 0).catch(() => console.warn("Could not refresh usage"));
  } else if (alarm.name === USAGE_TICK_ALARM) {
    void tracker.reconcileAll().then(restoreBadge).then(broadcast).catch(() => console.warn("Could not update daily activity"));
  } else if (alarm.name === UPDATE_CHECK_ALARM) {
    void checkLatestRelease(chrome.storage.local).then(broadcast).catch(() => console.warn("Could not check release"));
  }
});
var restoreBadge = async () => {
  const accountId = (await store.load()).activeId;
  const summary = accountId ? await tracker.getSummary(accountId) : null;
  if (summary?.overSoftLimit) {
    await chrome.action.setBadgeText({ text: "!" });
    await chrome.action.setBadgeBackgroundColor({ color: "#e5484d" });
  } else {
    await usage.updateBadge();
  }
};
chrome.runtime.onStartup.addListener(() => {
  void restoreBadge().catch(() => console.warn("Could not restore the badge on startup"));
  void tracker.reconcileAll().catch(() => void 0);
  void refreshForegroundActivity().catch(() => void 0);
});
chrome.runtime.onInstalled.addListener((details = { reason: "install" }) => {
  void restoreBadge().catch(() => console.warn("Could not restore the badge after install"));
  void handleInstalled(details).then(broadcast).catch(() => console.warn("Could not finish extension migrations"));
  void refreshForegroundActivity().catch(() => void 0);
});
