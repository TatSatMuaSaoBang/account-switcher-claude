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

// src/shared/types.ts
var ACCOUNT_COLORS = ["#c96442", "#7d8b4e", "#5b7aa6", "#8e5a8a", "#b0893e", "#4f8f87"];

// src/background/serial.ts
function createSerialQueue() {
  let chain = Promise.resolve();
  return (fn) => {
    const run = chain.then(fn);
    chain = run.catch(() => void 0);
    return run;
  };
}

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
var KEY = "cas:private-tabs";
var CLAUDE_PATTERN = `${CLAUDE_ORIGIN}/*`;
var CLAUDE_SUBDOMAIN_PATTERN = CLAUDE_HOST === "localhost" ? null : `${new URL(CLAUDE_ORIGIN).protocol}//*.${CLAUDE_HOST}/*`;
var FETCH_PATTERNS = [CLAUDE_PATTERN, ...CLAUDE_SUBDOMAIN_PATTERN ? [CLAUDE_SUBDOMAIN_PATTERN] : []].flatMap((urlPattern) => [
  { urlPattern, requestStage: "Request" },
  { urlPattern, requestStage: "Response" }
]);
var cloneCookies = (cookies) => cookies.map((c) => ({ ...c }));
var sessionValue = (cookies) => cookies.find((c) => c.name === SESSION_COOKIE)?.value;
function isClaudeHost(host) {
  const normalized = host.replace(/^\./, "").toLowerCase();
  return normalized === CLAUDE_HOST || normalized.endsWith("." + CLAUDE_HOST);
}
function cookieKey(c) {
  return [c.name, c.domain.replace(/^\./, "").toLowerCase(), c.path || "/"].join("|");
}
function defaultCookiePath(pathname) {
  if (!pathname || pathname[0] !== "/" || pathname === "/") return "/";
  const last = pathname.lastIndexOf("/");
  return last <= 0 ? "/" : pathname.slice(0, last);
}
function parseSetCookie(raw, responseUrl, nowMs) {
  let url;
  try {
    url = new URL(responseUrl);
  } catch {
    return null;
  }
  const baseOrigin = new URL(CLAUDE_ORIGIN);
  if (url.protocol !== baseOrigin.protocol || !isClaudeHost(url.hostname) || baseOrigin.port && url.port !== baseOrigin.port) return null;
  const parts = raw.split(";");
  const first = (parts.shift() ?? "").trim();
  const equals = first.indexOf("=");
  if (equals <= 0) return null;
  const name = first.slice(0, equals).trim();
  const value = first.slice(equals + 1).trim();
  if (!name || PRESERVED_COOKIES.has(name)) return null;
  let domain = url.hostname;
  let hostOnly = true;
  let path = defaultCookiePath(url.pathname);
  let secure = false;
  let httpOnly = false;
  let sameSite = "unspecified";
  let expirationDate;
  let maxAge;
  for (const rawAttr of parts) {
    const attr = rawAttr.trim();
    if (!attr) continue;
    const index = attr.indexOf("=");
    const key = (index < 0 ? attr : attr.slice(0, index)).trim().toLowerCase();
    const val = index < 0 ? "" : attr.slice(index + 1).trim();
    if (key === "domain" && val) {
      const candidate = val.replace(/^\./, "").toLowerCase();
      if (!isClaudeHost(candidate) || !(url.hostname === candidate || url.hostname.endsWith("." + candidate))) return null;
      domain = "." + candidate;
      hostOnly = false;
    } else if (key === "path" && val.startsWith("/")) {
      path = val;
    } else if (key === "secure") {
      secure = true;
    } else if (key === "httponly") {
      httpOnly = true;
    } else if (key === "samesite") {
      const normalized = val.toLowerCase();
      if (normalized === "strict") sameSite = "strict";
      else if (normalized === "lax") sameSite = "lax";
      else if (normalized === "none") sameSite = "no_restriction";
    } else if (key === "max-age" && val) {
      const n = Number(val);
      if (Number.isFinite(n)) maxAge = n;
    } else if (key === "expires" && val) {
      const parsed2 = Date.parse(val);
      if (!Number.isNaN(parsed2)) expirationDate = parsed2 / 1e3;
    }
  }
  if (maxAge !== void 0) expirationDate = nowMs / 1e3 + maxAge;
  const remove = maxAge !== void 0 && maxAge <= 0 || expirationDate !== void 0 && expirationDate * 1e3 <= nowMs;
  const cookie = {
    name,
    value,
    domain,
    path,
    secure,
    httpOnly,
    sameSite,
    hostOnly,
    ...expirationDate !== void 0 && maxAge !== void 0 && maxAge > 0 ? { expirationDate } : expirationDate !== void 0 && maxAge === void 0 ? { expirationDate } : {}
  };
  return { cookie, remove };
}
function applyCookie(cookies, parsed2) {
  const key = cookieKey(parsed2.cookie);
  const next = cookies.filter((c) => cookieKey(c) !== key);
  if (!parsed2.remove) next.push(parsed2.cookie);
  return next;
}
function matchesCookie(c, url, nowMs) {
  if (c.expirationDate !== void 0 && c.expirationDate * 1e3 <= nowMs) return false;
  const domain = c.domain.replace(/^\./, "").toLowerCase();
  const host = url.hostname.toLowerCase();
  const domainMatches = c.hostOnly ? host === domain : host === domain || host.endsWith("." + domain);
  if (!domainMatches) return false;
  if (c.secure && url.protocol !== "https:") return false;
  const path = c.path || "/";
  if (url.pathname !== path && !url.pathname.startsWith(path.endsWith("/") ? path : path + "/")) return false;
  return true;
}
function pageCookieValues(cookies) {
  return cookies.filter((cookie) => !cookie.httpOnly && !PRESERVED_COOKIES.has(cookie.name)).map((cookie) => ({ ...cookie }));
}
function buildPreScript(accountId, cookies) {
  const prefix = JSON.stringify("__cas_" + accountId + "__:");
  const cookieValues = JSON.stringify(pageCookieValues(cookies));
  const httpOnlyNames = JSON.stringify([...new Set(cookies.filter((cookie) => cookie.httpOnly).map((cookie) => cookie.name))]);
  return [
    "(() => {",
    "  const PREFIX = " + prefix + ";",
    "  const HTTP_ONLY_NAMES = new Set(" + httpOnlyNames + ");",
    "  const cookieKey = (c) => c.name + '|' + c.domain + '|' + c.path;",
    "  let virtualCookies = new Map((" + cookieValues + ").map((c) => [cookieKey(c), c]));",
    "  const patchStorage = (storage) => {",
    "    try {",
    "      const get = storage.getItem.bind(storage);",
    "      const set = storage.setItem.bind(storage);",
    "      const remove = storage.removeItem.bind(storage);",
    "      const keyNative = storage.key.bind(storage);",
    "      const lengthDescriptor = Object.getOwnPropertyDescriptor(Storage.prototype, 'length');",
    "      const nativeLength = () => lengthDescriptor?.get ? lengthDescriptor.get.call(storage) : 0;",
    "      const ownKeys = () => { const out=[]; for(let i=0,n=nativeLength();i<n;i++){ const k=keyNative(i); if(k && k.startsWith(PREFIX)) out.push(k); } return out; };",
    "      Object.defineProperties(storage, {",
    "        getItem: { configurable:true, value:(k)=>get(PREFIX + String(k)) },",
    "        setItem: { configurable:true, value:(k,v)=>set(PREFIX + String(k), String(v)) },",
    "        removeItem: { configurable:true, value:(k)=>remove(PREFIX + String(k)) },",
    "        clear: { configurable:true, value:()=>ownKeys().forEach((k)=>remove(k)) },",
    "        key: { configurable:true, value:(i)=>ownKeys()[i]?.slice(PREFIX.length) ?? null },",
    "        length: { configurable:true, get:()=>ownKeys().length }",
    "      });",
    "    } catch {}",
    "  };",
    "  try { patchStorage(window.localStorage); patchStorage(window.sessionStorage); } catch {}",
    "  try { const sw=navigator.serviceWorker; if(sw) Object.defineProperty(Object.getPrototypeOf(sw), 'register', {configurable:true,value:()=>Promise.reject(new DOMException('Service workers are disabled in isolated Claude tabs','SecurityError'))}); } catch {}",
    "  try {",
    "    const idb = window.indexedDB;",
    "    const open = idb.open.bind(idb);",
    "    const del = idb.deleteDatabase.bind(idb);",
    "    Object.defineProperty(idb, 'open', { configurable:true, value:(name,...args)=>open(PREFIX + String(name), ...args) });",
    "    Object.defineProperty(idb, 'deleteDatabase', { configurable:true, value:(name,...args)=>del(PREFIX + String(name), ...args) });",
    "    if (idb.databases) { const databases=idb.databases.bind(idb); Object.defineProperty(idb,'databases',{configurable:true,value:async()=> (await databases()).filter(d=>d.name?.startsWith(PREFIX)).map(d=>({...d,name:d.name.slice(PREFIX.length)}))}); }",
    "  } catch {}",
    "  try {",
    "    const cacheStorage = window.caches;",
    "    const open = cacheStorage.open.bind(cacheStorage), del = cacheStorage.delete.bind(cacheStorage), has = cacheStorage.has.bind(cacheStorage), keys = cacheStorage.keys.bind(cacheStorage);",
    "    Object.defineProperties(cacheStorage, {",
    "      open: { configurable:true, value:(name)=>open(PREFIX + String(name)) },",
    "      delete: { configurable:true, value:(name)=>del(PREFIX + String(name)) },",
    "      has: { configurable:true, value:(name)=>has(PREFIX + String(name)) },",
    "      keys: { configurable:true, value:async()=> (await keys()).filter(k=>k.startsWith(PREFIX)).map(k=>k.slice(PREFIX.length)) },",
    "      match: { configurable:true, value:async(request, options)=> { const names=await keys(); for(const name of names){ if(name.startsWith(PREFIX)){ const hit=await (await open(name)).match(request,options); if(hit) return hit; } } return undefined; } }",
    "    });",
    "  } catch {}",
    "  try {",
    "    const NativeChannel = window.BroadcastChannel;",
    "    if (NativeChannel) window.BroadcastChannel = class extends NativeChannel { constructor(name){ super(PREFIX + String(name)); } };",
    "  } catch {}",
    "  try {",
    "    const NativeSharedWorker = window.SharedWorker;",
    "    if (NativeSharedWorker) window.SharedWorker = class extends NativeSharedWorker { constructor(url, options={}) { const opts=typeof options==='string'?{name:options}:{...options}; opts.name=PREFIX+String(opts.name??''); super(url,opts); } };",
    "  } catch {}",
    "  try { const locks=navigator.locks; if(locks){ const request=locks.request.bind(locks); Object.defineProperty(locks,'request',{configurable:true,value:(name,...args)=>request(PREFIX+String(name),...args)}); } } catch {}",
    "  const cookieDomainMatches = (cookie) => { const host=location.hostname.toLowerCase(), rawDomain=String(cookie.domain||host), domain=(rawDomain.startsWith('.')?rawDomain.slice(1):rawDomain).toLowerCase(); return cookie.hostOnly ? host===domain : host===domain || host.endsWith('.'+domain); };",
    "  const cookiePathMatches = (cookie) => { const path=String(cookie.path||'/'), current=location.pathname||'/'; return current===path || current.startsWith(path.endsWith('/')?path:path+'/'); };",
    "  const visibleCookies = () => [...virtualCookies.values()].filter(c=>cookieDomainMatches(c)&&cookiePathMatches(c)&&(!c.secure||location.protocol==='https:')&&(!c.expirationDate||c.expirationDate*1000>Date.now())).sort((a,b)=>b.path.length-a.path.length);",
    "  try {",
    "    Object.defineProperty(Document.prototype, 'cookie', {",
    "      configurable:true,",
    "      get:()=>visibleCookies().map(c=>c.name+'='+c.value).join('; '),",
    "      set:(raw)=>{",
    "        const text=String(raw); const pieces=text.split(';'); const first=(pieces.shift()||'').trim(); const eq=first.indexOf('='); if(eq<=0) return;",
    "        const name=first.slice(0,eq).trim(); const value=first.slice(eq+1).trim(); if(!name||HTTP_ONLY_NAMES.has(name)) return;",
    "        const attrs=pieces.map(x=>x.trim()); const currentPath=location.pathname||'/'; const lastSlash=currentPath.lastIndexOf('/'); const defaultPath=lastSlash<=0?'/':currentPath.slice(0,lastSlash); const parsed={name,value,domain:location.hostname,hostOnly:true,path:defaultPath,secure:false,httpOnly:false,sameSite:'unspecified'};",
    "        let expires; let maxAge;",
    "        for(const attr of attrs){ const i=attr.indexOf('='); const key=(i<0?attr:attr.slice(0,i)).trim().toLowerCase(); const val=i<0?'':attr.slice(i+1).trim(); if(key==='domain'&&val){ const d=val.replace(/^\\./,'').toLowerCase(); if(!(location.hostname===d||location.hostname.endsWith('.'+d))) return; parsed.domain='.'+d; parsed.hostOnly=false; } else if(key==='path'&&val.startsWith('/')) parsed.path=val; else if(key==='secure') parsed.secure=true; else if(key==='max-age'&&val) maxAge=Number(val); else if(key==='expires'&&val) expires=Date.parse(val)/1000; else if(key==='samesite') parsed.sameSite=val.toLowerCase(); }",
    "        if(maxAge!==undefined) expires=Date.now()/1000+maxAge;",
    "        const key=cookieKey(parsed); if(maxAge!==undefined&&maxAge<=0 || expires!==undefined&&expires*1000<=Date.now()) virtualCookies.delete(key); else { if(expires!==undefined) parsed.expirationDate=expires; virtualCookies.set(key,parsed); }",
    "        document.dispatchEvent(new CustomEvent('cas:cookie:set',{detail:{raw:text}}));",
    "      }",
    "    });",
    "    document.addEventListener('cas:cookie:replace',(event)=>{ const next=Array.isArray(event.detail)?event.detail:[]; virtualCookies=new Map(next.map(c=>[cookieKey(c),c])); });",
    "    Object.defineProperty(window, '__casGetCookieOverrides', { configurable:true, value:()=>visibleCookies().map(c=>({...c})) });",
    "  } catch {}",
    "})();"
  ].join("\n");
}
var PrivateTabManager = class {
  constructor(deps) {
    this.deps = deps;
  }
  deps;
  queue = createSerialQueue();
  map = {};
  hydrated = false;
  listenersReady = false;
  /** Values Chrome is about to put in the shared Incognito jar, waiting to be removed. */
  leaked = /* @__PURE__ */ new Map();
  /** Request URL by tab and network id: the event that carries Set-Cookie does not include it. */
  urls = /* @__PURE__ */ new Map();
  async load() {
    if (!this.hydrated) {
      const saved = await chrome.storage.local.get(KEY);
      this.map = saved[KEY] ?? {};
      this.hydrated = true;
    }
    return this.map;
  }
  async persist() {
    await chrome.storage.local.set({ [KEY]: this.map });
  }
  ensureListeners() {
    if (this.listenersReady) return;
    this.listenersReady = true;
    chrome.debugger.onEvent.addListener((source, method, params) => {
      const target = source;
      if (target.tabId === void 0) return;
      if (method === "Target.attachedToTarget") {
        const p = params;
        if (!p.sessionId) return;
        const child = { tabId: target.tabId, sessionId: p.sessionId };
        void this.load().then(async (map) => {
          const container = map[String(target.tabId)];
          if (!container) return;
          await this.installTarget(child, container, p.targetInfo?.type ?? "iframe");
        }).catch(() => this.failClosed(target.tabId));
        return;
      }
      if (method === "Fetch.requestPaused") {
        const paused = params;
        if (paused.networkId) this.urls.set(`${target.tabId}:${paused.networkId}`, paused.request.url);
        void this.handlePaused(target, paused).catch(() => this.failClosed(target.tabId));
        return;
      }
      if (method === "Network.responseReceivedExtraInfo") {
        const p = params;
        const url = this.urls.get(`${target.tabId}:${p.requestId}`);
        const raw = Object.entries(p.headers ?? {}).find(([name]) => name.toLowerCase() === "set-cookie")?.[1];
        if (url && raw) void this.absorb(target.tabId, url, raw.split("\n")).catch(() => this.failClosed(target.tabId));
      }
    });
    chrome.debugger.onDetach.addListener((source, reason) => {
      const tabId = source.tabId;
      if (tabId === void 0) return;
      void this.remove(tabId).then(async () => {
        if (reason !== "target_closed") await chrome.tabs.remove(tabId).catch(() => void 0);
      });
    });
    chrome.tabs.onRemoved.addListener((tabId) => {
      void this.remove(tabId);
    });
  }
  async storeIdForTab(tabId) {
    const stores = await chrome.cookies.getAllCookieStores();
    const store2 = stores.find((s) => s.tabIds.includes(tabId));
    if (!store2) throw new Error("Chrome did not expose the Incognito cookie store for this tab.");
    return store2.id;
  }
  async installTarget(target, container, targetType) {
    if (targetType === "page" || targetType === "iframe") {
      await chrome.debugger.sendCommand(target, "Page.enable");
      const source = buildPreScript(container.accountId, container.cookies);
      await chrome.debugger.sendCommand(target, "Page.addScriptToEvaluateOnNewDocument", { source });
      await chrome.debugger.sendCommand(target, "Runtime.evaluate", { expression: source, returnByValue: true });
    }
    await chrome.debugger.sendCommand(target, "Network.enable");
    await chrome.debugger.sendCommand(target, "Network.setBypassServiceWorker", { bypass: true });
    await chrome.debugger.sendCommand(target, "Fetch.enable", { patterns: FETCH_PATTERNS });
    if (targetType === "page" || targetType === "iframe") {
      await chrome.debugger.sendCommand(target, "Target.setAutoAttach", {
        autoAttach: true,
        waitForDebuggerOnStart: false,
        flatten: true,
        filter: [
          { type: "iframe", exclude: false },
          { type: "worker", exclude: false },
          { type: "shared_worker", exclude: false },
          { type: "other", exclude: true }
        ]
      });
    }
  }
  async attach(tabId, container) {
    const target = { tabId };
    const knownTargets = await chrome.debugger.getTargets();
    const alreadyAttached = knownTargets.some((item) => item.tabId === tabId && item.attached);
    if (alreadyAttached) {
      await chrome.debugger.sendCommand(target, "Page.enable");
    } else {
      await chrome.debugger.attach(target, "1.3");
    }
    try {
      await this.installTarget(target, container, "page");
      await this.syncPageCookies(target, container);
    } catch (error) {
      if (!alreadyAttached) await chrome.debugger.detach(target).catch(() => void 0);
      throw error;
    }
  }
  async cookiesForRequest(container, requestUrl, accountCookies = container.cookies) {
    const url = new URL(requestUrl);
    const now2 = this.deps.now();
    const jar = accountCookies.filter(
      (cookie) => !PRESERVED_COOKIES.has(cookie.name) && matchesCookie(cookie, url, now2)
    );
    const cloudflare = await chrome.cookies.getAll({ domain: CLAUDE_HOST, storeId: container.storeId });
    for (const cookie of cloudflare) {
      if (!PRESERVED_COOKIES.has(cookie.name)) continue;
      const stored = {
        name: cookie.name,
        value: cookie.value,
        domain: cookie.domain,
        path: cookie.path,
        secure: cookie.secure,
        httpOnly: cookie.httpOnly,
        sameSite: String(cookie.sameSite ?? "unspecified"),
        hostOnly: cookie.hostOnly,
        ...cookie.expirationDate !== void 0 ? { expirationDate: cookie.expirationDate } : {}
      };
      if (matchesCookie(stored, url, now2)) jar.push(stored);
    }
    jar.sort((a, b) => b.path.length - a.path.length);
    return jar.map((cookie) => cookie.name + "=" + cookie.value).join("; ");
  }
  async syncPageCookies(target, container) {
    const values = JSON.stringify(pageCookieValues(container.cookies));
    const expression = "document.dispatchEvent(new CustomEvent('cas:cookie:replace',{detail:" + values + "}));";
    void chrome.debugger.sendCommand(target, "Runtime.evaluate", { expression, returnByValue: true }).catch(() => void 0);
  }
  async handlePaused(target, paused) {
    const requestId = paused.requestId;
    await this.queue(async () => {
      const map = await this.load();
      const container = map[String(target.tabId)];
      if (!container) {
        await chrome.debugger.sendCommand(target, "Fetch.failRequest", { requestId, errorReason: "BlockedByClient" }).catch(() => void 0);
        return;
      }
      const isResponse = paused.responseStatusCode !== void 0 || paused.responseErrorReason !== void 0;
      if (!isResponse) {
        const cookieHeader = await this.cookiesForRequest(container, paused.request.url, cloneCookies(container.cookies));
        const headers = Object.entries(paused.request.headers ?? {}).filter(([name]) => name.toLowerCase() !== "cookie").map(([name, value]) => ({ name, value }));
        if (cookieHeader) headers.push({ name: "Cookie", value: cookieHeader });
        try {
          await chrome.debugger.sendCommand(target, "Fetch.continueRequest", { requestId, headers });
        } catch {
          await chrome.debugger.sendCommand(target, "Fetch.failRequest", { requestId, errorReason: "BlockedByClient" }).catch(() => void 0);
        }
        return;
      }
      try {
        await chrome.debugger.sendCommand(target, "Fetch.continueResponse", { requestId });
      } catch {
        await chrome.debugger.sendCommand(target, "Fetch.failRequest", { requestId, errorReason: "BlockedByClient" }).catch(() => void 0);
        return;
      }
      await this.scrub(container.storeId);
    });
  }
  /** Cookies claude.ai set on one tab go to every tab of that account. Tabs of one account share one login. */
  async absorb(tabId, url, lines) {
    await this.queue(async () => {
      const map = await this.load();
      const container = map[String(tabId)];
      if (!container) return;
      const parsed2 = lines.map((line) => parseSetCookie(line, url, this.deps.now())).filter((c) => c !== null);
      if (parsed2.length === 0) return;
      const siblings = Object.values(map).filter((other) => other.accountId === container.accountId);
      for (const other of siblings) {
        for (const cookie of parsed2) other.cookies = applyCookie(other.cookies, cookie);
      }
      for (const { cookie, remove } of parsed2) {
        if (!remove) this.leaked.set(cookieKey(cookie), cookie.value);
      }
      await this.persist();
      for (const other of siblings) await this.syncPageCookies({ tabId: other.tabId }, other);
      void chrome.tabs.sendMessage(tabId, { type: "private:check" }).catch(() => void 0);
    });
  }
  /** Account cookies must not stay in the jar every Incognito tab shares. Only removes values we saw arrive. */
  async scrub(storeId) {
    if (this.leaked.size === 0) return;
    for (const c of await chrome.cookies.getAll({ domain: CLAUDE_HOST, storeId })) {
      const key = cookieKey(c);
      if (this.leaked.get(key) !== c.value) continue;
      const url = `${new URL(CLAUDE_ORIGIN).protocol}//${c.domain.replace(/^\./, "")}${c.path}`;
      await chrome.cookies.remove({ url, name: c.name, storeId });
      this.leaked.delete(key);
    }
  }
  async updatePageCookie(tabId, raw) {
    await this.queue(async () => {
      const map = await this.load();
      const container = map[String(tabId)];
      if (!container) return;
      const tab = await chrome.tabs.get(tabId).catch(() => void 0);
      if (!tab?.url) return;
      const parsed2 = parseSetCookie(raw, tab.url, this.deps.now());
      if (!parsed2) return;
      parsed2.cookie.httpOnly = false;
      container.cookies = applyCookie(container.cookies, parsed2);
      await this.persist();
      await this.syncPageCookies({ tabId }, container);
      void chrome.tabs.sendMessage(tabId, { type: "private:check" }).catch(() => void 0);
    });
  }
  async report(tabId, holder) {
    return this.queue(async () => {
      const map = await this.load();
      const container = map[String(tabId)];
      if (!container) return null;
      const account = await this.deps.store.get(container.accountId);
      if (!account) return "mismatch";
      if (holder === container.accountId) {
        const accountSession = sessionValue(account.cookies);
        const baseSession = sessionValue(container.baseCookies);
        const workingSession = sessionValue(container.cookies);
        const newerSavedSession = account.savedAt > container.baseSavedAt && accountSession !== baseSession && accountSession !== workingSession;
        if (!newerSavedSession && JSON.stringify(container.cookies) !== JSON.stringify(container.baseCookies)) {
          await this.deps.store.setCookies(container.accountId, cloneCookies(container.cookies), this.deps.now());
          const renewed = container.cookies.find((c) => c.name === SESSION_COOKIE);
          if (renewed && renewed.value !== baseSession && sessionValue(await this.deps.jar.snapshot()) === baseSession) {
            await this.deps.jar.restore([renewed], this.deps.now());
          }
        }
        const latest = await this.deps.store.get(container.accountId);
        if (!newerSavedSession) {
          container.baseCookies = cloneCookies(container.cookies);
          container.baseSavedAt = latest?.savedAt ?? this.deps.now();
        } else if (latest) {
          container.cookies = cloneCookies(latest.cookies);
          container.baseCookies = cloneCookies(latest.cookies);
          container.baseSavedAt = latest.savedAt;
          await this.syncPageCookies({ tabId }, container);
        }
        await this.persist();
        return null;
      }
      if (holder === null) {
        const sameSavedSession = sessionValue(account.cookies) === sessionValue(container.baseCookies);
        if (account.savedAt <= container.baseSavedAt || sameSavedSession) await this.deps.store.setStatus(container.accountId, "signedOut");
        return "signedOut";
      }
      const savedIsNewer = account.savedAt > container.baseSavedAt && sessionValue(account.cookies) !== sessionValue(container.baseCookies);
      container.cookies = cloneCookies(savedIsNewer ? account.cookies : container.baseCookies);
      container.baseCookies = cloneCookies(container.cookies);
      container.baseSavedAt = savedIsNewer ? account.savedAt : container.baseSavedAt;
      await this.persist();
      await this.syncPageCookies({ tabId }, container);
      await chrome.tabs.reload(tabId).catch(() => void 0);
      return "mismatch";
    });
  }
  async remove(tabId) {
    await this.queue(async () => {
      const map = await this.load();
      if (!map[String(tabId)]) return;
      delete map[String(tabId)];
      await this.persist();
    });
  }
  async failClosed(tabId) {
    await this.remove(tabId);
    await chrome.tabs.remove(tabId).catch(() => void 0);
  }
  async open(accountId) {
    this.ensureListeners();
    await this.queue(async () => {
      const allowed = await chrome.extension.isAllowedIncognitoAccess();
      if (!allowed) throw new Error("First turn on \u201CAllow in Incognito\u201D on this extension\u2019s Details page.");
      await saveCurrentSession(this.deps).catch(() => void 0);
      const account = await this.deps.store.get(accountId);
      if (!account || !hasLiveSession(account.cookies, this.deps.now())) throw new Error("That account is signed out \u2014 sign in again.");
      const windows = await chrome.windows.getAll({ windowTypes: ["normal"] });
      const existing = windows.find((w) => w.incognito && w.id !== void 0);
      let tabId;
      let windowId;
      if (existing?.id !== void 0) {
        const tab = await chrome.tabs.create({ windowId: existing.id, url: "about:blank", active: true });
        if (tab.id === void 0) throw new Error("Chrome did not create the Incognito tab.");
        tabId = tab.id;
        windowId = existing.id;
      } else {
        const win = await chrome.windows.create({ incognito: true, url: "about:blank" });
        const tab = win?.tabs?.[0];
        if (win?.id === void 0 || tab?.id === void 0) throw new Error("Chrome did not create the Incognito window.");
        tabId = tab.id;
        windowId = win.id;
      }
      try {
        const container = {
          tabId,
          windowId,
          accountId,
          storeId: await this.storeIdForTab(tabId),
          cookies: cloneCookies(account.cookies),
          baseCookies: cloneCookies(account.cookies),
          baseSavedAt: account.savedAt
        };
        const map = await this.load();
        map[String(tabId)] = container;
        await this.persist();
        await this.attach(tabId, container);
        await chrome.tabs.update(tabId, { url: loginUrl().replace(/\/login$/, "/new") });
      } catch (error) {
        await this.remove(tabId);
        await chrome.tabs.remove(tabId).catch(() => void 0);
        throw error;
      }
    });
  }
  async rehydrate() {
    this.ensureListeners();
    await this.queue(async () => {
      const map = await this.load();
      for (const [key, container] of Object.entries(map)) {
        const tabId = Number(key);
        const tab = await chrome.tabs.get(tabId).catch(() => void 0);
        if (!tab || !tab.incognito || !tab.url?.startsWith(CLAUDE_ORIGIN + "/")) {
          delete map[key];
          continue;
        }
        try {
          await this.attach(tabId, container);
        } catch {
          delete map[key];
          await chrome.tabs.remove(tabId).catch(() => void 0);
        }
      }
      await this.persist();
    });
  }
  async closeAccount(accountId) {
    await this.queue(async () => {
      const map = await this.load();
      const tabIds = Object.values(map).filter((container) => container.accountId === accountId).map((container) => container.tabId);
      for (const tabId of tabIds) delete map[String(tabId)];
      await this.persist();
      await Promise.allSettled(tabIds.map((tabId) => chrome.tabs.remove(tabId)));
    });
  }
  async tracked(tabId) {
    const map = await this.load();
    return map[String(tabId)] !== void 0;
  }
  async accountForTab(tabId) {
    return (await this.load())[String(tabId)]?.accountId ?? null;
  }
  async accountIds() {
    const map = await this.load();
    return [...new Set(Object.values(map).map((c) => c.accountId))];
  }
  idle() {
    return this.queue(async () => void 0);
  }
  reportLogin(tabId, holder) {
    return this.report(tabId, holder);
  }
  pageCookie(tabId, raw) {
    return this.updatePageCookie(tabId, raw);
  }
};
var managers = /* @__PURE__ */ new WeakMap();
var activeManager = null;
var getManager = (deps) => {
  let manager = managers.get(deps);
  if (!manager) {
    manager = new PrivateTabManager(deps);
    managers.set(deps, manager);
  }
  activeManager = manager;
  return manager;
};
var openPrivate = (deps, accountId) => getManager(deps).open(accountId);
var privateIdle = () => activeManager?.idle() ?? Promise.resolve();
var privateTracked = (tabId) => activeManager?.tracked(tabId) ?? Promise.resolve(false);
var privateCloseAccount = (deps, accountId) => getManager(deps).closeAccount(accountId);
var privateAccountIds = () => activeManager?.accountIds() ?? Promise.resolve([]);
var privateAccountForTab = (tabId) => activeManager?.accountForTab(tabId) ?? Promise.resolve(null);
var privateReport = (deps, tabId, holder) => getManager(deps).reportLogin(tabId, holder);
var privatePageCookie = (tabId, raw) => activeManager?.pageCookie(tabId, raw) ?? Promise.resolve();
var rehydratePrivateTabs = (deps) => getManager(deps).rehydrate();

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
  onTabUpdated(tabId, change) {
    const m = this.misses.get(tabId);
    if (!m) return;
    if (change.status === "loading" || change.url !== void 0 && parseResourceUrl(change.url)?.key !== m.ref.key) {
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
  "private:cookie": true,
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
  "private:cookie",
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
  const privateIds = await deps.privateAccountIds?.() ?? [];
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
    ...privateIds.length ? { privateIds } : {},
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
async function broadcastPush(push) {
  await chrome.runtime.sendMessage(push).catch(() => void 0);
  const tabs = await chrome.tabs.query({ url: CLAUDE_TAB_PATTERN });
  await Promise.allSettled(tabs.map((t) => t.id === void 0 ? Promise.resolve() : chrome.tabs.sendMessage(t.id, push)));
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
          await deps.privateCloseAccount?.(req.accountId);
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
        return ok(sender.tab?.id === void 0 ? false : await deps.privateTracked?.(sender.tab.id) ?? false);
      case "private:cookie":
        if (!sender.tab?.incognito || sender.tab.id === void 0 || typeof req.raw !== "string") return fail("Only a tracked Incognito tab can update its virtual cookies");
        await deps.privatePageCookie?.(sender.tab.id, req.raw);
        return ok(null);
      case "private:report": {
        if (!sender.tab?.incognito || sender.tab.id === void 0) return fail("Only a private tab can report its login");
        await deps.switcher.idle();
        const result = await deps.privateReport?.(sender.tab.id, req.accountId);
        if (result === "signedOut") {
          deps.setError?.("That saved account session is no longer accepted \u2014 sign in again.");
          await deps.broadcast();
        } else if (result === "mismatch") {
          deps.setError?.("A private tab tried to sign into a different account. Its saved account session was restored.");
          await deps.broadcast();
        }
        const containerAccountId = await deps.privateAccountForTab?.(sender.tab.id);
        return ok((containerAccountId ? (await deps.store.get(containerAccountId))?.color : null) ?? null);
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
  return async function handle2(req, sender) {
    if (fromPage(sender) && !PAGE_REQUESTS.has(req.type)) return fail("Not available from a claude.ai page");
    try {
      return await route(req, sender);
    } catch (e) {
      return fail(e instanceof Error ? e.message : String(e));
    }
  };
}

// src/background/serviceHealth.ts
var KEY2 = "cas:service-health:v1";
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
    const raw = (await this.area.get(KEY2))[KEY2];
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
    await this.area.set({ [KEY2]: state });
  }
  async clear(accountId) {
    const state = await this.all();
    delete state[accountId];
    await this.area.set({ [KEY2]: state });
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
  privateAccountIds,
  privateAccountForTab,
  privateTracked,
  privateCloseAccount: (id) => privateCloseAccount(switchDeps, id),
  privateReport: (tabId, accountId) => privateReport(switchDeps, tabId, accountId),
  privatePageCookie,
  setError: (message2) => lastError = message2,
  lastSwitch: () => lastSwitch,
  lastError: () => lastError
};
var handle = createRouter(routerDeps);
async function broadcast() {
  await broadcastPush({ type: "state", state: await buildUiState(routerDeps) });
}
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!isRequest(msg)) return false;
  void handle(msg, sender).then(sendResponse).catch(() => sendResponse({ ok: false, error: "The extension could not handle that request" }));
  return true;
});
chrome.cookies.onChanged.addListener((info) => {
  void addFlow.onCookieChanged(info).catch(() => console.warn("Could not check the new claude.ai login"));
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
  const seen = (await chrome.storage.session.get(SEEN_TABS_KEY))[SEEN_TABS_KEY];
  const keys = Array.isArray(seen) ? seen.filter((x) => typeof x === "string") : [];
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
chrome.tabs.onUpdated.addListener((tabId, change, tab) => {
  rescue.onTabUpdated(tabId, change);
  if (change.status === "complete" && tab.active) {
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
      const push = { type: "rescue:show", rescue: info };
      await chrome.tabs.sendMessage(tabId, push).catch(() => void 0);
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
void rehydratePrivateTabs(switchDeps).catch(() => console.warn("Could not initialize private Claude tabs"));
