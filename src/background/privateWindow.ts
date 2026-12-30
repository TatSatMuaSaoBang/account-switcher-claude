import { CLAUDE_HOST, CLAUDE_ORIGIN, CLAUDE_TAB_PATTERN } from "../shared/env";
import type { SwitchDeps } from "./switcher";
import type { StoredCookie } from "../shared/types";
import { createSerialQueue } from "./serial";
import { hasLiveSession } from "./cookieJar";
import { loginUrl, PRESERVED_COOKIES, SESSION_COOKIE } from "./claudeApi";

const KEY = "cas:private-tabs";
const CLAUDE_PATTERN = CLAUDE_TAB_PATTERN;
const CLAUDE_SUBDOMAIN_PATTERN = CLAUDE_HOST === "localhost" ? null : `${new URL(CLAUDE_ORIGIN).protocol}//*.${CLAUDE_HOST}/*`;
const FETCH_PATTERNS = [CLAUDE_PATTERN, ...(CLAUDE_SUBDOMAIN_PATTERN ? [CLAUDE_SUBDOMAIN_PATTERN] : [])].flatMap((urlPattern) => [
  { urlPattern, requestStage: "Request" as const },
  { urlPattern, requestStage: "Response" as const },
]);

interface PrivateTab {
  tabId: number;
  windowId: number;
  accountId: string;
  storeId: string;
  cookies: StoredCookie[];
  /** Last cookie jar whose identity was verified by /api/bootstrap. */
  baseCookies: StoredCookie[];
  baseSavedAt: number;
}

type PrivateTabMap = Record<string, PrivateTab>;
interface DebugTarget {
  tabId: number;
  sessionId?: string;
}
interface CdpHeader {
  name: string;
  value?: string;
}
interface FetchPaused {
  requestId: string;
  request: { url: string; headers?: Record<string, string> };
  responseStatusCode?: number;
  responseStatusText?: string;
  responseErrorReason?: string;
  responseHeaders?: CdpHeader[];
}
interface ParsedSetCookie {
  cookie: StoredCookie;
  remove: boolean;
}

const cloneCookies = (cookies: StoredCookie[]): StoredCookie[] => cookies.map((c) => ({ ...c }));
const sessionValue = (cookies: StoredCookie[]): string | undefined =>
  cookies.find((c) => c.name === SESSION_COOKIE)?.value;

function isClaudeHost(host: string): boolean {
  const normalized = host.replace(/^\./, "").toLowerCase();
  return normalized === CLAUDE_HOST || normalized.endsWith("." + CLAUDE_HOST);
}

function cookieKey(c: Pick<StoredCookie, "name" | "domain" | "path">): string {
  return [c.name, c.domain.replace(/^\./, "").toLowerCase(), c.path || "/"].join("|");
}

function defaultCookiePath(pathname: string): string {
  if (!pathname || pathname[0] !== "/" || pathname === "/") return "/";
  const last = pathname.lastIndexOf("/");
  return last <= 0 ? "/" : pathname.slice(0, last);
}

/** Parse one Set-Cookie value without splitting on commas (Expires contains commas). */
function parseSetCookie(raw: string, responseUrl: string, nowMs: number): ParsedSetCookie | null {
  let url: URL;
  try {
    url = new URL(responseUrl);
  } catch {
    return null;
  }
  const baseOrigin = new URL(CLAUDE_ORIGIN);
  if (url.protocol !== baseOrigin.protocol || !isClaudeHost(url.hostname) || (baseOrigin.port && url.port !== baseOrigin.port)) return null;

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
  let sameSite: StoredCookie["sameSite"] = "unspecified";
  let expirationDate: number | undefined;
  let maxAge: number | undefined;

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
      const parsed = Date.parse(val);
      if (!Number.isNaN(parsed)) expirationDate = parsed / 1000;
    }
  }

  if (maxAge !== undefined) expirationDate = nowMs / 1000 + maxAge;
  const remove = maxAge !== undefined && maxAge <= 0
    || expirationDate !== undefined && expirationDate * 1000 <= nowMs;

  const cookie: StoredCookie = {
    name,
    value,
    domain,
    path,
    secure,
    httpOnly,
    sameSite,
    hostOnly,
    ...(expirationDate !== undefined && maxAge !== undefined && maxAge > 0 ? { expirationDate } :
      expirationDate !== undefined && maxAge === undefined ? { expirationDate } : {}),
  };
  return { cookie, remove };
}

function applyCookie(cookies: StoredCookie[], parsed: ParsedSetCookie): StoredCookie[] {
  const key = cookieKey(parsed.cookie);
  const next = cookies.filter((c) => cookieKey(c) !== key);
  if (!parsed.remove) next.push(parsed.cookie);
  return next;
}

function matchesCookie(c: StoredCookie, url: URL, nowMs: number): boolean {
  if (c.expirationDate !== undefined && c.expirationDate * 1000 <= nowMs) return false;
  const domain = c.domain.replace(/^\./, "").toLowerCase();
  const host = url.hostname.toLowerCase();
  const domainMatches = c.hostOnly ? host === domain : host === domain || host.endsWith("." + domain);
  if (!domainMatches) return false;
  if (c.secure && url.protocol !== "https:") return false;
  const path = c.path || "/";
  if (url.pathname !== path && !url.pathname.startsWith(path.endsWith("/") ? path : path + "/")) return false;
  return true;
}

function pageCookieValues(cookies: StoredCookie[]): StoredCookie[] {
  return cookies.filter((cookie) => !cookie.httpOnly && !PRESERVED_COOKIES.has(cookie.name)).map((cookie) => ({ ...cookie }));
}

/** Runs before site JavaScript; storage and non-HttpOnly cookies are namespaced per tab/account. */
function buildPreScript(accountId: string, cookies: StoredCookie[]): string {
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
    "})();",
  ].join("\n");
}

class PrivateTabManager {
  private readonly queue = createSerialQueue();
  private map: PrivateTabMap = {};
  private hydrated = false;
  private listenersReady = false;

  constructor(private readonly deps: SwitchDeps) {}

  private async load(): Promise<PrivateTabMap> {
    if (!this.hydrated) {
      const saved = await chrome.storage.local.get(KEY);
      this.map = (saved[KEY] as PrivateTabMap | undefined) ?? {};
      this.hydrated = true;
    }
    return this.map;
  }

  private async persist(): Promise<void> {
    await chrome.storage.local.set({ [KEY]: this.map });
  }

  private ensureListeners(): void {
    if (this.listenersReady) return;
    this.listenersReady = true;
    chrome.debugger.onEvent.addListener((source, method, params) => {
      const target = source as DebugTarget;
      if (target.tabId === undefined) return;
      if (method === "Target.attachedToTarget") {
        const p = params as { sessionId?: string; targetInfo?: { type?: string } };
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
        void this.handlePaused(target, params as FetchPaused).catch(() => this.failClosed(target.tabId));
      }
    });
    chrome.debugger.onDetach.addListener((source, reason) => {
      const tabId = source.tabId;
      if (tabId === undefined) return;
      void this.remove(tabId).then(async () => {
        // If the user dismisses Chrome's debugger warning, do not leave an apparently isolated tab running.
        if (reason !== "target_closed") await chrome.tabs.remove(tabId).catch(() => undefined);
      });
    });
    chrome.tabs.onRemoved.addListener((tabId) => {
      void this.remove(tabId);
    });
  }

  private async storeIdForTab(tabId: number): Promise<string> {
    const stores = await chrome.cookies.getAllCookieStores();
    const store = stores.find((s) => s.tabIds.includes(tabId));
    if (!store) throw new Error("Chrome did not expose the Incognito cookie store for this tab.");
    return store.id;
  }

  private async installTarget(target: DebugTarget, container: PrivateTab, targetType: string): Promise<void> {
    if (targetType === "page" || targetType === "iframe") {
      await chrome.debugger.sendCommand(target, "Page.enable");
      const source = buildPreScript(container.accountId, container.cookies);
      await chrome.debugger.sendCommand(target, "Page.addScriptToEvaluateOnNewDocument", { source });
      // Rehydration attaches to an already-loaded tab; apply the shim to its current document too.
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
          { type: "other", exclude: true },
        ],
      });
    }
  }

  private async attach(tabId: number, container: PrivateTab): Promise<void> {
    const target = { tabId };
    const knownTargets = await chrome.debugger.getTargets();
    const alreadyAttached = knownTargets.some((item) => item.tabId === tabId && item.attached);
    if (alreadyAttached) {
      // A service-worker restart may leave this extension's debugger session attached.
      // Probe it: if another debugger owns the tab, fail closed instead of taking it over.
      await chrome.debugger.sendCommand(target, "Page.enable");
    } else {
      await chrome.debugger.attach(target, "1.3");
    }
    try {
      await this.installTarget(target, container, "page");
      await this.syncPageCookies(target, container);
    } catch (error) {
      if (!alreadyAttached) await chrome.debugger.detach(target).catch(() => undefined);
      throw error;
    }
  }

  private async cookiesForRequest(container: PrivateTab, requestUrl: string, accountCookies: StoredCookie[] = container.cookies): Promise<string> {
    const url = new URL(requestUrl);
    const now = this.deps.now();
    const jar: StoredCookie[] = accountCookies.filter(
      (cookie) => !PRESERVED_COOKIES.has(cookie.name) && matchesCookie(cookie, url, now),
    );
    // Keep the browser-bound Cloudflare cookies requested by the prototype, but apply normal
    // domain/path/secure/expiry matching so unrelated challenge cookies are not sent.
    const cloudflare = await chrome.cookies.getAll({ domain: CLAUDE_HOST, storeId: container.storeId });
    for (const cookie of cloudflare) {
      if (!PRESERVED_COOKIES.has(cookie.name)) continue;
      const stored: StoredCookie = {
        name: cookie.name,
        value: cookie.value,
        domain: cookie.domain,
        path: cookie.path,
        secure: cookie.secure,
        httpOnly: cookie.httpOnly,
        sameSite: String(cookie.sameSite ?? "unspecified") as StoredCookie["sameSite"],
        hostOnly: cookie.hostOnly,
        ...(cookie.expirationDate !== undefined ? { expirationDate: cookie.expirationDate } : {}),
      };
      if (matchesCookie(stored, url, now)) jar.push(stored);
    }
    jar.sort((a, b) => b.path.length - a.path.length);
    return jar.map((cookie) => cookie.name + "=" + cookie.value).join("; ");
  }

  private async syncPageCookies(target: DebugTarget, container: PrivateTab): Promise<void> {
    const values = JSON.stringify(pageCookieValues(container.cookies));
    const expression = "document.dispatchEvent(new CustomEvent('cas:cookie:replace',{detail:" + values + "}));";
    await chrome.debugger.sendCommand(target, "Runtime.evaluate", { expression, returnByValue: true }).catch(() => undefined);
  }

  private async handlePaused(target: DebugTarget, paused: FetchPaused): Promise<void> {
    const requestId = paused.requestId;
    await this.queue(async () => {
      const map = await this.load();
      const container = map[String(target.tabId)];
      if (!container) {
        await chrome.debugger.sendCommand(target, "Fetch.failRequest", { requestId, errorReason: "BlockedByClient" }).catch(() => undefined);
        return;
      }

      const isResponse = paused.responseStatusCode !== undefined || paused.responseErrorReason !== undefined;
      if (!isResponse) {
        const cookieHeader = await this.cookiesForRequest(container, paused.request.url, cloneCookies(container.cookies));
        const headers = Object.entries(paused.request.headers ?? {})
          .filter(([name]) => name.toLowerCase() !== "cookie")
          .map(([name, value]) => ({ name, value }));
        if (cookieHeader) headers.push({ name: "Cookie", value: cookieHeader });
        try {
          await chrome.debugger.sendCommand(target, "Fetch.continueRequest", { requestId, headers });
        } catch {
          await chrome.debugger.sendCommand(target, "Fetch.failRequest", { requestId, errorReason: "BlockedByClient" }).catch(() => undefined);
        }
        return;
      }

      let changed = false;
      let shouldVerify = false;
      const kept: CdpHeader[] = [];
      for (const header of paused.responseHeaders ?? []) {
        if (header.name.toLowerCase() !== "set-cookie" || header.value === undefined) {
          kept.push(header);
          continue;
        }
        const firstPair = header.value.split(";", 1)[0]?.trim() ?? "";
        const firstEquals = firstPair.indexOf("=");
        const responseCookieName = firstEquals > 0 ? firstPair.slice(0, firstEquals).trim() : "";
        if (PRESERVED_COOKIES.has(responseCookieName)) {
          kept.push(header);
          continue;
        }
        const parsed = parseSetCookie(header.value, paused.request.url, this.deps.now());
        if (!parsed) continue; // Never let an unclassified Claude cookie enter the shared Incognito jar.
        container.cookies = applyCookie(container.cookies, parsed);
        changed = true;
        shouldVerify = true;
      }

      if (changed) {
        await this.persist();
        await this.syncPageCookies(target, container);
      }

      try {
        await chrome.debugger.sendCommand(target, "Fetch.continueResponse", {
          requestId,
          ...(paused.responseStatusCode !== undefined ? { responseCode: paused.responseStatusCode } : {}),
          ...(paused.responseStatusText ? { responsePhrase: paused.responseStatusText } : {}),
          ...(paused.responseHeaders ? { responseHeaders: kept } : {}),
        });
      } catch {
        await chrome.debugger.sendCommand(target, "Fetch.failRequest", { requestId, errorReason: "BlockedByClient" }).catch(() => undefined);
        return;
      }

      if (shouldVerify) void chrome.tabs.sendMessage(target.tabId, { type: "private:check" }).catch(() => undefined);
    });
  }

  private async updatePageCookie(tabId: number, raw: string): Promise<void> {
    await this.queue(async () => {
      const map = await this.load();
      const container = map[String(tabId)];
      if (!container) return;
      const tab = await chrome.tabs.get(tabId).catch(() => undefined);
      if (!tab?.url) return;
      const parsed = parseSetCookie(raw, tab.url, this.deps.now());
      if (!parsed) return;
      // JavaScript document.cookie cannot create or overwrite HttpOnly cookies.
      parsed.cookie.httpOnly = false;
      container.cookies = applyCookie(container.cookies, parsed);
      await this.persist();
      await this.syncPageCookies({ tabId }, container);
      void chrome.tabs.sendMessage(tabId, { type: "private:check" }).catch(() => undefined);
    });
  }

  private async report(tabId: number, holder: string | null): Promise<"signedOut" | "mismatch" | null> {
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
        const newerSavedSession = account.savedAt > container.baseSavedAt
          && accountSession !== baseSession
          && accountSession !== workingSession;
        if (!newerSavedSession && JSON.stringify(container.cookies) !== JSON.stringify(container.baseCookies)) {
          await this.deps.store.setCookies(container.accountId, cloneCookies(container.cookies), this.deps.now());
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

      // A tab signed into a different account. Restore the last verified jar and reload instead of
      // contaminating the intended profile with another person's session.
      const savedIsNewer = account.savedAt > container.baseSavedAt
        && sessionValue(account.cookies) !== sessionValue(container.baseCookies);
      container.cookies = cloneCookies(savedIsNewer ? account.cookies : container.baseCookies);
      container.baseCookies = cloneCookies(container.cookies);
      container.baseSavedAt = savedIsNewer ? account.savedAt : container.baseSavedAt;
      await this.persist();
      await this.syncPageCookies({ tabId }, container);
      await chrome.tabs.reload(tabId).catch(() => undefined);
      return "mismatch";
    });
  }

  private async remove(tabId: number): Promise<void> {
    await this.queue(async () => {
      const map = await this.load();
      if (!map[String(tabId)]) return;
      delete map[String(tabId)];
      await this.persist();
    });
  }

  private async failClosed(tabId: number): Promise<void> {
    await this.remove(tabId);
    await chrome.tabs.remove(tabId).catch(() => undefined);
  }

  async open(accountId: string): Promise<void> {
    this.ensureListeners();
    await this.queue(async () => {
      const allowed = await chrome.extension.isAllowedIncognitoAccess();
      if (!allowed) throw new Error("First turn on “Allow in Incognito” on this extension’s Details page.");
      const account = await this.deps.store.get(accountId);
      if (!account || !hasLiveSession(account.cookies, this.deps.now())) throw new Error("That account is signed out — sign in again.");

      // Save any newer normal-window session before opening the private copy.
      await this.deps.store.get(accountId);
      const windows = await chrome.windows.getAll({ windowTypes: ["normal"] });
      const existing = windows.find((w) => w.incognito && w.id !== undefined);
      let tabId: number;
      let windowId: number;
      if (existing?.id !== undefined) {
        const tab = await chrome.tabs.create({ windowId: existing.id, url: "about:blank", active: true });
        if (tab.id === undefined) throw new Error("Chrome did not create the Incognito tab.");
        tabId = tab.id;
        windowId = existing.id;
      } else {
        const win = await chrome.windows.create({ incognito: true, url: "about:blank" });
        const tab = win.tabs?.[0];
        if (win.id === undefined || tab?.id === undefined) throw new Error("Chrome did not create the Incognito window.");
        tabId = tab.id;
        windowId = win.id;
      }

      try {
        const container: PrivateTab = {
          tabId,
          windowId,
          accountId,
          storeId: await this.storeIdForTab(tabId),
          cookies: cloneCookies(account.cookies),
          baseCookies: cloneCookies(account.cookies),
          baseSavedAt: account.savedAt,
        };
        const map = await this.load();
        map[String(tabId)] = container;
        await this.persist();
        await this.attach(tabId, container);
        await chrome.tabs.update(tabId, { url: loginUrl().replace(/\/login$/, "/new") });
      } catch (error) {
        await this.remove(tabId);
        await chrome.tabs.remove(tabId).catch(() => undefined);
        throw error;
      }
    });
  }

  async rehydrate(): Promise<void> {
    this.ensureListeners();
    await this.queue(async () => {
      const map = await this.load();
      for (const [key, container] of Object.entries(map)) {
        const tabId = Number(key);
        const tab = await chrome.tabs.get(tabId).catch(() => undefined);
        if (!tab || !tab.incognito || !tab.url?.startsWith(CLAUDE_ORIGIN + "/")) {
          delete map[key];
          continue;
        }
        try {
          await this.attach(tabId, container);
        } catch {
          delete map[key];
          await chrome.tabs.remove(tabId).catch(() => undefined);
        }
      }
      await this.persist();
    });
  }

  async closeAccount(accountId: string): Promise<void> {
    await this.queue(async () => {
      const map = await this.load();
      const tabIds = Object.values(map).filter((container) => container.accountId === accountId).map((container) => container.tabId);
      for (const tabId of tabIds) delete map[String(tabId)];
      await this.persist();
      await Promise.allSettled(tabIds.map((tabId) => chrome.tabs.remove(tabId)));
    });
  }

  async tracked(tabId: number): Promise<boolean> {
    const map = await this.load();
    return map[String(tabId)] !== undefined;
  }

  async accountForTab(tabId: number): Promise<string | null> {
    return (await this.load())[String(tabId)]?.accountId ?? null;
  }

  async accountIds(): Promise<string[]> {
    const map = await this.load();
    return [...new Set(Object.values(map).map((c) => c.accountId))];
  }

  idle(): Promise<void> {
    return this.queue(async () => undefined);
  }

  reportLogin(tabId: number, holder: string | null): Promise<"signedOut" | "mismatch" | null> {
    return this.report(tabId, holder);
  }

  pageCookie(tabId: number, raw: string): Promise<void> {
    return this.updatePageCookie(tabId, raw);
  }
}

const managers = new WeakMap<SwitchDeps, PrivateTabManager>();
let activeManager: PrivateTabManager | null = null;
const getManager = (deps: SwitchDeps): PrivateTabManager => {
  let manager = managers.get(deps);
  if (!manager) {
    manager = new PrivateTabManager(deps);
    managers.set(deps, manager);
  }
  activeManager = manager;
  return manager;
};

export const openPrivate = (deps: SwitchDeps, accountId: string): Promise<void> =>
  getManager(deps).open(accountId);
export const privateIdle = (): Promise<void> => activeManager?.idle() ?? Promise.resolve();
export const privateTracked = (tabId: number): Promise<boolean> => activeManager?.tracked(tabId) ?? Promise.resolve(false);
export const privateCloseAccount = (deps: SwitchDeps, accountId: string): Promise<void> => getManager(deps).closeAccount(accountId);
export const privateAccountIds = (): Promise<string[]> => activeManager?.accountIds() ?? Promise.resolve([]);
export const privateAccountForTab = (tabId: number): Promise<string | null> =>
  activeManager?.accountForTab(tabId) ?? Promise.resolve(null);
export const privateReport = (deps: SwitchDeps, tabId: number, holder: string | null): Promise<"signedOut" | "mismatch" | null> =>
  getManager(deps).reportLogin(tabId, holder);
export const privatePageCookie = (tabId: number, raw: string): Promise<void> =>
  activeManager?.pageCookie(tabId, raw) ?? Promise.resolve();
export const rehydratePrivateTabs = (deps: SwitchDeps): Promise<void> => getManager(deps).rehydrate();
