"use strict";
(() => {
  // src/shared/messages.ts
  async function sendToBackground(req) {
    const reply = await chrome.runtime.sendMessage(req);
    if (!reply) throw new Error("No reply from the extension background");
    if (!reply.ok) throw new Error(reply.error);
    return reply.data;
  }

  // src/content/chatPanel.ts
  var panel = null;
  var panelRoot = null;
  var motion = [{ opacity: 0, transform: "translateY(40px) scale(.6)" }, { opacity: 1, transform: "none" }];
  var ms = () => matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 160;
  var showPanel = () => {
    panel.getAnimations().forEach((a) => a.cancel());
    panel.hidden = false;
    panelRoot.querySelector(".cas-switch")?.setAttribute("data-panel", "");
    placePanel();
    panel.animate(motion, { duration: ms() * 2, easing: "cubic-bezier(.2,.9,.3,1.15)" });
  };
  var hidePanel = () => {
    if (!panel || panel.hidden) return;
    const el = panel;
    panelRoot.querySelector(".cas-switch")?.removeAttribute("data-panel");
    el.animate([...motion].reverse(), { duration: ms(), easing: "ease-in" }).finished.then(() => el.hidden = true).catch(() => void 0);
  };
  addEventListener("pointerdown", (e) => {
    if (panel && !e.composedPath().includes(panelRoot.host)) hidePanel();
  }, true);
  var placePanel = () => {
    const w = Math.min(Math.max(400, innerWidth / 4), innerWidth - 16), h = Math.min(Math.max(560, innerHeight * .75), innerHeight - 16);
    const r = panelRoot.querySelector(".pill")?.getBoundingClientRect();
    const at = r && r.width ? r : { top: innerHeight - 90, bottom: innerHeight - 44, right: innerWidth - 20 };
    const fit = (v, max) => Math.max(8, Math.min(v, max - 8));
    panel.style.cssText = `transform-origin:bottom right;position:fixed;z-index:2147483647;border:1px solid rgba(128,128,128,.28);box-sizing:border-box;border-radius:20px;box-shadow:0 16px 40px rgba(0,0,0,.35);width:${w}px;height:${h}px;` + `left:${fit(at.right - w, innerWidth - w)}px;top:${fit(at.top > innerHeight / 2 ? at.top - h - 8 : at.bottom + 8, innerHeight - h)}px`;
  };
  function togglePanel(pick = "", incognito = chrome.extension?.inIncognitoContext) {
    if (!panelRoot || !chrome.runtime?.id) return;
    if (panel && !pick) {
      if (!panel.hidden) hidePanel();
      else {
        showPanel();
        panel.contentWindow?.postMessage("cas-open", "*");
      }
      return;
    }
    panel?.remove();
    const frame = panel = document.createElement("iframe");
    frame.title = "Chat with Claude";
    panelRoot.appendChild(frame);
    showPanel();
    const port = chrome.runtime.connect({ name: "cas-token" });
    port.onMessage.addListener(({ token }) => {
      frame.src = `${chrome.runtime.getURL("chat.html")}#${token}:${pick}:${incognito ? 1 : ""}`;
      port.disconnect();
    });
  }
  addEventListener("message", (e) => {
    if (panel && e.source === panel.contentWindow && e.data === "cas-close") hidePanel();
  });

  // src/content/bubbleClient.ts
  var ask = (msg) => chrome.runtime.sendMessage(msg);
  var quiet = (msg) => void ask(msg).catch(() => void 0);
  var bubbleExtras = {
    onMove: (pos) => quiet({ cas: "bubble:move", pos }),
    onSeen: () => quiet({ cas: "bubble:seen" }),
    onChat: (finished) => void ask({ cas: "bubble:chat", finished }).then((v) => togglePanel(v?.pick, v?.incognito)).catch(() => void 0),
    connect(view, refresh) {
      chrome.runtime.onMessage.addListener((msg) => {
        const push = msg;
        if (push?.cas === "bubble:view") view.setBubble(push.view);
        else if (push?.cas === "bubble:refresh") refresh?.();
        else if (push?.cas === "panel:toggle") togglePanel();
        return false;
      });
      void ask({ cas: "bubble:get" }).then((v) => v && view.setBubble(v)).catch(() => void 0);
    }
  };

  // src/content/styles.ts
  var CONTENT_CSS = `
:host { all: initial; font-family: inherit; font-size: 13px; line-height: 1.4; color-scheme: light dark;
  --cas-bg: #faf9f5; --cas-surface: #f5f4ed; --cas-surface-2: #f0eee6; --cas-border: rgba(31,30,29,.14);
  --cas-text: #141413; --cas-muted: #73726c; --cas-claude: #c96442; --cas-err: #c4314b; }
@media (prefers-color-scheme: dark) { :host { --cas-bg: #262624; --cas-surface: #1f1e1d; --cas-surface-2: #30302e;
  --cas-border: rgba(222,220,209,.14); --cas-text: #faf9f5; --cas-muted: #9c9a92; --cas-claude: #d97757; --cas-err: #ff6b80; } }
[hidden] { display: none !important; }
.cas-switch { position: fixed; z-index: 2147483646; color: var(--cas-text); font: inherit; }
.pill { display: inline-flex; align-items: center; gap: 6px; height: 28px; padding: 0 8px 0 4px; border-radius: 14px;
  border: 0.5px solid var(--cas-border); background: var(--cas-surface); color: inherit; font: inherit; font-size: 12px; cursor: pointer; }
.pill:hover { background: var(--cas-surface-2); }
.avatar { display: inline-grid; place-items: center; flex: none; width: 20px; height: 20px; border-radius: 50%; color: #fff; font-size: 10px; font-weight: 600; }
.menu { position: absolute; bottom: 34px; left: 0; min-width: 240px; padding: 4px; border-radius: 12px; background: var(--cas-bg);
  border: 0.5px solid var(--cas-border); box-shadow: 0 12px 32px rgba(0,0,0,.25); display: flex; flex-direction: column; box-sizing: border-box; }
.items { min-height: 0; overflow-y: auto; overscroll-behavior: contain; }
.menu > :not(.items) { flex-shrink: 0; }
.item { display: grid; grid-template-columns: 20px 1fr auto; gap: 8px; align-items: center; width: 100%; padding: 6px 8px; border: 0;
  border-radius: 8px; background: transparent; color: inherit; font: inherit; font-size: 12px; text-align: left; cursor: pointer; }
.item:hover { background: var(--cas-surface-2); }
.item .email { display: block; color: var(--cas-muted); font-size: 11px; }
.item .err { display: block; color: var(--cas-err); font-size: 11px; }
.item .memo { display: block; color: var(--cas-muted); font-size: 11px; font-style: italic; overflow-wrap: anywhere; }
.check { color: var(--cas-claude); }
img.avatar { object-fit: cover; }
.kbd { font-family: ui-monospace, "SF Mono", Menlo, monospace; font-size: 10px; color: var(--cas-muted); }
.sep { height: 0.5px; background: var(--cas-border); margin: 4px 0; }
.hint { padding: 4px 8px; font-size: 10px; color: var(--cas-muted); }
.banner { position: fixed; top: 12px; left: 50%; transform: translateX(-50%); z-index: 2147483647; width: min(520px, calc(100vw - 32px));
  padding: 10px 12px; border-radius: 12px; background: var(--cas-bg); color: var(--cas-text); border: 0.5px solid var(--cas-border);
  box-shadow: 0 12px 32px rgba(0,0,0,.25); font: inherit; font-size: 13px; }
.banner .title { display: flex; justify-content: space-between; align-items: center; gap: 8px; }
.banner .muted { color: var(--cas-muted); font-size: 12px; }
.actions { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 8px; }
.btn { height: 26px; padding: 0 10px; border-radius: 8px; border: 0.5px solid var(--cas-border); background: var(--cas-surface-2);
  color: inherit; font: inherit; font-size: 12px; cursor: pointer; }
.btn.primary { background: var(--cas-claude); border-color: transparent; color: #fff; }
.btn[disabled] { opacity: .5; cursor: default; }
.close { border: 0; background: transparent; color: var(--cas-muted); cursor: pointer; font: inherit; font-size: 16px; }
.cas-switch:not(.cas-quick-dock) { width: 46px; touch-action: none; user-select: none; }
.cas-switch .pill:not(:disabled) { position: relative; width: 46px; height: 46px; padding: 0; justify-content: center; border-radius: 50%;
  box-shadow: 0 6px 18px rgba(0,0,0,.3); cursor: grab; }
.cas-switch .pill:active { cursor: grabbing; }
.cas-switch .pill .avatar { width: 36px; height: 36px; font-size: 15px; pointer-events: none; }
.pill[data-done] { outline: 3px solid var(--cas-claude); outline-offset: 2px; }
.pill[data-done]::after { content: ""; position: absolute; top: 0; right: 0; width: 11px; height: 11px; border-radius: 50%; background: var(--cas-claude); border: 2px solid var(--cas-surface); }
.sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
.cas-switch[data-open] .menu, .done { position: absolute; top: auto; bottom: 54px; left: 0; right: auto; }
.cas-switch[data-open^="down"] .menu, .cas-switch[data-open^="down"] .done { top: 54px; bottom: auto; }
.cas-switch[data-open$="left"] .menu, .cas-switch[data-open$="left"] .done { left: auto; right: 0; }
.done { display: flex; align-items: center; gap: 8px; width: max-content; padding: 8px 10px; border-radius: 12px; background: var(--cas-bg);
  border: 0.5px solid var(--cas-border); box-shadow: 0 12px 32px rgba(0,0,0,.25); font-size: 12px; }
.spinner { width: 12px; height: 12px; border-radius: 50%; border: 2px solid var(--cas-border); border-top-color: var(--cas-claude); animation: cas-spin .8s linear infinite; }
@keyframes cas-spin { to { transform: rotate(360deg); } }
.err { color: var(--cas-err); }
.nudge { position: fixed; right: 16px; bottom: 96px; z-index: 2147483645; width: 270px; padding: 10px 12px; border-radius: 12px; background: var(--cas-bg); color: var(--cas-text); border: 1px solid var(--cas-claude); box-shadow: 0 12px 32px rgba(0,0,0,.25); }
.nudge button { margin: 8px 6px 0 0; padding: 3px 10px; border-radius: 8px; border: 1px solid var(--cas-border); background: var(--cas-surface-2); color: inherit; font: inherit; cursor: pointer; }
.pill, .menu, .banner { background: linear-gradient(140deg, rgba(95,168,211,.22), rgba(181,111,196,.2), rgba(242,140,120,.24)), color-mix(in srgb, var(--cas-bg) 74%, transparent); backdrop-filter: blur(20px) saturate(1.6); border: 1px solid rgba(255,255,255,.35); }

.cas-switch:not(.cas-quick-dock) { width: 58px; }
.cas-switch .pill:not(:disabled) { width: 58px; height: 58px; transition: transform .18s, box-shadow .18s; }
.cas-switch .pill:not(:disabled):hover { transform: scale(1.08); box-shadow: 0 10px 28px rgba(181,111,196,.55); }
.cas-switch .pill .avatar { width: 46px; height: 46px; font-size: 19px; }
.quick { position: absolute; bottom: 58px; left: 0; padding: 0 0 10px; display: flex; flex-direction: column; gap: 8px; width: max-content; visibility: hidden; opacity: 0; transform: translateY(8px) scale(.95); transition: opacity .18s, transform .18s, visibility 0s .25s; }
.cas-switch:hover .quick, .cas-switch:focus-within .quick, .cas-switch[data-pinned] .quick { visibility: visible; opacity: 1; transform: none; transition-delay: 0s; }
.cas-switch:has(.menu:not([hidden])) .quick, .cas-switch:has(.done) .quick { display: none; }
.quick button { height: 40px; padding: 0 18px; border-radius: 20px; border: 1px solid rgba(255,255,255,.35); color: var(--cas-text); font: 600 14px system-ui, sans-serif; cursor: pointer; box-shadow: 0 8px 20px rgba(0,0,0,.25); background: linear-gradient(140deg, rgba(95,168,211,.3), rgba(181,111,196,.28), rgba(242,140,120,.32)), var(--cas-bg); transition: transform .15s; }
.quick button:hover { transform: translateY(-2px); }
.cas-switch[data-open^="down"] .quick { top: 58px; bottom: auto; padding: 10px 0 0; }
.cas-switch[data-open$="left"] .quick { left: auto; right: 0; }
.cas-switch[data-open] .menu, .cas-switch[data-open] .done { bottom: 68px; }
.cas-switch[data-open^="down"] .menu, .cas-switch[data-open^="down"] .done { top: 68px; bottom: auto; }
.menu { min-width: 300px; padding: 6px; border-radius: 16px; animation: cas-pop .2s ease-out; }
.menu .item { font-size: 14px; padding: 9px 10px; grid-template-columns: 30px 1fr auto; }
.menu .item .avatar { width: 30px; height: 30px; font-size: 14px; }
.menu .item .email { font-size: 12px; }
@keyframes cas-pop { from { opacity: 0; transform: translateY(8px) scale(.96); } }
@media (prefers-reduced-motion: reduce) { .quick, .menu, .pill, .quick button { transition: none !important; animation: none !important; } }
.cas-switch[data-panel] .quick { display: none; }
.cas-switch[data-panel] .pill:hover::before, .cas-switch[data-pinned] .pill:hover::before, .pill[aria-expanded="true"]:hover::before { content: "\\00d7"; position: absolute; inset: 0; z-index: 1; display: grid; place-items: center; border-radius: 50%; background: rgba(0,0,0,.6); color: #fff; font-size: 30px; }
.cas-quick-dock { right: 18px; bottom: 20px; z-index: 2147483647; color: var(--cas-text); font: inherit; }
.cas-dock-fab { width: 42px; height: 42px; border-radius: 50%; border: 1px solid var(--cas-border); background: var(--cas-bg); color: var(--cas-text); box-shadow: 0 8px 24px rgba(0,0,0,.28); cursor: pointer; font-size: 19px; }
.cas-dock-window { position: absolute; right: 0; bottom: 52px; width: min(340px, calc(100vw - 28px)); max-height: min(500px, calc(100vh - 100px)); overflow: auto; box-sizing: border-box; border: 1px solid var(--cas-border); border-radius: 14px; padding: 10px; background: var(--cas-bg); color: var(--cas-text); box-shadow: 0 16px 40px rgba(0,0,0,.32); backdrop-filter: blur(20px); }
.cas-dock-head, .cas-dock-tabs, .cas-dock-actions, .cas-dock-stats, .cas-dock-snippet-row { display: flex; align-items: center; gap: 6px; }
.cas-dock-head { justify-content: space-between; padding: 2px 2px 8px; }
.cas-dock-head button, .cas-dock-tabs button, .cas-dock-actions button, .cas-dock-panel button, .cas-dock-snippet-row button { border: 1px solid var(--cas-border); border-radius: 8px; background: var(--cas-surface-2); color: inherit; font: inherit; font-size: 11px; padding: 5px 8px; cursor: pointer; }
.cas-dock-tabs { border-bottom: 1px solid var(--cas-border); padding-bottom: 8px; }
.cas-dock-tabs button[aria-pressed="true"], .cas-dock-actions button[aria-pressed="true"] { background: var(--cas-claude); color: #fff; }
.cas-dock-panel { display: flex; flex-direction: column; gap: 8px; padding-top: 10px; }
.cas-dock-account { font-size: 15px; font-weight: 650; }
.cas-dock-muted { color: var(--cas-muted); font-size: 11px; }
.cas-dock-stats { flex-wrap: wrap; color: var(--cas-muted); font-size: 11px; }
.cas-dock-actions { flex-wrap: wrap; }
.cas-dock-alert { padding: 7px 8px; border-left: 3px solid #d28a30; border-radius: 6px; background: var(--cas-surface); font-size: 11px; }
.cas-dock-section-title { font-size: 12px; font-weight: 650; margin-top: 4px; }
.cas-dock-panel textarea { box-sizing: border-box; width: 100%; min-height: 100px; resize: vertical; padding: 8px; border: 1px solid var(--cas-border); border-radius: 8px; background: var(--cas-surface); color: inherit; font: inherit; font-size: 12px; }
.cas-dock-snippet { max-height: 90px; overflow: auto; white-space: pre-wrap; overflow-wrap: anywhere; padding: 8px; border-radius: 8px; background: var(--cas-surface); font-size: 11px; }
.cas-dock-snippet-row { align-items: flex-start; padding: 6px 0; border-top: 1px solid var(--cas-border); }
.cas-dock-snippet-row span { flex: 1; min-width: 0; max-height: 48px; overflow: hidden; font-size: 11px; }

.cas-quick-dock[data-privacy] .cas-dock-account, .cas-quick-dock[data-privacy] .cas-dock-stats { filter: blur(4px); transition: filter .12s; }
.cas-quick-dock[data-privacy]:hover .cas-dock-account, .cas-quick-dock[data-privacy]:hover .cas-dock-stats { filter: none; }

.cas-dock-fab { position: relative; }
.cas-dock-fab::after { content: ""; position: absolute; width: 9px; height: 9px; right: 1px; bottom: 1px; border-radius: 50%; border: 2px solid var(--cas-bg); background: #2ca66b; }
.cas-dock-fab[data-health="caution"]::after { background: #d28a30; }
.cas-dock-fab[data-health="pause"]::after { background: #cb3f54; box-shadow: 0 0 0 3px rgba(203,63,84,.16); }

:root,:host{--spring:cubic-bezier(.32,1.35,.5,1);--out:cubic-bezier(.16,1,.3,1)}
button,select{transition:transform .2s var(--spring),background-color .16s,opacity .16s,box-shadow .2s}
button:active:not(:disabled){transform:scale(.95)}
:focus-visible{outline:2px solid #d97757;outline-offset:2px}
@keyframes rise{from{opacity:0;transform:translateY(8px)}}
.pill,.menu,.banner,.done,.cas-switch .quick button,.cas-dock-window,.nudge{background:color-mix(in srgb,var(--cas-bg) 82%,transparent);backdrop-filter:blur(28px) saturate(1.8);border:1px solid var(--cas-border);box-shadow:0 1px 2px rgba(0,0,0,.12),0 18px 48px rgba(0,0,0,.24);font-family:system-ui,sans-serif}
.cas-switch .pill:not(:disabled):hover{box-shadow:0 14px 34px rgba(0,0,0,.34)}
.menu{animation:rise .32s var(--out);border-radius:18px}
.menu .item{border-radius:12px;animation:rise .36s var(--out) backwards}
.menu .item:nth-child(2){animation-delay:30ms}.menu .item:nth-child(3){animation-delay:60ms}.menu .item:nth-child(4){animation-delay:90ms}.menu .item:nth-child(n+5){animation-delay:120ms}
.menu .item:hover{background:color-mix(in srgb,var(--cas-text) 8%,transparent)}
.done,.banner .actions,.nudge{animation:rise .36s var(--out)}
.cas-switch .quick{transition:opacity .2s,transform .32s var(--spring),visibility 0s .25s}
.cas-dock-window{animation:rise .3s var(--out);border-radius:18px}
@media (prefers-reduced-motion:reduce){*,*::before,*::after{animation:none!important;transition:none!important}}
.menu,.done,.cas-dock-window,.cas-switch .quick button{background:url('data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22 width=%22160%22 height=%2244%22%3E%3Cpath d=%22M0 22Q40 4 80 22T160 22V44H0Z%22 fill=%22%232ba8a0%22 fill-opacity=%22.22%22/%3E%3Cpath d=%22M0 32Q40 20 80 32T160 32V44H0Z%22 fill=%22%234aa8d8%22 fill-opacity=%22.28%22/%3E%3C/svg%3E') repeat-x 0 100%,color-mix(in srgb,#2ba8a0 9%,var(--cas-bg));border-radius:24px;animation:cas-tide 7s linear infinite}
.cas-switch .pill:not(:disabled){background:radial-gradient(circle at 32% 26%,#d8f6f2,#4aa8d8 45%,#1f8f8a);border:2px solid rgba(255,255,255,.6);animation:cas-ripple 3.2s ease-out infinite}
@keyframes cas-tide{to{background-position:160px 100%,0 0}}
@keyframes cas-ripple{0%{box-shadow:0 0 0 0 rgba(74,168,216,.6),0 8px 22px rgba(10,60,70,.35)}70%,100%{box-shadow:0 0 0 16px rgba(74,168,216,0),0 8px 22px rgba(10,60,70,.35)}}
@media (prefers-reduced-motion:reduce){.menu,.done,.cas-dock-window,.quick button,.pill{animation:none!important}}
`;

  // src/content/host.ts
  var HOST_ID = "claude-account-switcher-root";
  var SHADOW_MODE = true ? "closed" : "closed";
  var roots = /* @__PURE__ */ new WeakMap();
  function ensureHost(doc) {
    const existing = doc.getElementById(HOST_ID);
    const known = existing ? roots.get(existing) ?? existing.shadowRoot : null;
    if (known) return known;
    const host = doc.createElement("div");
    host.id = HOST_ID;
    const root = host.attachShadow({ mode: SHADOW_MODE });
    roots.set(host, root);
    const style = doc.createElement("style");
    style.textContent = CONTENT_CSS;
    root.appendChild(style);
    (doc.body ?? doc.documentElement).appendChild(host);
    return root;
  }

  // src/shared/types.ts
  var ACCOUNT_COLORS = ["#c96442", "#7d8b4e", "#5b7aa6", "#8e5a8a", "#b0893e", "#4f8f87"];

  // src/shared/html.ts
  var ENTITIES = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
  function esc(s) {
    return s.replace(/[&<>"']/g, (c) => ENTITIES[c] ?? c);
  }
  function avatarHtml(label, color, avatar) {
    if (avatar) return `<img class="avatar" src="${esc(avatar)}" alt="">`;
    const n = ACCOUNT_COLORS.length;
    const bg = ACCOUNT_COLORS[(color % n + n) % n];
    const initial = (label.trim().charAt(0) || "?").toUpperCase();
    return `<span class="avatar" style="background:${bg}" aria-hidden="true">${esc(initial)}</span>`;
  }
  function accountRowParts(a, index, s) {
    const right = s.switchingTo === a.id ? `<span class="spinner" aria-label="Switching"></span>` : a.id === s.activeId ? `<span class="check" aria-label="Active">\u2713</span>` : index < 9 ? `<span class="kbd">\u2325${index + 1}</span>` : `<span></span>`;
    const sub = a.status === "signedOut" ? `<span class="err">signed out \u2014 sign in again</span>` : `<span class="email">${esc(a.email)}</span>`;
    return { sub, right };
  }

  // src/content/anchors.ts
  var ANCHOR_SELECTORS = ['[data-testid="user-menu-button"]', 'button[data-testid*="user-menu"]'];
  function findAnchor(doc) {
    for (const sel of ANCHOR_SELECTORS) {
      const el = doc.querySelector(sel);
      if (el) return el;
    }
    return null;
  }
  var PILL_HEIGHT = 28;
  function placement(anchor, viewport) {
    const floating = { mode: "floating", left: 12, top: viewport.height - 12 - PILL_HEIGHT };
    if (!anchor) return floating;
    const r = anchor.getBoundingClientRect();
    if (r.width === 0 && r.height === 0) return floating;
    return {
      mode: "anchored",
      left: Math.min(r.right + 6, viewport.width - 40),
      top: Math.max(8, Math.round(r.top + r.height / 2 - PILL_HEIGHT / 2))
    };
  }

  // src/content/switcherUi.ts
  var SIZE = 58;
  function createSwitcher(root, doc, send, options = {}) {
    const { extras, elsewhere, incognito } = options;
    const win = doc.defaultView;
    const wrap = doc.createElement("div");
    wrap.className = "cas-switch";
    wrap.hidden = true;
    root.appendChild(wrap);
    let state = null;
    let open = false;
    let pinned = false;
    let error = null;
    let unavailable = null;
    let bubble = { pos: null, hidden: false, done: null };
    let drag = null;
    let dragged = false;
    const place = (left, top) => {
      const maxLeft = Math.max(0, win.innerWidth - SIZE), maxTop = Math.max(0, win.innerHeight - SIZE);
      const x = Math.min(maxLeft, Math.max(0, left)), y = Math.min(maxTop, Math.max(0, top));
      wrap.style.left = `${x}px`;
      wrap.style.top = `${y}px`;
      const down = y < win.innerHeight / 2;
      wrap.dataset.open = `${down ? "down" : "up"} ${x < win.innerWidth / 2 ? "right" : "left"}`;
      const menu = wrap.querySelector(".menu");
      if (menu) menu.style.maxHeight = `${Math.max(160, (down ? win.innerHeight - y - SIZE : y) - 14)}px`;
    };
    const reposition = () => {
      if (drag?.moved) return;
      if (bubble.pos) return place(bubble.pos.x * (win.innerWidth - SIZE), bubble.pos.y * (win.innerHeight - SIZE));
      if (elsewhere) return place(win.innerWidth - SIZE - 20, win.innerHeight - SIZE - 90);
      const p = placement(findAnchor(doc), { width: win.innerWidth, height: win.innerHeight });
      wrap.dataset.placement = p.mode;
      place(p.left, p.top);
    };
    const draw = () => {
      if (unavailable) {
        wrap.hidden = false;
        wrap.innerHTML = `<button class="pill" disabled role="alert"><span>${esc(unavailable)}</span></button>`;
        reposition();
        return;
      }
      const chatWindow = win.toolbar?.visible === false;
      if (chatWindow || bubble.hidden || !state || !state.prefs.inPageSwitcher || state.accounts.length === 0) {
        wrap.hidden = true;
        return;
      }
      wrap.hidden = false;
      wrap.toggleAttribute("data-pinned", pinned);
      const s = state;
      const active = s.accounts.find((a) => a.id === (incognito ? s.privateId : s.activeId));
      const items = (incognito ? [] : s.accounts).map((a, i) => {
        const parts = accountRowParts(a, i, s);
        const { sub } = parts;
        const right = elsewhere && a.id !== s.activeId ? "<span></span>" : parts.right;
        const action = a.status === "signedOut" ? "signin" : "switch";
        return `<button class="item" role="menuitem" data-action="${action}" data-id="${esc(a.id)}">${avatarHtml(a.label, a.color, a.avatar)}<span><span class="label">${esc(a.label)}</span>${sub}${a.note ? `<span class="memo">${esc(a.note)}</span>` : ""}</span>${right}</button>`;
      }).join("");
      const failure = error ? `<div class="hint err" role="alert">${esc(error)}</div>` : "";
      const scrolled = wrap.querySelector(".items")?.scrollTop ?? 0;
      const done = bubble.done;
      const name = active?.label ?? "Accounts";
      const alert = done && !open ? `<div class="done" role="status"><span>Claude has finished${done.private ? " in Incognito" : ""}</span><button class="btn primary" data-action="chat-done">Open chat</button><button class="close" data-action="seen" aria-label="Dismiss">\xD7</button></div>` : "";
      const chat = extras ? `<button class="item" role="menuitem" data-action="chat"><span></span><span>Chat with Claude</span><span></span></button>` : "";
      const quick = `<div class="quick">${extras ? `<button data-action="chat">Chat</button>` : ""}<button data-action="accounts">Accounts</button></div>`;
      const add = incognito ? "" : `<button class="item" role="menuitem" data-action="add"><span></span><span>+ Add another account</span><span></span></button>`;
      const hint = elsewhere ? "Drag to move \xB7 Alt+Shift+B to hide" : "\u23251\u20139 switch \xB7 \u2325\u21E7A popup";
      wrap.innerHTML = `<button class="pill" data-action="toggle" aria-haspopup="menu" aria-expanded="${open}"${done ? " data-done" : ""}>${active ? avatarHtml(active.label, active.color, active.avatar) : avatarHtml("Claude", 0)}<span class="sr">${esc(name)}</span></button>${quick}${alert}<div class="menu" role="menu"${open ? "" : " hidden"}><div class="items">${items}</div>${failure}<div class="sep"></div>${chat}${add}<div class="hint">${hint}</div></div>`;
      reposition();
      const list = wrap.querySelector(".items");
      if (list) list.scrollTop = scrolled;
    };
    const close = () => {
      open = false;
      pinned = false;
      draw();
    };
    const run = (req) => {
      error = null;
      new Promise((resolve) => resolve(send(req))).catch((e) => {
        error = e instanceof Error ? e.message : String(e);
        open = true;
        draw();
      });
    };
    wrap.addEventListener("click", (e) => {
      const el = e.target.closest("[data-action]");
      if (!el) return;
      if (dragged) {
        dragged = false;
        return;
      }
      const id = el.dataset.id ?? "";
      switch (el.dataset.action) {
        case "accounts":
          open = true;
          draw();
          break;
        case "toggle":
          if (panel && !panel.hidden) {
            hidePanel();
            pinned = false;
          } else pinned = !(pinned || open);
          open = false;
          error = null;
          draw();
          break;
        case "switch":
          close();
          run({ type: "switch", accountId: id });
          break;
        case "signin":
          close();
          run({ type: "addAccount:start", targetAccountId: id });
          break;
        case "chat":
          close();
          extras?.onChat(false);
          break;
        case "chat-done":
          extras?.onChat(true);
          break;
        case "seen":
          extras?.onSeen();
          break;
        case "add":
          close();
          run({ type: "addAccount:start" });
          break;
      }
    });
    wrap.addEventListener("pointerdown", (e) => {
      if (e.button !== 0 || !e.target.closest(".pill")) return;
      dragged = false;
      drag = { dx: e.clientX - parseFloat(wrap.style.left || "0"), dy: e.clientY - parseFloat(wrap.style.top || "0"), x: e.clientX, y: e.clientY, moved: false };
    });
    const onMove = (e) => {
      if (!drag) return;
      if (!drag.moved && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 5) return;
      drag.moved = true;
      if (open || pinned) close();
      e.preventDefault();
      place(e.clientX - drag.dx, e.clientY - drag.dy);
    };
    const onUp = () => {
      if (drag?.moved) {
        dragged = true;
        setTimeout(() => dragged = false, 0);
        const free = (n) => Math.max(1, n - SIZE);
        bubble = { ...bubble, pos: { x: parseFloat(wrap.style.left) / free(win.innerWidth), y: parseFloat(wrap.style.top) / free(win.innerHeight) } };
        extras?.onMove(bubble.pos);
      }
      drag = null;
    };
    win.addEventListener("pointermove", onMove, true);
    win.addEventListener("pointerup", onUp, true);
    win.addEventListener("pointercancel", onUp, true);
    const onDocClick = (e) => {
      if ((open || pinned) && !e.composedPath().includes(wrap)) close();
    };
    const onEsc = (e) => {
      if ((open || pinned) && e.key === "Escape") close();
    };
    doc.addEventListener("click", onDocClick, true);
    doc.addEventListener("keydown", onEsc, true);
    let timer;
    const observer = new win.MutationObserver(() => {
      if (elsewhere) return;
      clearTimeout(timer);
      timer = setTimeout(reposition, 300);
    });
    observer.observe(doc.body, { childList: true, subtree: true });
    win.addEventListener("resize", reposition);
    return {
      update(next) {
        state = next;
        unavailable = null;
        draw();
      },
      unavailable(message) {
        unavailable = message;
        open = false;
        draw();
      },
      reposition,
      setBubble(next) {
        bubble = next;
        if (!drag) draw();
      },
      destroy() {
        win.removeEventListener("pointermove", onMove, true);
        win.removeEventListener("pointerup", onUp, true);
        win.removeEventListener("pointercancel", onUp, true);
        observer.disconnect();
        clearTimeout(timer);
        doc.removeEventListener("click", onDocClick, true);
        doc.removeEventListener("keydown", onEsc, true);
        win.removeEventListener("resize", reposition);
        wrap.remove();
      },
      element: wrap
    };
  }

  // src/content/bubble.ts
  if (window.top === window && document.body) {
    const root = ensureHost(document);
    panelRoot = root;
    root.addEventListener("click", (e) => {
      if (!e.isTrusted) e.stopImmediatePropagation();
    }, true);
    const view = createSwitcher(root, document, (req) => sendToBackground(req), {
      extras: bubbleExtras,
      elsewhere: true,
      incognito: chrome.extension?.inIncognitoContext ?? false
    });
    const refresh = () => {
      if (document.visibilityState !== "visible") return;
      void sendToBackground({ type: "getState" }).then((s) => view.update(s)).catch(() => void 0);
    };
    document.addEventListener("visibilitychange", () => {
      refresh();
      void ask({ cas: "bubble:get" }).then((v) => view.setBubble(v)).catch(() => void 0);
    });
    bubbleExtras.connect(view, refresh);
    refresh();
  }
})();
