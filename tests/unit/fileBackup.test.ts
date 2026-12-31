import { beforeEach, describe, expect, it } from "vitest";
import { AccountStore } from "../../src/background/accounts";
import { buildUsageCsv, createFullBackup, restoreFullBackup } from "../../src/background/fileBackup";
import { UsageTracker } from "../../src/background/usageTracker";
import { createChromeFake, seedCookie } from "../fakes/chrome";
import { IDENTITIES, sessionCookie } from "./harness";

describe("full encrypted backups", () => {
  it("round-trips accounts, usage, and notes", async () => {
    const source = createChromeFake();
    const sourceStore = new AccountStore(source.chrome.storage.local);
    const tracker = new UsageTracker(source.chrome.storage.local, () => 1_000);
    await sourceStore.upsert(IDENTITIES.A, [sessionCookie("sk-A")], 50);
    await tracker.recordOpen(IDENTITIES.A.accountUuid);
    await source.chrome.storage.local.set({ "cas:note:universal": "shared note" });
    const text = await createFullBackup(sourceStore, source.chrome.storage.local, tracker, "correct horse", "0.3.0", 2_000);

    const target = createChromeFake();
    const targetStore = new AccountStore(target.chrome.storage.local);
    const targetTracker = new UsageTracker(target.chrome.storage.local, () => 3_000);
    const result = await restoreFullBackup(targetStore, target.chrome.storage.local, targetTracker, text, "correct horse");
    expect(result.accountsMerged).toBe(1);
    expect((await targetStore.get(IDENTITIES.A.accountUuid))?.cookies[0]?.value).toBe("sk-A");
    expect((await target.chrome.storage.local.get("cas:note:universal"))["cas:note:universal"]).toBe("shared note");
    expect((await targetTracker.getSummary(IDENTITIES.A.accountUuid))?.today.opens).toBe(1);
  });

  it("rejects a wrong passphrase and a non-full-backup file", async () => {
    const source = createChromeFake();
    const store = new AccountStore(source.chrome.storage.local);
    const tracker = new UsageTracker(source.chrome.storage.local);
    const text = await createFullBackup(store, source.chrome.storage.local, tracker, "correct horse", "0.3.0");
    await expect(restoreFullBackup(store, source.chrome.storage.local, tracker, text, "wrong")).rejects.toThrow();
    await expect(restoreFullBackup(store, source.chrome.storage.local, tracker, "{}", "correct horse")).rejects.toThrow("supported");
  });

  it("CSV export quotes commas, quotes and newlines", async () => {
    const { csvCell } = await import("../../src/background/fileBackup");
    expect(csvCell('a,"b"\nc')).toBe('"a,""b""\nc"');
  });
});
