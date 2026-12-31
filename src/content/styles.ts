/** Lives inside our shadow root; `font-family: inherit` picks up claude.ai's own typefaces. */
export const CONTENT_CSS = `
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
.spinner { width: 12px; height: 12px; border-radius: 50%; border: 2px solid var(--cas-border); border-top-color: var(--cas-claude); animation: cas-spin .8s linear infinite; }
@keyframes cas-spin { to { transform: rotate(360deg); } }
.err { color: var(--cas-err); }
.nudge { position: fixed; right: 16px; bottom: 96px; z-index: 2147483645; width: 270px; padding: 10px 12px; border-radius: 12px; background: var(--cas-bg); color: var(--cas-text); border: 1px solid var(--cas-claude); box-shadow: 0 12px 32px rgba(0,0,0,.25); }
.nudge button { margin: 8px 6px 0 0; padding: 3px 10px; border-radius: 8px; border: 1px solid var(--cas-border); background: var(--cas-surface-2); color: inherit; font: inherit; cursor: pointer; }
.pill, .menu, .banner { background: linear-gradient(140deg, rgba(95,168,211,.22), rgba(181,111,196,.2), rgba(242,140,120,.24)), color-mix(in srgb, var(--cas-bg) 74%, transparent); backdrop-filter: blur(20px) saturate(1.6); border: 1px solid rgba(255,255,255,.35); }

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
`;
