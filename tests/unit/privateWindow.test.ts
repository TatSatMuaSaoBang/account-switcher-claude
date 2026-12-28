import { beforeEach, describe, expect, it, vi } from "vitest";
import * as jar from "../../src/background/cookieJar";
import { openPrivate } from "../../src/background/privateWindow";

vi.mock("../../src/background/cookieJar", () => ({ hasLiveSession: () => true, clear: vi.fn(), restore: vi.fn() }));
vi.mock("../../src/background/switcher", () => ({ saveCurrentSession: vi.fn(async () => ({})) }));

const deps = { now: () => 0, store: { get: async (id: string) => ({ id, cookies: [id] }) } } as never;
let allowed: boolean;
let windows: Set<number>;

beforeEach(() => {
  vi.mocked(jar.restore).mockReset();
  allowed = true;
  windows = new Set();
  let n = 0;
  const session: Record<string, unknown> = {};
  vi.stubGlobal("chrome", {
    extension: { isAllowedIncognitoAccess: async () => allowed },
    storage: { session: { get: async () => ({ ...session }), set: async (v: object) => void Object.assign(session, v) } },
    tabs: { query: async () => [], update: vi.fn() },
    windows: {
      create: async () => (windows.add(++n), { id: n, tabs: [{ id: n }] }),
      get: async (id: number) => { if (!windows.has(id)) throw new Error("gone"); },
      remove: async (id: number) => void windows.delete(id),
    },
    cookies: { getAllCookieStores: async () => [{ id: "0", tabIds: [] }, { id: "private", tabIds: [1, 2] }] },
  });
});

describe("openPrivate", () => {
  it("does nothing until Allow in Incognito is on", async () => {
    allowed = false;
    await expect(openPrivate(deps, "a")).rejects.toThrow("Allow in Incognito");
    expect(windows.size).toBe(0);
  });

  it("never mixes two accounts, even on two quick clicks", async () => {
    const results = await Promise.allSettled([openPrivate(deps, "a"), openPrivate(deps, "b")]);
    expect(results.map((r) => r.status)).toEqual(["fulfilled", "rejected"]);
    expect(jar.restore).toHaveBeenCalledExactlyOnceWith(["a"], 0, "private");
  });

  it("opens a second window for the same account without rewriting its cookies", async () => {
    await openPrivate(deps, "a");
    await openPrivate(deps, "a");
    expect(windows.size).toBe(2);
    expect(jar.restore).toHaveBeenCalledTimes(1);
  });

  it("closes the window if signing it in fails", async () => {
    vi.mocked(jar.restore).mockRejectedValueOnce(new Error("refused"));
    await expect(openPrivate(deps, "a")).rejects.toThrow("refused");
    expect(windows.size).toBe(0);
  });
});
