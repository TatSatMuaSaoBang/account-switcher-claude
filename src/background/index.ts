import { CLAUDE_API_PATTERN } from "../shared/env";
import type { Push, Reply } from "../shared/messages";
import type { UiState } from "../shared/types";
import { AccountStore } from "./accounts";
import { AddAccountFlow } from "./addAccount";
import { fetchUsageJson, whoAmI } from "./claudeApi";
import * as jar from "./cookieJar";
import { privateAccountId, onPrivateCookieChanged, onWindowRemoved, openPrivate, privateIdle, privateReport, privateTracked } from "./privateWindow";
import { RescueTracker } from "./rescue";
import { broadcastPush, buildUiState, createRouter, isRequest, refreshUsage, type RouterDeps } from "./router";
import { Switcher, reloadClaudeTabs, type SwitchDeps } from "./switcher";
import { USAGE_ALARM, USAGE_PERIOD_MIN, UsageService } from "./usage";
import { UsageTracker, USAGE_TICK_ALARM, USAGE_TICK_PERIOD_MIN, localDay } from "./usageTracker";
import { ServiceHealthTracker } from "./serviceHealth";
import { handleInstalled, scheduleUpdateCheck, UPDATE_CHECK_ALARM, checkLatestRelease } from "./updater";

const store = new AccountStore(chrome.storage.local);
const now = () => Date.now();
const tracker = new UsageTracker(chrome.storage.local, now);
const reloadWithDefaultUrl = async (): Promise<number> => {
  const reloaded = await reloadClaudeTabs();
  const activeId = (await store.load()).activeId;
  const defaultUrl = activeId ? (await tracker.getSummary(activeId))?.defaultUrl : undefined;
  if (defaultUrl) {
    const [activeTab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    if (activeTab?.id !== undefined && activeTab.url?.startsWith("https://claude.ai/")) {
      await chrome.tabs.update(activeTab.id, { url: defaultUrl });
    }
  }
  return reloaded;
};
const serviceHealth = new ServiceHealthTracker(chrome.storage.local, now);
let lastSwitch: UiState["lastSwitch"] = null;
let lastError: string | null = null;

const switchDeps: SwitchDeps = {
  jar,
  store,
  api: { whoAmI: (org) => whoAmI({ preferredOrgUuid: org ?? null }) },
  tabs: { reloadClaudeTabs: reloadWithDefaultUrl },
  now,
};

const usage = new UsageService({
  store,
  area: chrome.storage.local,
  fetchUsage: (org) => fetchUsageJson(org),
  now,
  setBadge: async (text, color) => {
    await chrome.action.setBadgeText({ text });
    if (color) await chrome.action.setBadgeBackgroundColor({ color });
  },
});

const pushState = () => void broadcast().catch(() => console.warn("Could not send the latest state"));

const refreshUsageAndBroadcast = () =>
  void refreshUsage(routerDeps, 0)
    .then(() => restoreBadge())
    .catch(() => console.warn("Could not refresh usage"))
    .then(() => broadcast())
    .catch(() => console.warn("Could not send the latest state"));

const switcher = new Switcher(switchDeps, (switchingTo, result) => {
  if (switchingTo !== null) {
    lastError = null;
    void tracker.setActive(null, null).catch(() => undefined);
  }
  if (result?.status === "switched") {
    lastSwitch = { accountId: result.accountId, reloadedTabs: result.reloadedTabs, at: now() };
    void tracker.recordSwitch(result.accountId).catch(() => console.warn("Could not record account switch"));
    void refreshForegroundActivity().catch(() => undefined);
    void refreshForegroundActivity().catch(() => undefined);
    refreshUsageAndBroadcast();
    return;
  }
  if (result?.status === "signedOut") lastError = "That account is signed out — sign in again.";
  if (result?.status === "error") lastError = result.message;
  void refreshForegroundActivity().catch(() => undefined);
  pushState();
});

const addFlow = new AddAccountFlow(
  {
    ...switchDeps,
    session: chrome.storage.session,
    openLoginTab: async (url) => (await chrome.tabs.create({ url, active: true })).id ?? null,
    closeTab: (id) => chrome.tabs.remove(id),
  },
  (s) => {
    if (s.phase !== "idle") void tracker.setActive(null, null).catch(() => undefined);
    else void refreshForegroundActivity().catch(() => undefined);
    if (s.phase === "saved") {
      lastError = null;
      refreshUsageAndBroadcast();
    } else pushState();
  },
);

const rescue = new RescueTracker(store);
const routerDeps: RouterDeps = {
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
  setError: (message) => (lastError = message),
  lastSwitch: () => lastSwitch,
  lastError: () => lastError,
};
const handle = createRouter(routerDeps);

async function broadcast(): Promise<void> {
  await broadcastPush({ type: "state", state: await buildUiState(routerDeps) });
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!isRequest(msg)) return false;
  void handle(msg, sender)
    .then(sendResponse)
    .catch(() => sendResponse({ ok: false, error: "The extension could not handle that request" } satisfies Reply));
  return true;
});

chrome.cookies.onChanged.addListener((info) => {
  void addFlow.onCookieChanged(info).catch(() => console.warn("Could not check the new claude.ai login"));
  void onPrivateCookieChanged(info).catch(() => console.warn("Could not check the private login"));
});
chrome.windows.onRemoved.addListener(() => {
  void onWindowRemoved().catch(() => console.warn("Could not check the private windows"));
});

const isClaudeUrl = (value: string | undefined): boolean => {
  if (!value) return false;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && (url.hostname === "claude.ai" || url.hostname.endsWith(".claude.ai"));
  } catch { return false; }
};

const SEEN_TABS_KEY = "cas:usage:seenTabs";
async function setFocusedTab(tabId: number | undefined): Promise<void> {
  if (tabId === undefined) {
    await tracker.setActive(null, null);
    return;
  }
  const tab = await chrome.tabs.get(tabId).catch(() => undefined);
  if (!tab || tab.incognito || !isClaudeUrl(tab.url)) {
    await tracker.setActive(null, null);
    return;
  }
  const window = await chrome.windows.get(tab.windowId).catch(() => undefined);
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
  const keys = Array.isArray(seen) ? seen.filter((x): x is string => typeof x === "string") : [];
  const seenKey = `${localDay(now())}:${state.activeId}:${tabId}`;
  if (!keys.includes(seenKey)) {
    keys.push(seenKey);
    await chrome.storage.session.set({ [SEEN_TABS_KEY]: keys.slice(-1000) });
    await tracker.recordOpen(state.activeId);
  }
  await tracker.setActive(state.activeId, tabId);
}

async function refreshForegroundActivity(): Promise<void> {
  const tabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  await setFocusedTab(tabs[0]?.id);
}

chrome.tabs.onActivated.addListener((info) => {
  void setFocusedTab(info.tabId).catch(() => console.warn("Could not update active Claude dwell timer"));
});
chrome.windows.onFocusChanged.addListener((windowId) => {
  if (windowId === chrome.windows.WINDOW_ID_NONE) {
    void tracker.setActive(null, null).catch(() => undefined);
    return;
  }
  void chrome.tabs.query({ active: true, windowId })
    .then((tabs) => setFocusedTab(tabs[0]?.id))
    .catch(() => console.warn("Could not inspect the focused browser window"));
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
    const keys = Array.isArray(got[SEEN_TABS_KEY]) ? (got[SEEN_TABS_KEY] as unknown[]).filter((key): key is string => typeof key === "string" && !key.endsWith(`:${tabId}`)) : [];
    await chrome.storage.session.set({ [SEEN_TABS_KEY]: keys });
  }).catch(() => undefined);
});

chrome.webRequest.onBeforeRequest.addListener(
  (details) => {
    if (details.method !== "POST" || !details.url.includes("/completion") || details.tabId < 0) return;
    void chrome.tabs.get(details.tabId).then(async (tab) => {
      if (tab.incognito || !isClaudeUrl(tab.url) || switcher.switchingTo !== null || await addFlow.isWaiting()) return;
      const activeId = (await store.load()).activeId;
      if (activeId) await tracker.recordRequest(activeId);
    }).catch(() => undefined);
  },
  { urls: [CLAUDE_API_PATTERN], types: ["xmlhttprequest"] },
);

chrome.webRequest.onCompleted.addListener(
  (details) => {
    void (async () => {
      if ((details.statusCode === 429 || details.statusCode === 403) && details.tabId >= 0) {
        const tab = await chrome.tabs.get(details.tabId).catch(() => undefined);
        if (tab && !tab.incognito && isClaudeUrl(tab.url)) {
          const accountId = (await store.load()).activeId;
          if (accountId) {
            await serviceHealth.record(accountId, details.statusCode, details.responseHeaders);
            await broadcast();
          }
        }
      }
    })().catch(() => console.warn("Could not record server health response"));

    void rescue
      .onApiCompleted(details, async (tabId) => (await chrome.tabs.get(tabId).catch(() => undefined))?.url)
      .then(async (tabId) => {
        if (tabId === null) return;
        const info = await rescue.info(tabId);
        if (!info) return;
        const push: Push = { type: "rescue:show", rescue: info };
        await chrome.tabs.sendMessage(tabId, push).catch(() => undefined);
      })
      .catch(() => console.warn("Could not check a claude.ai link"));
  },
  { urls: [CLAUDE_API_PATTERN], types: ["xmlhttprequest"] },
  ["responseHeaders"],
);

void chrome.alarms.get(USAGE_ALARM)
  .then((alarm) => (alarm ? undefined : chrome.alarms.create(USAGE_ALARM, { periodInMinutes: USAGE_PERIOD_MIN })))
  .catch(() => console.warn("Could not schedule the usage refresh"));
void chrome.alarms.get(USAGE_TICK_ALARM)
  .then((alarm) => (alarm ? undefined : chrome.alarms.create(USAGE_TICK_ALARM, { periodInMinutes: USAGE_TICK_PERIOD_MIN })))
  .catch(() => console.warn("Could not schedule the activity heartbeat"));
void scheduleUpdateCheck().catch(() => console.warn("Could not schedule release checks"));

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === USAGE_ALARM) {
    void refreshUsage(routerDeps, 0)
      .then((fetched) => (fetched ? broadcast() : undefined))
      .catch(() => console.warn("Could not refresh usage"));
  } else if (alarm.name === USAGE_TICK_ALARM) {
    void tracker.reconcileAll().then(restoreBadge).then(broadcast).catch(() => console.warn("Could not update daily activity"));
  } else if (alarm.name === UPDATE_CHECK_ALARM) {
    void checkLatestRelease(chrome.storage.local).then(broadcast).catch(() => console.warn("Could not check release"));
  }
});

const restoreBadge = async (): Promise<void> => {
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
  void tracker.reconcileAll().catch(() => undefined);
  void refreshForegroundActivity().catch(() => undefined);
});
chrome.runtime.onInstalled.addListener((details = { reason: "install" } as chrome.runtime.InstalledDetails) => {
  void restoreBadge().catch(() => console.warn("Could not restore the badge after install"));
  void handleInstalled(details).then(broadcast).catch(() => console.warn("Could not finish extension migrations"));
  void chrome.tabs.query({ active: true, lastFocusedWindow: true }).then((tabs) => setFocusedTab(tabs[0]?.id)).catch(() => undefined);
});
