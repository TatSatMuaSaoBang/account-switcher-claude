import { describe, expect, it } from "vitest";
import { compareVersions, createPreUpdateBackup, restorePreUpdateBackup, runMigrations, checkLatestRelease } from "../../src/background/updater";
import { createChromeFake } from "../fakes/chrome";

describe("extension updater helpers", () => {
  it("compares semantic release versions", () => {
    expect(compareVersions("v1.3.0", "1.2.9")).toBe(1);
    expect(compareVersions("1.2.0", "1.2.0")).toBe(0);
    expect(compareVersions("1.1.9", "1.2.0")).toBe(-1);
  });

  it("snapshots extension data and restores it", async () => {
    const fake = createChromeFake();
    await fake.chrome.storage.local.set({ "cas:state": { version: 1, marker: "before" }, "cas:usage:v1": { marker: 1 } });
    await createPreUpdateBackup(fake.chrome.storage.local, "0.2.1", 123);
    await fake.chrome.storage.local.set({ "cas:state": { version: 1, marker: "after" }, "cas:new": true });
    expect(await restorePreUpdateBackup(fake.chrome.storage.local)).toBe(true);
    expect((await fake.chrome.storage.local.get("cas:state"))["cas:state"]).toEqual({ version: 1, marker: "before" });
    expect((await fake.chrome.storage.local.get("cas:new"))["cas:new"]).toBeUndefined();
  });

  it("runs migrations idempotently", async () => {
    const fake = createChromeFake();
    expect(await runMigrations(fake.chrome.storage.local)).toBe(1);
    expect(await runMigrations(fake.chrome.storage.local)).toBe(1);
    expect((await fake.chrome.storage.local.get("cas:usage:v1"))["cas:usage:v1"]).toMatchObject({ version: 1, accounts: {} });
  });

  it("checks the latest GitHub release without changing the installed version", async () => {
    const fake = createChromeFake();
    const result = await checkLatestRelease(fake.chrome.storage.local, "1.0.0", async () => new Response(
      JSON.stringify({ tag_name: "v1.2.0", html_url: "https://github.com/TatSatMuaSaoBang/account-switcher-claude/releases/tag/v1.2.0" }),
      { status: 200, headers: { "content-type": "application/json" } },
    ), 500);
    expect(result.updateAvailable).toBe(true);
    expect(result.currentVersion).toBe("1.0.0");
  });
});
