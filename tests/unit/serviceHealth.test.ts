import { describe, expect, it } from "vitest";
import { parseRetryAfter, ServiceHealthTracker } from "../../src/background/serviceHealth";
import { createChromeFake } from "../fakes/chrome";

describe("ServiceHealthTracker", () => {
  it("parses both delta-seconds and HTTP-date Retry-After values", () => {
    const now = Date.parse("2026-11-02T10:00:00Z");
    expect(parseRetryAfter("120", now)).toBe(now + 120_000);
    expect(parseRetryAfter("Mon, 02 Nov 2026 10:05:00 GMT", now)).toBe(now + 300_000);
    expect(parseRetryAfter("nonsense", now)).toBeNull();
  });

  it("stores explicit 429 cooldown and clears it after expiry", async () => {
    const fake = createChromeFake();
    let now = 10_000;
    const health = new ServiceHealthTracker(fake.chrome.storage.local, () => now);
    await health.record("acct-a", 429, [{ name: "Retry-After", value: "60" }]);
    expect((await health.all())["acct-a"]?.retryAfter).toBe(now + 60_000);
    now += 61_000;
    expect((await health.all())["acct-a"]?.retryAfter).toBeNull();
  });
});
