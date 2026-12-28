import { CLAUDE_TAB_PATTERN } from "../shared/env";
import { loginUrl } from "./claudeApi";
import * as jar from "./cookieJar";
import { createSerialQueue } from "./serial";
import { saveCurrentSession, type SwitchDeps } from "./switcher";

const KEY = "cas:private";

const serial = createSerialQueue();

/**
 * Opens an account in an incognito window. All incognito windows share ONE cookie jar, so only one account at a time.
 * Serialized: two quick clicks must never write two accounts into that jar.
 */
export const openPrivate = (deps: SwitchDeps, accountId: string): Promise<void> => serial(() => open(deps, accountId));

async function open(deps: SwitchDeps, accountId: string): Promise<void> {
  if (!(await chrome.extension.isAllowedIncognitoAccess()))
    throw new Error("First turn on “Allow in Incognito” (Brave: “Allow in Private”) on this extension’s Details page.");
  const current = (await chrome.storage.session.get(KEY))[KEY] as { accountId: string; windowId: number } | undefined;
  // Our window may still be loading (no claude.ai URL yet), so check the window itself as well as the tabs.
  const inUse =
    (current !== undefined && (await chrome.windows.get(current.windowId).then(() => true, () => false))) ||
    (await chrome.tabs.query({ url: CLAUDE_TAB_PATTERN })).some((t) => t.incognito);
  if (inUse && current?.accountId !== accountId)
    throw new Error("Close your private claude.ai window first. All private windows share one login.");
  await saveCurrentSession(deps).catch(() => undefined); // refresh the saved copy of the normal login
  const account = await deps.store.get(accountId);
  if (!account || !jar.hasLiveSession(account.cookies, deps.now())) throw new Error("That account is signed out — sign in again.");
  const win = await chrome.windows.create({ incognito: true, url: "about:blank" });
  const windowId = win?.id;
  const tabId = win?.tabs?.[0]?.id;
  if (windowId === undefined || tabId === undefined) throw new Error("Chrome would not open a private window.");
  try {
    // Already in use by this account: leave its cookies alone, they may be newer than the saved copy.
    if (!inUse) {
      const storeId = (await chrome.cookies.getAllCookieStores()).find((s) => s.tabIds.includes(tabId))?.id;
      if (!storeId) throw new Error("Chrome would not open a private window.");
      await jar.clear(storeId);
      await jar.restore(account.cookies, deps.now(), storeId);
    }
    await chrome.storage.session.set({ [KEY]: { accountId, windowId } });
    await chrome.tabs.update(tabId, { url: loginUrl().replace(/\/login.*$/, "/new") });
  } catch (e) {
    await chrome.windows.remove(windowId).catch(() => undefined); // never leave a half-signed-in window behind
    throw e;
  }
}
