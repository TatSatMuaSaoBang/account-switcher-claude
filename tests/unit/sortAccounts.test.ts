import { describe, expect, it } from "vitest";
import type { PublicAccount } from "../../src/shared/types";
import type { UsageSummary } from "../../src/background/usageTracker";
import { filterAccounts, sortAccounts } from "../../src/background/sortAccounts";

const account = (id: string, label: string, email = label.toLowerCase() + "@example.com"): PublicAccount => ({
  id, label, email, name: label, color: 0, plan: "Pro", orgUuid: "org", savedAt: 1, status: "ok",
});
const usage = (id: string, patch: Partial<UsageSummary> = {}): UsageSummary => ({
  accountId: id,
  today: { day: "2026-11-02", firstOpenedAt: null, lastOpenedAt: null, activeMs: 0, opens: 0, switches: 0, requests: 0 },
  history: {}, window: null, cooldownUntil: null, pinned: false, dailyLimitMs: null, tags: [],
  activeMsToday: 0, status: "unused", overSoftLimit: false,
  ...patch,
});

describe("sortAccounts", () => {
  const accounts = [account("a", "Alpha"), account("b", "Beta"), account("c", "Gamma")];
  const data: Record<string, UsageSummary> = {
    a: usage("a", { pinned: true, activeMsToday: 60_000 }),
    b: usage("b", { activeMsToday: 120_000, today: { ...usage("b").today, firstOpenedAt: 10 } }),
    c: usage("c"),
  };

  it("floats pinned accounts in all automatic sort modes", () => {
    for (const mode of ["freshFirst", "leastUsed", "mostUsed", "recent", "firstOpened", "cooldownSoon", "label", "plan"] as const) {
      expect(sortAccounts(accounts, data, mode)[0]?.id).toBe("a");
    }
  });

  it("keeps manual order unchanged and sorts fresh accounts first", () => {
    expect(sortAccounts(accounts, data, "manual").map((a) => a.id)).toEqual(["a", "b", "c"]);
    expect(sortAccounts(accounts, data, "freshFirst").map((a) => a.id)).toEqual(["a", "c", "b"]);
  });

  it("filters by used/unused, tags and case-insensitive search", () => {
    expect(filterAccounts(accounts, data, { chip: "unused" }).map((a) => a.id)).toEqual(["a", "c"]);
    expect(filterAccounts(accounts, data, { chip: "used" }).map((a) => a.id)).toEqual(["b"]);
    expect(filterAccounts([account("a", "Alpha")], { a: usage("a", { tags: ["Coding"] }) }, { tag: "coding", query: "ALPHA" })).toHaveLength(1);
  });
});
