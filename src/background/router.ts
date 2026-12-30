import { CLAUDE_TAB_PATTERN } from "../shared/env";
import type { Push, Reply, Request } from "../shared/messages";
import { seal, unseal } from "./backup";
import { parseResourceUrl } from "../shared/resourceKey";
import type { UiState, UsageSnapshot } from "../shared/types";
import { orderedAccounts, toPublic, type AccountStore } from "./accounts";
import type { AddAccountFlow } from "./addAccount";
import { openAs, type RescueTracker } from "./rescue";
import type { Switcher } from "./switcher";
import { USAGE_MAX_AGE_MS, type UsageService } from "./usage";
import { buildUsageCsv, createFullBackup, downloadTextFile, LAST_BACKUP_ACCOUNT_IDS_KEY, restoreFullBackup } from "./fileBackup";
import { UsageTracker } from "./usageTracker";
import { ServiceHealthTracker } from "./serviceHealth";
import { checkLatestRelease, restorePreUpdateBackup, PRE_UPDATE_BACKUP_KEY, UPDATE_INFO_KEY } from "./updater";

export interface RouterDeps {
  store: AccountStore;
  switcher: Switcher;
  addFlow: AddAccountFlow;
  rescue: RescueTracker;
  usage: Pick<UsageService, "all" | "refreshActive" | "updateBadge" | "forget">;
  tracker: UsageTracker;
  serviceHealth: ServiceHealthTracker;
  area: chrome.storage.StorageArea;
  broadcast(): Promise<void>;
  openPrivate?(accountId: string): Promise<void>;
  privateIdle?(): Promise<void>;
  privateTracked?(): Promise<boolean>;
  privateReport?(tabId: number, accountId: string | null): Promise<"signedOut" | null>;
  setError?(message: string): void;
  privateAccount?(): Promise<string | null>;
  lastSwitch(): UiState["lastSwitch"];
  lastError(): string | null;
}

/** Every Request type, checked against the union so the two can't drift apart. */
const REQUEST_TYPES: Record<Request["type"], true> = {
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
  "rescue:openAs": true,
};

/** Requests a claude.ai page (content script) may send; everything else is for the popup only. */
const PAGE_REQUESTS: ReadonlySet<Request["type"]> = new Set<Request["type"]>([
  "getState",
  "rescue:get",
  "switch",
  "addAccount:start",
  "rescue:openAs",
  "private:hello",
  "private:report",
  "usage:cooldown",
  "usage:resetWindow",
]);

/** Who sent a request: the subset of chrome.runtime.MessageSender the router looks at. */
export interface Sender {
  tab?: { id?: number; incognito?: boolean };
  url?: string;
}

/** Content scripts run in claude.ai tabs; the popup is an extension page, even when opened in a tab. */
function fromPage(sender: Sender): boolean {
  return sender.tab !== undefined && !(sender.url ?? "").startsWith(chrome.runtime.getURL(""));
}

export function isRequest(msg: unknown): msg is Request {
  if (typeof msg !== "object" || msg === null) return false;
  const type = (msg as { type?: unknown }).type;
  return typeof type === "string" && Object.hasOwn(REQUEST_TYPES, type);
}

export async function buildUiState(deps: RouterDeps): Promise<UiState> {
  const s = await deps.store.load();
  const accounts = orderedAccounts(s).map(toPublic);
  const all = await deps.usage.all();
  const usage: Record<string, UsageSnapshot> = {};
  for (const a of accounts) {
    const snap = all[a.id];
    if (snap) usage[a.id] = snap;
  }
  const privateId = await deps.privateAccount?.();
  const [activity, activityDigest, serviceHealth] = await Promise.all([
    deps.tracker.getAllSummaries(),
    deps.tracker.digest(accounts.length),
    deps.serviceHealth.all(),
  ]);
  const updateInfo = (await deps.area.get(UPDATE_INFO_KEY))[UPDATE_INFO_KEY] as UiState["updateInfo"];
  const preUpdateBackupAvailable = Boolean((await deps.area.get(PRE_UPDATE_BACKUP_KEY))[PRE_UPDATE_BACKUP_KEY]);
  const lastBackupAccountIds = (await deps.area.get(LAST_BACKUP_ACCOUNT_IDS_KEY))[LAST_BACKUP_ACCOUNT_IDS_KEY];
  const backupNeedsUpdate = Array.isArray(lastBackupAccountIds) && accounts.some((account) => !lastBackupAccountIds.includes(account.id));
  return {
    ...(privateId ? { privateId } : {}),
    activity,
    activityDigest,
    serviceHealth,
    ...(updateInfo ? { updateInfo } : {}),
    preUpdateBackupAvailable,
    backupNeedsUpdate,
    accounts,
    activeId: s.activeId,
    prefs: s.prefs,
    switchingTo: deps.switcher.switchingTo,
    lastSwitch: deps.lastSwitch(),
    add: await deps.addFlow.state(),
    usage,
    error: deps.lastError(),
  };
}

export async function broadcastPush(push: Push): Promise<void> {
  await chrome.runtime.sendMessage(push).catch(() => undefined); // no popup open → nobody listens
  const tabs = await chrome.tabs.query({ url: CLAUDE_TAB_PATTERN });
  await Promise.allSettled(tabs.map((t) => (t.id === undefined ? Promise.resolve() : chrome.tabs.sendMessage(t.id, push))));
}

/**
 * Refreshes the active account's usage once no switch is running and no add flow holds the browser: until then
 * the browser's cookies may belong to a different account than the active one.
 */
export async function refreshUsage(deps: Pick<RouterDeps, "switcher" | "addFlow" | "usage">, maxAgeMs: number): Promise<boolean> {
  await deps.switcher.idle();
  if (await deps.addFlow.isWaiting()) return false;
  return deps.usage.refreshActive(maxAgeMs);
}

export function createRouter(deps: RouterDeps) {
  const ok = <T>(data: T): Reply<T> => ({ ok: true, data });
  const fail = (error: string): Reply<never> => ({ ok: false, error });
  const mutate = async (fn: () => Promise<unknown>): Promise<Reply<null>> => {
    await fn();
    await deps.broadcast();
    return ok(null);
  };
  /** The add flow and the Switcher queue separately: let a running switch finish verifying before the add flow touches cookies. */
  const afterSwitch = async (fn: () => Promise<void>): Promise<void> => {
    await deps.privateIdle?.(); // opening a private window reads the normal cookies: don't change them meanwhile
    await deps.switcher.idle();
    await fn();
  };
  const cancelPendingAdd = async (): Promise<void> => {
    if (await deps.addFlow.isWaiting()) await afterSwitch(() => deps.addFlow.cancel());
  };
  const updateToolbarBadge = async (): Promise<void> => {
    const accountId = (await deps.store.load()).activeId;
    const summary = accountId ? await deps.tracker.getSummary(accountId) : null;
    if (summary?.overSoftLimit) {
      await chrome.action.setBadgeText({ text: "!" });
      await chrome.action.setBadgeBackgroundColor({ color: "#e5484d" });
    } else {
      await deps.usage.updateBadge();
    }
  };

  async function route(req: Request, sender: Sender): Promise<Reply> {
    switch (req.type) {
      case "getState": {
        // Only the popup shows usage: refresh when it opens, not on every claude.ai page load.
        if (!fromPage(sender)) {
          void refreshUsage(deps, USAGE_MAX_AGE_MS)
            .then((fetched) => (fetched ? deps.broadcast() : undefined))
            .catch(() => console.warn("Could not refresh usage"));
        }
        return ok(await buildUiState(deps));
      }
      case "switch":
        await deps.privateIdle?.();
        await cancelPendingAdd();
        void deps.switcher.switchTo(req.accountId); // the background owns the flow; UI follows broadcasts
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
          if (req.patch.label !== undefined) await deps.store.rename(req.accountId, req.patch.label);
          if (req.patch.note !== undefined) await deps.store.setNote(req.accountId, req.patch.note);
          if (req.patch.color !== undefined) await deps.store.setColor(req.accountId, req.patch.color);
          if (req.patch.avatar !== undefined) await deps.store.setAvatar(req.accountId, req.patch.avatar);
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
        return ok(sender.tab?.incognito ? ((await deps.privateTracked?.()) ?? false) : false);
      case "private:report": {
        if (!sender.tab?.incognito || sender.tab.id === undefined) return fail("Only a private tab can report its login");
        await deps.switcher.idle();
        if ((await deps.privateReport?.(sender.tab.id, req.accountId)) === "signedOut") {
          deps.setError?.("That account is signed out — sign in again.");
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
        return ok(tabId === undefined ? null : (await deps.rescue.info(tabId)) ?? (await deps.rescue.remembered(sender.url ?? "")));
      }
      case "rescue:openAs":
        // Only the resource the sender's page shows. Not the tracked miss: that is lost when the service worker restarts.
        if (parseResourceUrl(sender.url ?? "")?.key !== req.resourceKey) return fail("Nothing to open on this tab");
        await deps.privateIdle?.();
        await cancelPendingAdd();
        void openAs(deps.store, (id) => deps.switcher.switchTo(id), req.resourceKey, req.accountId).catch(() =>
          console.warn("Open as failed"),
        );
        return ok(null);
      default:
        return fail(`Unknown request ${(req as { type: string }).type}`);
    }
  }

  return async function handle(req: Request, sender: Sender): Promise<Reply> {
    if (fromPage(sender) && !PAGE_REQUESTS.has(req.type)) return fail("Not available from a claude.ai page");
    try {
      return await route(req, sender); // await, so a rejected mutation lands in the catch instead of escaping
    } catch (e) {
      return fail(e instanceof Error ? e.message : String(e));
    }
  };
}
