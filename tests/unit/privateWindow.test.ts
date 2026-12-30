import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  openPrivate,
  privateCloseAccount,
  privateAccountIds,
  privateIdle,
  privateReport,
  privateTracked,
  rehydratePrivateTabs,
} from "../../src/background/privateWindow";
import { IDENTITIES, createHarness, saveAccount, type Harness } from "./harness";

const A = IDENTITIES.A.accountUuid;
const B = IDENTITIES.B.accountUuid;
let h: Harness;

beforeEach(async () => {
  h = await createHarness();
  await saveAccount(h, "A");
  await saveAccount(h, "B");
});

const privateTabs = () => [...h.fake.tabMap.values()].filter((tab) => tab.incognito);
const savedSession = async (id: string) =>
  (await h.store.get(id))!.cookies.find((cookie) => cookie.name === "sessionKey")?.value;

describe("per-tab private containers", () => {
  it("requires Incognito access before opening a private tab", async () => {
    h.fake.incognitoAccess.allowed = false;
    await expect(openPrivate(h.deps, A)).rejects.toThrow("Allow in Incognito");
    expect(privateTabs()).toHaveLength(0);
  });

  it("opens two accounts in separate tabs in the same Incognito window", async () => {
    await openPrivate(h.deps, A);
    await openPrivate(h.deps, B);

    const tabs = privateTabs();
    expect(tabs).toHaveLength(2);
    expect(tabs[0]!.windowId).toBe(tabs[1]!.windowId);
    expect(await privateTracked(tabs[0]!.id)).toBe(true);
    expect(await privateTracked(tabs[1]!.id)).toBe(true);
    expect(await privateAccountIds()).toEqual(expect.arrayContaining([A, B]));
    expect(h.fake.debuggerAttached.has(tabs[0]!.id)).toBe(true);
    expect(h.fake.debuggerAttached.has(tabs[1]!.id)).toBe(true);
  });

  it("sends each tab's own session cookie on outbound requests", async () => {
    await openPrivate(h.deps, A);
    await openPrivate(h.deps, B);
    const [tabA, tabB] = privateTabs();

    h.fake.debuggerOnEvent.emit(
      { tabId: tabA!.id },
      "Fetch.requestPaused",
      { requestId: "request-a", request: { url: "https://claude.ai/api/bootstrap", headers: { accept: "application/json" } } },
    );
    h.fake.debuggerOnEvent.emit(
      { tabId: tabB!.id },
      "Fetch.requestPaused",
      { requestId: "request-b", request: { url: "https://claude.ai/api/bootstrap", headers: { accept: "application/json" } } },
    );

    await vi.waitFor(() => {
      const a = h.fake.debuggerCommands.find((x) => x.method === "Fetch.continueRequest" && (x.params as { requestId?: string }).requestId === "request-a");
      const b = h.fake.debuggerCommands.find((x) => x.method === "Fetch.continueRequest" && (x.params as { requestId?: string }).requestId === "request-b");
      expect((a?.params as { headers?: { name: string; value: string }[] })?.headers).toEqual(
        expect.arrayContaining([expect.objectContaining({ name: "Cookie", value: expect.stringContaining("sessionKey=sk-A") })]),
      );
      expect((b?.params as { headers?: { name: string; value: string }[] })?.headers).toEqual(
        expect.arrayContaining([expect.objectContaining({ name: "Cookie", value: expect.stringContaining("sessionKey=sk-B") })]),
      );
    });
  });

  it("captures rotated account cookies per tab and strips Set-Cookie from the shared jar", async () => {
    await openPrivate(h.deps, A);
    await openPrivate(h.deps, B);
    const [tabA] = privateTabs();

    h.fake.debuggerOnEvent.emit(
      { tabId: tabA!.id },
      "Fetch.requestPaused",
      {
        requestId: "rotate-a",
        request: { url: "https://claude.ai/api/bootstrap", headers: {} },
        responseStatusCode: 200,
        responseHeaders: [
          { name: "content-type", value: "application/json" },
          { name: "set-cookie", value: "sessionKey=sk-A-rotated; Path=/; Domain=.claude.ai; Secure; HttpOnly" },
        ],
      },
    );

    await vi.waitFor(() => {
      const continued = h.fake.debuggerCommands.find((x) => x.method === "Fetch.continueResponse" && (x.params as { requestId?: string }).requestId === "rotate-a");
      expect(continued).toBeDefined();
      expect((continued!.params as { responseHeaders?: { name: string }[] }).responseHeaders).toEqual([
        { name: "content-type", value: "application/json" },
      ]);
    });

    await privateReport(h.deps, tabA!.id, A);
    expect(await savedSession(A)).toBe("sk-A-rotated");
    expect(await savedSession(B)).toBe("sk-B");
  });

  it("keeps Cloudflare challenge cookies in the browser's shared private store", async () => {
    await openPrivate(h.deps, A);
    const [tab] = privateTabs();

    h.fake.debuggerOnEvent.emit(
      { tabId: tab!.id },
      "Fetch.requestPaused",
      {
        requestId: "cf-rotation",
        request: { url: "https://claude.ai/api/bootstrap", headers: {} },
        responseStatusCode: 200,
        responseHeaders: [
          { name: "set-cookie", value: "cf_clearance=cf-next; Path=/; Domain=.claude.ai; Secure; HttpOnly" },
        ],
      },
    );

    await vi.waitFor(() => {
      const continued = h.fake.debuggerCommands.find((x) => x.method === "Fetch.continueResponse" && (x.params as { requestId?: string }).requestId === "cf-rotation");
      expect(continued).toBeDefined();
      expect((continued!.params as { responseHeaders?: { name: string }[] }).responseHeaders).toEqual([
        expect.objectContaining({ name: "set-cookie" }),
      ]);
    });
  });

  it("reuses an existing debugger session when rehydrating after a worker restart", async () => {
    await openPrivate(h.deps, A);
    const [tab] = privateTabs();
    const attachesBefore = h.fake.debuggerCommands.filter((command) => command.method === "Page.enable").length;
    await rehydratePrivateTabs(h.deps);
    expect(h.fake.debuggerAttached.has(tab!.id)).toBe(true);
    expect(h.fake.debuggerCommands.filter((command) => command.method === "Page.enable").length).toBeGreaterThan(attachesBefore);
    expect(await privateTracked(tab!.id)).toBe(true);
  });

  it("closes only tabs belonging to an account when that account is removed", async () => {
    await openPrivate(h.deps, A);
    await openPrivate(h.deps, B);
    const [tabA, tabB] = privateTabs();
    await privateCloseAccount(h.deps, A);
    await privateIdle();
    expect(await privateTracked(tabA!.id)).toBe(false);
    expect(await privateTracked(tabB!.id)).toBe(true);
    expect(h.fake.debuggerAttached.has(tabA!.id)).toBe(false);
    expect(h.fake.debuggerAttached.has(tabB!.id)).toBe(true);
    expect(await privateAccountIds()).toEqual([B]);
  });

  it("closes the tab if its debugger session is canceled by the user", async () => {
    await openPrivate(h.deps, A);
    const [tab] = privateTabs();
    h.fake.debuggerOnDetach.emit({ tabId: tab!.id }, "canceled_by_user");
    await vi.waitFor(() => expect(h.fake.tabMap.has(tab!.id)).toBe(false));
    await privateIdle();
    expect(await privateTracked(tab!.id)).toBe(false);
  });

  it("removes a tab's container when that tab closes", async () => {
    await openPrivate(h.deps, A);
    const [tab] = privateTabs();
    await h.fake.api.tabs.remove(tab!.id);
    await privateIdle();
    expect(await privateTracked(tab!.id)).toBe(false);
    expect(await privateAccountIds()).toEqual([]);
  });
});
