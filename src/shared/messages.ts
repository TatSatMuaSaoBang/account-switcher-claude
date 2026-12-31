import type { AccountUsageRecord, } from "../background/usageTracker";
import type { Prefs, RescueInfo, UiState } from "./types";

/** UI → background. */
export type Request =
  | { type: "getState" }
  | { type: "switch"; accountId: string }
  | { type: "addAccount:start"; targetAccountId?: string }
  | { type: "addAccount:cancel" }
  | { type: "addAccount:resolveMismatch"; addAsNew: boolean }
  | { type: "addAccount:dismiss" }
  | { type: "account:update"; accountId: string; patch: { label?: string; color?: number; note?: string; avatar?: string | null } }
  | { type: "account:remove"; accountId: string }
  | { type: "account:reorder"; order: string[] }
  | { type: "prefs:update"; patch: Partial<Prefs> }
  | { type: "private:open"; accountId: string }
  | { type: "private:hello" }
  | { type: "backup:export"; passphrase: string }
  | { type: "backup:import"; passphrase: string; data: string }
  | { type: "usage:getAll" }
  | { type: "usage:cooldown"; accountId: string; durationMs: number | null }
  | { type: "usage:resetWindow"; accountId: string }
  | { type: "usage:setMeta"; accountId: string; patch: Partial<Pick<AccountUsageRecord, "pinned" | "dailyLimitMs" | "tags" | "defaultUrl">> }
  | { type: "backup:exportFull"; passphrase: string }
  | { type: "backup:importFull"; passphrase: string; data: string }
  | { type: "backup:exportCsv" }
  | { type: "update:check" }
  | { type: "update:restorePreUpdate" }
  | { type: "private:report"; accountId: string | null }
  | { type: "rescue:get" }
  | { type: "rescue:openAs"; accountId: string; resourceKey: string };

/** Background → UI broadcasts. */
export type Push = { type: "state"; state: UiState } | { type: "rescue:show"; rescue: RescueInfo } | { type: "private:check" };

export type Reply<T = unknown> = { ok: true; data: T } | { ok: false; error: string };

export async function sendToBackground<T = unknown>(req: Request): Promise<T> {
  const reply = (await chrome.runtime.sendMessage(req)) as Reply<T> | undefined;
  if (!reply) throw new Error("No reply from the extension background");
  if (!reply.ok) throw new Error(reply.error);
  return reply.data;
}
