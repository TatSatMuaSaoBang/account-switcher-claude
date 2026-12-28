import { beforeEach, describe, expect, it } from "vitest";
import { onPrivateCookieChanged, onWindowRemoved, openPrivate, privateReport, privateTracked } from "../../src/background/privateWindow";
import { PRIVATE_STORE } from "../fakes/chrome";
import { IDENTITIES, browserAs, createHarness, currentSession, saveAccount, sessionCookie, type Harness } from "./harness";

const A = IDENTITIES.A.accountUuid;
const B = IDENTITIES.B.accountUuid;
let h: Harness;

beforeEach(async () => {
  h = await createHarness();
  await saveAccount(h, "A");
  await saveAccount(h, "B");
});

const privateSession = async () => (await h.fake.api.cookies.getAll({ name: "sessionKey", storeId: PRIVATE_STORE }))[0]?.value;
/** The user's own private window, or claude.ai inside ours. */
const setPrivateSession = (value: string) =>
  h.fake.api.cookies.set({ url: "https://claude.ai/", domain: ".claude.ai", name: "sessionKey", value, secure: true, storeId: PRIVATE_STORE });
const privateTab = () => [...h.fake.tabMap.values()].filter((t) => t.incognito).at(-1)!;
const windows = async () => (await h.fake.api.windows.getAll()).filter((w) => w.incognito);
const savedSession = async (id: string) => (await h.store.get(id))!.cookies.find((c) => c.name === "sessionKey")?.value;
const report = (holder: string | null) => privateReport(h.deps, privateTab().id, holder);

describe("openPrivate", () => {
  it("does nothing until Allow in Incognito is on", async () => {
    h.fake.incognitoAccess.allowed = false;
    await expect(openPrivate(h.deps, A)).rejects.toThrow("Allow in Incognito");
    expect(await windows()).toHaveLength(0);
  });

  it("signs the private jar in and leaves the normal one alone", async () => {
    await browserAs(h, "sk-C");
    await openPrivate(h.deps, A);
    expect(await privateSession()).toBe("sk-A");
    expect(await currentSession(h)).toBe("sk-C");
  });

  it("never mixes two accounts, even on two quick clicks", async () => {
    const results = await Promise.allSettled([openPrivate(h.deps, A), openPrivate(h.deps, B)]);
    expect(results.map((r) => r.status)).toEqual(["fulfilled", "rejected"]);
    expect(await privateSession()).toBe("sk-A");
  });

  it("opens a second window for the same account without rewriting its cookies", async () => {
    await openPrivate(h.deps, A);
    await setPrivateSession("sk-A-newer");
    await openPrivate(h.deps, A);
    expect(await windows()).toHaveLength(2);
    expect(await privateSession()).toBe("sk-A-newer");
  });

  it("is not blocked by a signed-out private claude.ai window the user opened", async () => {
    await h.fake.api.windows.create({ incognito: true, url: "https://claude.ai/login" });
    await openPrivate(h.deps, A);
    expect(await privateSession()).toBe("sk-A");
  });

  it("is blocked by a login the user made in their own private window", async () => {
    await h.fake.api.windows.create({ incognito: true, url: "https://claude.ai/new" });
    await setPrivateSession("sk-C");
    await expect(openPrivate(h.deps, A)).rejects.toThrow("Close your private claude.ai window");
    expect(await privateSession()).toBe("sk-C");
  });

  it("closes the window if signing it in fails", async () => {
    h.fake.api.cookies.set = async () => null;
    await expect(openPrivate(h.deps, A)).rejects.toThrow("refused");
    expect(await windows()).toHaveLength(0);
  });
});

describe("privateReport", () => {
  beforeEach(() => openPrivate(h.deps, A));

  it("saves a session renewed in the private window", async () => {
    await setPrivateSession("sk-A-renewed");
    await report(A);
    expect(await savedSession(A)).toBe("sk-A-renewed");
  });

  it("hands the renewed session to a normal window using the same login", async () => {
    await browserAs(h, "sk-A");
    await setPrivateSession("sk-A-renewed");
    await report(A);
    expect(await currentSession(h)).toBe("sk-A-renewed");
  });

  it("leaves a normal window on another login alone", async () => {
    await browserAs(h, "sk-B");
    await setPrivateSession("sk-A-renewed");
    await report(A);
    expect(await currentSession(h)).toBe("sk-B");
  });

  it("does not replace a newer saved session", async () => {
    await h.store.setCookies(A, [sessionCookie("sk-A-newest")], h.now.value);
    await setPrivateSession("sk-A-renewed");
    await report(A);
    expect(await savedSession(A)).toBe("sk-A-newest");
  });

  it("never saves someone else's login, and no longer passes it off as this account", async () => {
    await setPrivateSession("sk-B-private");
    await report(B);
    expect(await savedSession(A)).toBe("sk-A");
    expect(await savedSession(B)).toBe("sk-B");
    await expect(openPrivate(h.deps, A)).rejects.toThrow("Close your private claude.ai window");
  });

  it("marks the account signed out when claude.ai refuses the saved session", async () => {
    expect(await report(null)).toBe("signedOut");
    expect((await h.store.get(A))!.status).toBe("signedOut");
    await openPrivate(h.deps, B); // nothing left to protect in that jar
    expect(await privateSession()).toBe("sk-B");
  });

  it("ignores tabs outside the private jar", async () => {
    const normal = h.fake.addTab("https://claude.ai/new");
    expect(await privateReport(h.deps, normal.id, null)).toBeNull();
    expect((await h.store.get(A))!.status).toBe("ok");
  });

  it("asks private tabs again when the session changes without a page load", async () => {
    await setPrivateSession("sk-A-renewed");
    await onPrivateCookieChanged({ removed: false, cookie: { name: "sessionKey", storeId: PRIVATE_STORE } });
    expect(h.fake.sentToTabs).toEqual([{ tabId: privateTab().id, message: { type: "private:check" } }]);
  });

  it("forgets the login when the last private window closes", async () => {
    expect(await privateTracked()).toBe(true);
    await h.fake.api.windows.remove(privateTab().windowId);
    await onWindowRemoved();
    expect(await privateTracked()).toBe(false);
  });
});
