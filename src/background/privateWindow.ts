import { CLAUDE_TAB_PATTERN } from "../shared/env";
import type { Push } from "../shared/messages";
import type { StoredCookie } from "../shared/types";
import { SESSION_COOKIE, loginUrl } from "./claudeApi";
import * as jar from "./cookieJar";
import { createSerialQueue } from "./serial";
import { saveCurrentSession, type SwitchDeps } from "./switcher";

const KEY = "cas:private";

/** What the extension knows about the private windows it signed in. */
interface PrivateLogin {
  /** The account it signed them into. Only this account's session is ever saved back. */
  accountId: string;
  /** Who claude.ai last said is signed in there (the user can change it); null: nobody. */
  holder: string | null;
  windowId: number;
  /** The private cookie jar. */
  storeId: string;
  /** The session value last seen there, so a renewal can be told apart from the copy we put in. */
  sessionKey: string;
}

const serial = createSerialQueue();

const read = async () => (await chrome.storage.session.get(KEY))[KEY] as PrivateLogin | undefined;
const write = (login: PrivateLogin) => chrome.storage.session.set({ [KEY]: login });
const sessionOf = (cookies: StoredCookie[]) => cookies.find((c) => c.name === SESSION_COOKIE);
const storeOf = async (tabIds: number[]) =>
  (await chrome.cookies.getAllCookieStores()).find((s) => s.tabIds.some((id) => tabIds.includes(id)))?.id;
const privateClaudeTabIds = async () =>
  (await chrome.tabs.query({ url: CLAUDE_TAB_PATTERN })).filter((t) => t.incognito).flatMap((t) => (t.id === undefined ? [] : [t.id]));

export const privateAccountId = (): Promise<string | null> => serial(async () => (await read())?.holder ?? null);

/** Resolves once no private window is being opened or checked. */
export const privateIdle = (): Promise<void> => serial(async () => undefined);

/** Whether a private tab should report who is signed in: only after the extension opened a private window. */
export const privateTracked = (): Promise<boolean> => serial(async () => (await read()) !== undefined);

/**
 * Opens an account in an incognito window. All incognito windows share ONE cookie jar, so only one account at a time.
 * Serialized: two quick clicks must never write two accounts into that jar.
 */
export const openPrivate = (deps: SwitchDeps, accountId: string): Promise<void> => serial(() => open(deps, accountId));

async function open(deps: SwitchDeps, accountId: string): Promise<void> {
  if (!(await chrome.extension.isAllowedIncognitoAccess()))
    throw new Error("First turn on “Allow in Incognito” (Brave: “Allow in Private”) on this extension’s Details page.");
  const current = await read();
  const claudeTabs = await privateClaudeTabIds();
  // Our window may still be loading (no claude.ai URL yet), so check the window itself as well as the tabs.
  const ours = current === undefined ? [] : await chrome.tabs.query({ windowId: current.windowId }).catch(() => []);
  const tabIds = [...claudeTabs, ...ours.flatMap((t) => (t.incognito && t.id !== undefined ? [t.id] : []))];
  // The jar decides, not the windows: a private window showing the login page holds nothing worth protecting.
  const openStore = tabIds.length > 0 ? await storeOf(tabIds) : undefined;
  const signedIn = openStore !== undefined && jar.hasLiveSession(await jar.snapshot(openStore), deps.now());
  const keep = signedIn && current?.holder !== null;
  if (keep && current?.holder !== accountId) throw new Error("Close your private claude.ai window first. All private windows share one login.");
  await saveCurrentSession(deps).catch(() => undefined); // refresh the saved copy of the normal login
  const account = await deps.store.get(accountId);
  if (!account || !jar.hasLiveSession(account.cookies, deps.now())) throw new Error("That account is signed out — sign in again.");
  const win = await chrome.windows.create({ incognito: true, url: "about:blank" });
  const windowId = win?.id;
  const tabId = win?.tabs?.[0]?.id;
  if (windowId === undefined || tabId === undefined) throw new Error("Chrome would not open a private window.");
  try {
    const storeId = await storeOf([tabId]);
    if (!storeId) throw new Error("Chrome would not open a private window.");
    if (keep && current) {
      // Already in use by this account: leave its cookies alone, they may be newer than the saved copy.
      await write({ ...current, windowId });
    } else {
      await jar.clear(storeId);
      await jar.restore(account.cookies, deps.now(), storeId);
      await write({ accountId, holder: accountId, windowId, storeId, sessionKey: sessionOf(account.cookies)!.value });
    }
    await chrome.tabs.update(tabId, { url: loginUrl().replace(/\/login.*$/, "/new") });
  } catch (e) {
    await chrome.windows.remove(windowId).catch(() => undefined); // never leave a half-signed-in window behind
    throw e;
  }
}

/**
 * A private claude.ai tab says who is signed in there (null: claude.ai says nobody). Resolves "signedOut" when
 * claude.ai refused the very session we saved.
 */
export const privateReport = (deps: SwitchDeps, tabId: number, holder: string | null): Promise<"signedOut" | null> =>
  serial(async () => {
    const current = await read();
    if (!current || (await storeOf([tabId])) !== current.storeId) return null;
    const session = sessionOf(await jar.snapshot(current.storeId));
    if (holder !== current.accountId || !session || session.value === current.sessionKey) {
      // Someone else's login (or none) is remembered but never saved.
      await write({ ...current, holder });
      if (holder !== null || !session) return null;
      const account = await deps.store.get(current.accountId);
      // A different saved value is newer (renewed in the normal window): the account is fine.
      if (!account || sessionOf(account.cookies)?.value !== session.value) return null;
      await deps.store.setStatus(account.id, "signedOut");
      return "signedOut";
    }
    await keepRenewed(deps, current.accountId, current.sessionKey, session);
    await write({ ...current, holder, sessionKey: session.value });
    return null;
  });

/** claude.ai renewed the session inside the private window: the old value may stop working, so pass the new one on. */
async function keepRenewed(deps: SwitchDeps, accountId: string, oldKey: string, session: StoredCookie): Promise<void> {
  const account = await deps.store.get(accountId);
  // Only over the value we started from: anything else saved meanwhile is newer.
  if (account && sessionOf(account.cookies)?.value === oldKey) {
    await deps.store.setCookies(accountId, [...account.cookies.filter((c) => c.name !== SESSION_COOKIE), session], deps.now());
  }
  // The normal window may be using this same login.
  if (sessionOf(await deps.jar.snapshot())?.value === oldKey) await deps.jar.restore([session], deps.now());
}

/** claude.ai can renew a session without a page load: ask the private tabs to check again. */
export async function onPrivateCookieChanged(info: { removed: boolean; cookie: { name: string; storeId: string } }): Promise<void> {
  if (info.removed || info.cookie.name !== SESSION_COOKIE) return;
  if (info.cookie.storeId !== (await read())?.storeId) return;
  const push: Push = { type: "private:check" };
  await Promise.allSettled((await privateClaudeTabIds()).map((id) => chrome.tabs.sendMessage(id, push)));
}

/** The private jar dies with the last private window: forget it, so later private logins are never touched. */
export const onWindowRemoved = (): Promise<void> =>
  serial(async () => {
    if ((await chrome.windows.getAll()).every((w) => !w.incognito)) await chrome.storage.session.remove(KEY);
  });
