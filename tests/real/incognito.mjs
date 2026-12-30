// Private windows in a real Chromium: real incognito profile, real cookie jars, real content script.
// Only claude.ai is a stand-in (below), so this does not replace the manual check on the real site.
//   pnpm test:incognito        CHROME_PATH=… picks the browser; EXT=… another build made with build:e2e
import assert from "node:assert/strict";
import http from "node:http";
import path from "node:path";
import { launch, sleep, until } from "./browser.mjs";

const ORIGIN = "http://localhost:4319";
const binary = process.env.CHROME_PATH ?? (await import("@playwright/test")).chromium.executablePath();
const extension = path.resolve(process.env.EXT ?? "dist-e2e");

const revoked = new Set();
let renewOnNextPage = false;
const requests = [];
const issuedTokens = new Set();

const server = http.createServer((req, res) => {
  const url = new URL(req.url, ORIGIN);
  const key = /sessionKey=([^;]+)/.exec(req.headers.cookie ?? "")?.[1];
  const who = key && !revoked.has(key) ? key.split("~")[0] : null;
  requests.push({ pathname: url.pathname, session: key ?? null, who });
  if (url.pathname === "/api/bootstrap") {
    res.writeHead(200, { "content-type": "application/json" });
    const account = who && {
      uuid: `u-${who}`, email_address: `${who}@x.example`, full_name: who,
      memberships: [{ organization: { uuid: `org-${who}`, capabilities: ["chat"] } }],
    };
    return res.end(JSON.stringify({ account }));
  }
  const headers = { "content-type": "text/html" };
  if (url.pathname === "/as") {
    const token = url.searchParams.get("token") ?? url.href;
    if (!issuedTokens.has(token)) {
      issuedTokens.add(token);
      headers["set-cookie"] = `sessionKey=${url.searchParams.get("u")}; Path=/; HttpOnly; Max-Age=9999`;
    }
  }
  if (renewOnNextPage && who && url.pathname === "/new") {
    renewOnNextPage = false;
    revoked.add(key); // the old value stops working, as with a rotated session
    headers["set-cookie"] = `sessionKey=${who}~renewed; Path=/; HttpOnly; Max-Age=9999`;
  }
  res.writeHead(200, headers);
  res.end(`<p>${who ?? "signed out"}</p>`);
});

/** A fresh browser with accounts alice and bob saved, and the normal window signed in as alice. */
async function setup() {
  revoked.clear();
  renewOnNextPage = false;
  issuedTokens.clear();
  const browser = await launch({ binary, extension });
  const popup = await browser.open(`chrome-extension://${browser.extensionId}/popup.html`);
  const send = (message) => popup.eval(`chrome.runtime.sendMessage(${JSON.stringify(message)})`);
  const state = async () => (await send({ type: "getState" })).data;
  const signIn = (value) =>
    popup.eval(`chrome.cookies.set({ url: "${ORIGIN}/", name: "sessionKey", value: "${value}", httpOnly: true, expirationDate: Date.now() / 1000 + 9999 })`);
  /** The session value in the normal jar ("0") or the private one. */
  const session = (where) =>
    popup.eval(`(async () => {
      const store = ${where === "normal"} ? "0" : (await chrome.cookies.getAllCookieStores()).find((s) => s.id !== "0")?.id;
      return store ? ((await chrome.cookies.getAll({ name: "sessionKey", storeId: store }))[0]?.value ?? null) : null;
    })()`);
  for (const name of ["alice", "bob"]) {
    await signIn(name);
    await send({ type: "addAccount:start" });
    await until(async () => (await state()).add.phase === "waitingLogin", "the add flow");
    await send({ type: "addAccount:cancel" });
    await until(async () => (await state()).add.phase === "idle", "the add flow to end");
  }
  await send({ type: "switch", accountId: "u-alice" });
  await until(async () => (await state()).activeId === "u-alice" && (await session("normal")) === "alice", "alice to be active");
  requests.length = 0; // Ignore the normal-window identity checks performed while adding accounts.
  const privateTabs = async () =>
    (await browser.targets()).filter((t) => t.type === "page" && t.url.startsWith(ORIGIN));
  const openWindow = (url) => popup.eval(`chrome.windows.create({ incognito: true, url: "${url}" }).then((w) => w.id)`);
  const openPrivate = (name) => send({ type: "private:open", accountId: `u-${name}` });
  const switchTo = async (name) => {
    await send({ type: "switch", accountId: `u-${name}` });
    await sleep(800);
  };
  return { browser, popup, send, state, signIn, session, privateTabs, openWindow, openPrivate, switchTo };
}

const cases = {
  async "keeps two different accounts isolated in two tabs of one Incognito window"(t) {
    assert.equal((await t.openPrivate("alice")).ok, true);
    assert.equal((await t.openPrivate("bob")).ok, true);
    await until(async () => (await t.privateTabs()).length === 2, "both private tabs");
    await until(async () =>
      requests.some((r) => r.pathname === "/api/bootstrap" && r.who === "alice") &&
      requests.some((r) => r.pathname === "/api/bootstrap" && r.who === "bob"),
    "both accounts to reach the identity endpoint");
    const targets = await t.privateTabs();
    const pages = await Promise.all(targets.map((target) => t.browser.attach(target.targetId)));
    const identities = await Promise.all(pages.map((page) => page.eval("document.body.textContent")));
    assert.deepEqual(identities.sort(), ["alice", "bob"]);
    for (let i = 0; i < pages.length; i++) {
      const identity = identities[i];
      await pages[i].eval(`localStorage.setItem("cas-probe", "${identity}"); sessionStorage.setItem("cas-probe", "${identity}"); document.cookie = "cas-probe=${identity}; Path=/";`);
    }
    const storageValues = await Promise.all(pages.map((page) => page.eval(`({ local: localStorage.getItem("cas-probe"), session: sessionStorage.getItem("cas-probe"), cookie: document.cookie })`)));
    assert.deepEqual(storageValues.map((v) => v.local).sort(), ["alice", "bob"]);
    assert.deepEqual(storageValues.map((v) => v.session).sort(), ["alice", "bob"]);
    assert.deepEqual(storageValues.map((v) => /cas-probe=([^;]+)/.exec(v.cookie)?.[1]).sort(), ["alice", "bob"]);
    assert.equal(await t.session("private"), null, "account cookies must not enter Chrome's shared Incognito jar");
    assert.equal(await t.session("normal"), "alice");
  },

  async "persists a rotated session without writing it to the shared Incognito cookie jar"(t) {
    renewOnNextPage = true;
    await t.openPrivate("alice");
    await until(async () => requests.some((r) => r.pathname === "/new" && r.session === "alice~renewed"), "the initial cookie rotation");
    const [target] = await until(async () => {
      const tabs = await t.privateTabs();
      return tabs.length === 1 && tabs;
    }, "Alice's isolated tab");
    const privatePage = await t.browser.attach(target.targetId);
    const beforeReload = requests.length;
    await privatePage.eval("location.reload()");
    await until(async () => requests.slice(beforeReload).some((r) => r.pathname === "/new" && r.session === "alice~renewed"), "the rotated cookie on the next navigation");
    await sleep(1000);
    await t.switchTo("bob");
    await t.switchTo("alice");
    await until(async () => (await t.session("normal")) === "alice~renewed", "the rotated session to be saved to Alice's profile", 8000);
    assert.equal(await t.session("private"), null);
    assert.equal((await t.state()).error, null);
  },

  async "opens an account in a new tab beside an untracked private window"(t) {
    await t.openWindow(`${ORIGIN}/login`);
    await until(async () => (await t.privateTabs()).length === 1, "the user's private tab");
    const reply = await t.openPrivate("bob");
    assert.equal(reply.ok, true, reply.error);
    await until(async () => (await t.privateTabs()).length === 2, "the account's private tab");
    await until(async () => requests.some((r) => r.pathname === "/api/bootstrap" && r.who === "bob"), "Bob's private identity check");
  },

  async "does not switch the normal window from a popup opened in a private window"(t) {
    await t.openPrivate("bob");
    const windowId = await t.popup.eval("chrome.windows.getAll().then((all) => all.find((w) => w.incognito).id)");
    await sleep(800);
    await t.popup.eval(`chrome.windows.update(${windowId}, { focused: true }).then(() => chrome.action.openPopup({ windowId: ${windowId} }))`);
    const target = await until(
      async () => (await t.browser.targets()).find((x) => x.url.endsWith("popup.html") && x.targetId !== t.popup.targetId),
      "the private window's popup",
    );
    const privatePopup = await t.browser.attach(target.targetId);
    await until(() => privatePopup.eval("document.querySelector('#app').children.length > 0"), "the popup to draw");
    await privatePopup.eval("document.querySelector('[data-action=switch][data-id=u-bob]')?.click()");
    await sleep(1200);
    assert.equal(await t.session("normal"), "alice");
  },

  async "restores the assigned account if a tab receives a different login"(t) {
    await t.openPrivate("bob");
    const [target] = await until(async () => {
      const tabs = await t.privateTabs();
      return tabs.length === 1 && tabs;
    }, "Bob's private tab");
    const tab = await t.browser.attach(target.targetId);
    await sleep(800);
    const beforeMismatch = requests.length;
    await tab.eval(`location.href = "/as?u=carol&token=mismatch-once"`);
    await until(async () => requests.slice(beforeMismatch).some((r) => r.pathname === "/api/bootstrap" && r.who === "bob"), "the assigned account to be restored");
    await until(async () => (await t.privateTabs()).length === 1, "the private tab to remain open");
    const current = await (await t.browser.attach((await t.privateTabs())[0].targetId)).eval("document.body.textContent");
    assert.equal(current, "bob");
    const second = await t.openPrivate("bob");
    assert.equal(second.ok, true, second.error);
    assert.deepEqual((await t.state()).accounts.map((a) => a.id).sort(), ["u-alice", "u-bob"]);
  },

  async "says so when the saved session no longer works"(t) {
    revoked.add("bob");
    await t.openPrivate("bob");
    await until(async () => (await t.state()).accounts.find((a) => a.id === "u-bob").status === "signedOut", "bob to show signed out", 5000);
  },

  async "asks nothing in private windows it never signed in"(t) {
    requests.length = 0;
    await t.openWindow(`${ORIGIN}/login`);
    await sleep(2000);
    assert.equal(requests.filter((r) => r.pathname === "/api/bootstrap").length, 0);
  },

  async "forgets its private login once every private window is closed"(t) {
    await t.openPrivate("bob");
    const windowId = await t.popup.eval("chrome.windows.getAll().then((all) => all.find((w) => w.incognito).id)");
    await sleep(800);
    await t.popup.eval(`chrome.windows.remove(${windowId})`);
    await sleep(800);
    requests.length = 0;
    await t.openWindow(`${ORIGIN}/login`);
    await sleep(2000);
    assert.equal(requests.filter((r) => r.pathname === "/api/bootstrap").length, 0);
  },
};

await new Promise((resolve) => server.listen(4319, resolve));
let failed = 0;
for (const [name, run] of Object.entries(cases)) {
  let t;
  try {
    t = await setup();
    await run(t);
    console.log(`  ok    ${name}`);
  } catch (e) {
    failed++;
    console.log(`  FAIL  ${name}\n        ${e.message.split("\n")[0]}`);
  } finally {
    await t?.browser.stop();
  }
}
server.close();
console.log(`${Object.keys(cases).length - failed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
