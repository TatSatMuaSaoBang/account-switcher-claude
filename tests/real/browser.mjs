// A real Chromium driven over the DevTools protocol. Playwright attaches to private tabs and leaves them
// half-started, and a mocked chrome.* has no second cookie jar, so neither can test private windows.
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function until(fn, label, ms = 10_000) {
  const end = Date.now() + ms;
  let last;
  while (Date.now() < end) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (e) {
      last = e;
    }
    await sleep(100);
  }
  throw new Error(`Timed out waiting for ${label}${last ? `: ${last.message}` : ""}`);
}

async function start(binary, extension, profile) {
  const proc = spawn(binary, [
    "--headless=new", "--remote-debugging-port=0", "--no-first-run", "--no-default-browser-check", "--password-store=basic",
    ...(process.getuid?.() === 0 ? ["--no-sandbox"] : []),
    `--user-data-dir=${profile}`, `--load-extension=${extension}`, `--disable-extensions-except=${extension}`, "about:blank",
  ], { stdio: ["ignore", "ignore", "pipe"] });
  const url = await new Promise((resolve, reject) => {
    let err = "";
    proc.stderr.on("data", (d) => {
      err += d;
      const m = /DevTools listening on (ws:\S+)/.exec(err);
      if (m) resolve(m[1]);
    });
    proc.on("exit", () => reject(new Error(`Chromium exited:\n${err}`)));
  });
  const ws = new WebSocket(url);
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = reject;
  });
  let n = 0;
  const waiting = new Map();
  ws.onmessage = ({ data }) => {
    const m = JSON.parse(data);
    const w = waiting.get(m.id);
    if (!w) return;
    waiting.delete(m.id);
    if (m.error) w.reject(new Error(m.error.message));
    else w.resolve(m.result);
  };
  const send = (method, params = {}, sessionId) =>
    new Promise((resolve, reject) => {
      waiting.set(++n, { resolve, reject });
      ws.send(JSON.stringify({ id: n, method, params, sessionId }));
    });

  const targets = async () => (await send("Target.getTargets")).targetInfos;
  const attach = async (targetId) => {
    const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
    return {
      targetId,
      async eval(expression) {
        const r = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true, userGesture: true }, sessionId);
        if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
        return r.result.value;
      },
    };
  };
  const open = async (url) => {
    const { targetId } = await send("Target.createTarget", { url });
    const page = await attach(targetId);
    await until(() => page.eval("document.readyState === 'complete' && location.href !== 'about:blank'"), `page ${url}`);
    return page;
  };
  const close = async () => {
    const gone = new Promise((r) => proc.once("exit", r));
    await send("Browser.close").catch(() => proc.kill());
    await gone;
  };
  return { send, targets, attach, open, close };
}

/** Starts Chromium with the extension loaded and, unless told otherwise, "Allow in Incognito" turned on. */
export async function launch({ binary, extension, incognito = true }) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "cas-real-"));
  let browser = await start(binary, extension, profile);
  // Chromium ships extensions of its own, so look ours up by name instead of taking the first worker.
  const lookUp = async () => {
    const settings = await browser.open("chrome://extensions");
    const list = await settings.eval("new Promise((r) => chrome.developerPrivate.getExtensionsInfo(r))");
    return { settings, extensionId: list.find((e) => e.name === "Account Switcher for Claude")?.id };
  };
  await sleep(1000);
  const { settings, extensionId } = await lookUp();
  if (!extensionId) throw new Error("The extension did not load");
  if (incognito) {
    await settings.eval(`new Promise((r) => chrome.developerPrivate.updateExtensionConfiguration({ extensionId: "${extensionId}", incognitoAccess: true }, r))`);
    await sleep(1500); // let Chromium write the preference; the toggle only applies reliably after a restart
    await browser.close();
    browser = await start(binary, extension, profile);
    await sleep(1500);
  }
  const stop = async () => {
    await browser.close();
    fs.rmSync(profile, { recursive: true, force: true });
  };
  return { ...browser, extensionId, stop };
}
