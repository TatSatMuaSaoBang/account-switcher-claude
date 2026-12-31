import { describe, expect, it } from "vitest";
import { UsageTracker, USAGE_TRACKER_KEY, localDay, MAX_ACTIVE_DELTA_MS } from "../../src/background/usageTracker";
import { installChromeFake } from "../fakes/chrome";

describe("UsageTracker", () => {
  it("clamps a sleep gap to two minutes instead of counting the whole gap", async () => {
    const fake = installChromeFake();
    let now = new Date(2026, 10, 2, 10, 0).getTime();
    const tracker = new UsageTracker(fake.chrome.storage.local, () => now);
    await tracker.setActive("acct-a", 10);
    now += 3 * 60_000;
    await tracker.flushActive();
    expect((await tracker.getSummary("acct-a"))?.activeMsToday).toBe(MAX_ACTIVE_DELTA_MS);
  });

  it("rolls today into the seven-day history at local midnight", async () => {
    const fake = installChromeFake();
    let now = new Date(2026, 10, 2, 23, 59).getTime();
    const tracker = new UsageTracker(fake.chrome.storage.local, () => now);
    await tracker.recordOpen("acct-a");
    now = new Date(2026, 10, 3, 0, 1).getTime();
    const summary = await tracker.getSummary("acct-a");
    expect(summary?.today.day).toBe(localDay(now));
    expect(summary?.history["2026-11-02"]?.opens).toBe(1);
    expect(summary?.today.opens).toBe(0);
  });

  it("stops counting when the active tab closes", async () => {
    const fake = installChromeFake();
    let now = new Date(2026, 10, 2, 10, 0).getTime();
    const tracker = new UsageTracker(fake.chrome.storage.local, () => now);
    await tracker.setActive("acct-a", 10);
    now += 60_000;
    await tracker.clearActiveTab(10);
    now += 5 * 60_000;
    await tracker.flushActive();
    expect((await tracker.getSummary("acct-a"))?.activeMsToday).toBe(60_000);
  });

  it("flushes active dwell before returning a backup snapshot", async () => {
    const fake = installChromeFake();
    let now = new Date(2026, 10, 2, 10, 0).getTime();
    const tracker = new UsageTracker(fake.chrome.storage.local, () => now);
    await tracker.setActive("acct-a", 10);
    now += 45_000;
    const snapshot = await tracker.exportState();
    expect(snapshot.accounts["acct-a"]?.today.activeMs).toBe(45_000);
  });

  it("clears future/corrupt rolling-window timestamps on read", async () => {
    const fake = installChromeFake();
    const now = new Date(2026, 10, 2, 10, 0).getTime();
    const tracker = new UsageTracker(fake.chrome.storage.local, () => now);
    await fake.chrome.storage.local.set({
      [USAGE_TRACKER_KEY]: {
        version: 1,
        active: null,
        accounts: {
          "acct-a": {
            today: { day: localDay(now), firstOpenedAt: now, lastOpenedAt: now, activeMs: 0, opens: 1, switches: 0, requests: 0 },
            history: {},
            window: { startedAt: now + 5 * 60_000, resetAt: now + 5 * 60_000 + 60_000, count: 9 },
            cooldownUntil: now + 60_000,
            pinned: false,
            dailyLimitMs: null,
            tags: [],
          },
        },
      },
    });
    expect((await tracker.getSummary("acct-a"))?.window).toBeNull();
  });

  it("clears expired cooldowns and applies metadata", async () => {
    const fake = installChromeFake();
    let now = new Date(2026, 10, 2, 10, 0).getTime();
    const tracker = new UsageTracker(fake.chrome.storage.local, () => now);
    await tracker.setCooldown("acct-a", 60_000);
    await tracker.setMeta("acct-a", { pinned: true, tags: ["Coding", "Backup"], dailyLimitMs: 3_600_000 });
    expect((await tracker.getSummary("acct-a"))?.status).toBe("cooldown");
    now += 61_000;
    const summary = await tracker.getSummary("acct-a");
    expect(summary?.cooldownUntil).toBeNull();
    expect(summary?.pinned).toBe(true);
    expect(summary?.tags).toEqual(["Coding", "Backup"]);
    expect(summary?.dailyLimitMs).toBe(3_600_000);
  });
});
