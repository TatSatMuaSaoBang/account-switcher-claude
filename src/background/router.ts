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

export interface RouterDeps {
  store: AccountStore;
  switcher: Switcher;
  addFlow: AddAccountFlow;
  rescue: RescueTracker;
  usage: Pick<UsageService, "all" | "refreshActive" | "updateBadge" | "forget">;
  broadcast(): Promise<void>;
  openPrivate?(accountId: string): Promise<void>;
  privateIdle?(): Promise<void>;
  privateTracked?(tabId: number): Promise<boolean>;
  privateCloseAccount?(accountId: string): Promise<void>;
  privateAccountIds?(): Promise<string[]>;
  privateAccountForTab?(tabId: number): Promise<string | null>;
  privatePageCookie?(tabId: number, raw: string): Promise<void>;
  privateReport?(tabId: number, accountId: string | null): Promise<"signedOut" | "mismatch" | null>;
  setError?(message: string): void;
  lastSwitch(): UiState["lastSwitch"];
  lastError(): string | null;
}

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
  "private:cookie": true,
  "backup:export": true,
  "backup:import": true,
  "private:report": true,
  "rescue:get": true,
  "rescue:openAs": true,
};

const PAGE_REQUESTS: ReadonlySet<Request["type"]> = new Set<Request["type"]>([
  "getState",
  "rescue:get",
  "switch",
  "addAccount:start",
  "rescue:openAs",
  "private:hello",
  "private:cookie",
  "private:report",
]);

export interface Sender {
  tab?: { id?: number; incognito?: boolean };
  url?: string;
}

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
  const privateIds = (await deps.privateAccountIds?.()) ?? [];
  return {
    ...(privateIds.length ? { privateIds } : {}),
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
  await chrome.runtime.sendMessage(push).catch(() => undefined);
  const tabs = await chrome.tabs.query({ url: CLAUDE_TAB_PATTERN });
  await Promise.allSettled(tabs.map((t) => (t.id === undefined ? Promise.resolve() : chrome.tabs.sendMessage(t.id, push))));
}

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
  const afterSwitch = async (fn: () => Promise<void>): Promise<void> => {
    await deps.privateIdle?.();
    await deps.switcher.idle();
    await fn();
  };
  const cancelPendingAdd = async (): Promise<void> => {
    if (await deps.addFlow.isWaiting()) await afterSwitch(() => deps.addFlow.cancel());
  };

  async function route(req: Request, sender: Sender): Promise<Reply> {
    switch (req.type) {
      case "getState": {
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
          if (req.patch.label !== undefined) await deps.store.rename(req.accountId, req.patch.label);
          if (req.patch.note !== undefined) await deps.store.setNote(req.accountId, req.patch.note);
          if (req.patch.color !== undefined) await deps.store.setColor(req.accountId, req.patch.color);
          if (req.patch.avatar !== undefined) await deps.store.setAvatar(req.accountId, req.patch.avatar);
        });
      case "account:remove":
        return mutate(async () => {
          await deps.privateCloseAccount?.(req.accountId);
          await deps.store.remove(req.accountId);
          await deps.usage.forget(req.accountId);
        });
      case "account:reorder":
        return mutate(() => deps.store.reorder(req.order));
      case "prefs:update":
        return mutate(async () => {
          await deps.store.updatePrefs(req.patch);
          await deps.usage.updateBadge();
        });
      case "private:open":
        await deps.switcher.idle();
        await deps.openPrivate?.(req.accountId);
        return ok(null);
      case "private:hello":
        return ok(sender.tab?.id === undefined ? false : ((await deps.privateTracked?.(sender.tab.id)) ?? false));
      case "private:cookie":
        if (!sender.tab?.incognito || sender.tab.id === undefined || typeof req.raw !== "string") return fail("Only a tracked Incognito tab can update its virtual cookies");
        await deps.privatePageCookie?.(sender.tab.id, req.raw);
        return ok(null);
      case "private:report": {
        if (!sender.tab?.incognito || sender.tab.id === undefined) return fail("Only a private tab can report its login");
        await deps.switcher.idle();
        const result = await deps.privateReport?.(sender.tab.id, req.accountId);
        if (result === "signedOut") {
          deps.setError?.("That saved account session is no longer accepted — sign in again.");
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
      case "rescue:get": {
        const tabId = sender.tab?.id;
        return ok(tabId === undefined ? null : (await deps.rescue.info(tabId)) ?? (await deps.rescue.remembered(sender.url ?? "")));
      }
      case "rescue:openAs":
        if (parseResourceUrl(sender.url ?? "")?.key !== req.resourceKey) return fail("Nothing to open on this tab");
        await deps.privateIdle?.();
        await cancelPendingAdd();
        void openAs(deps.store, (id) => deps.switcher.switchTo(id), req.resourceKey, req.accountId).catch(() =>
          console.warn("Open as failed"),
        );
        return ok(null);
      default:
        return fail(\`Unknown request \${(req as { type: string }).type}\`);
    }
  }

  return async function handle(req: Request, sender: Sender): Promise<Reply> {
    if (fromPage(sender) && !PAGE_REQUESTS.has(req.type)) return fail("Not available from a claude.ai page");
    try {
      return await route(req, sender);
    } catch (e) {
      return fail(e instanceof Error ? e.message : String(e));
    }
  };
}
