import { accountRowParts, avatarHtml, esc } from "../shared/html";
import type { PublicAccount, UiState } from "../shared/types";
import { ACCOUNT_COLORS } from "../shared/types";
import { formatAge, levelOf, resetTitle } from "../shared/usageFormat";

export type Screen = "list" | "manage" | "addIntro";
export interface ViewState {
  screen: Screen;
  confirmRemoveId: string | null;
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
const labelOf = (s: UiState, id: string | null) => s.accounts.find((a) => a.id === id)?.label ?? "account";
const head = (title: string, back = false) =>
  `<header class="head">${back ? `<button class="btn ghost back" data-action="back" aria-label="Back">‹</button>` : ""}<span class="title">${esc(title)}</span></header>`;

export function usageLine(a: PublicAccount, s: UiState, now: number): string {
  const snap = s.usage[a.id];
  if (!snap || snap.limits.length === 0) return "";
  const active = a.id === s.activeId;
  const items = snap.limits
    .slice(0, 3)
    .map((l) => {
      const p = Math.round(l.percent);
      return `<span class="u ${levelOf(l.percent)}"><span class="ul">${esc(l.label)}</span> <span class="num">${p}%</span><span class="ubar"><i style="width:${p}%"></i></span></span>`;
    })
    .join(`<span class="dot"> · </span>`);
  const asOf = active ? "" : `<span class="asof"> · as of ${esc(formatAge(now - snap.fetchedAt))}</span>`;
  return `<span class="usage${active ? "" : " stale"}" title="${esc(resetTitle(snap.limits, now))}">${items}${asOf}</span>`;
}

function row(a: PublicAccount, i: number, s: UiState, now: number): string {
  const active = a.id === s.activeId;
  const signedOut = a.status === "signedOut";
  const { sub, right } = accountRowParts(a, i, s);
  const near = (s.usage[a.id]?.limits ?? []).some((l) => l.percent >= 80) || (a.expiresAt !== undefined && a.expiresAt - now < 7 * 864e5);
  const dot = signedOut ? "off" : near ? "amber" : active ? "on" : s.privateId === a.id ? "priv" : "";
  return `<div class="card"><button class="row${active ? " active" : ""}" data-action="${signedOut ? "signin" : "switch"}" data-id="${esc(a.id)}" style="--acc:${ACCOUNT_COLORS[a.color % ACCOUNT_COLORS.length]}"><span class="av ${dot}">${avatarHtml(a.label, a.color, a.avatar)}</span><span class="who"><span class="label">${esc(a.label)}${s.privateId === a.id ? ` <span class="pvt">In private</span>` : ""}</span>${sub}${a.note ? `<span class="memo">${esc(a.note)}</span>` : ""}${a.lastUsedAt && !active ? `<span class="ago">used ${esc(formatAge(now - a.lastUsedAt))}</span>` : ""}</span><span class="badge">${esc(a.plan)}</span>${right}${signedOut ? "" : usageLine(a, s, now)}</button>${signedOut ? "" : `<button class="btn private" data-action="private" data-id="${esc(a.id)}" title="Open in a private window">Private</button>`}</div>`;
}

function renderList(s: UiState, now: number): string {
  const top = `<header class="head"><span class="title"><img class="logo" src="icons/icon-32.png" width="16" height="16" alt=""> Account Switcher for Claude</span><span class="kbd" title="Open this popup">⌥⇧A</span></header>`;
  const status = s.switchingTo
    ? `<div class="status"><span class="spinner"></span> Switching to ${esc(labelOf(s, s.switchingTo))}…</div>`
    : s.lastSwitch && now - s.lastSwitch.at < 10_000
      ? `<div class="status muted">${s.lastSwitch.reloadedTabs > 0 ? `Reloaded ${plural(s.lastSwitch.reloadedTabs, "claude.ai tab")}` : "Switched"}</div>`
      : "";
  const body = s.accounts.length
    ? `${s.accounts.length >= 5 ? `<input class="input slim" id="find" placeholder="Filter (press /)" aria-label="Filter accounts">` : ""}<div class="list">${s.accounts.map((a, i) => ({ a, i })).sort((x, y) => (s.prefs.recent ? (y.a.lastUsedAt ?? 0) - (x.a.lastUsedAt ?? 0) : 0)).map(({ a, i }) => row(a, i, s, now)).join("")}</div>`
    : `<div class="empty"><p>No accounts yet.</p><p class="muted">+ Add account first saves the claude.ai account you're signed into, then opens claude.ai signed out so you can sign in to another.</p></div>`;
  const foot = `<footer class="foot"><button class="btn ghost" data-action="addIntro">+ Add account</button><button class="btn ghost" data-action="manage">Manage</button><button class="btn ghost" data-action="toggle" data-pref="recent" aria-pressed="${!!s.prefs.recent}">${s.prefs.recent ? "Recent ✓" : "Recent"}</button><span class="muted count">${plural(s.accounts.length, "account")}</span></footer>`;
  return top + status + body + foot;
}

function renderAddIntro(): string {
  return `${head("Add account", true)}<div class="pane"><p>First we save the claude.ai account you're signed into (if any). Then claude.ai opens signed out, so you can sign in to another account with Google or email.</p><p class="muted">Open the email magic link in this Chrome profile.</p><button class="btn primary block" data-action="addStart">Open claude.ai login</button></div>`;
}

function renderAdd(s: UiState): string {
  const a = s.add;
  const target = s.accounts.find((x) => x.id === a.targetAccountId);
  switch (a.phase) {
    case "waitingLogin": {
      const hint = a.message
        ? `<p class="err">${esc(a.message)}</p>`
        : `<p class="muted">Google or email magic link, in the claude.ai tab we opened. It gives up after 15 minutes.</p>`;
      return `${head("Add account")}<div class="pane"><p><span class="spinner"></span> Waiting for you to sign in${target ? ` as ${esc(target.email)}` : ""}…</p>${hint}<button class="btn block" data-action="addCancel">Cancel</button></div>`;
    }
    case "saved": {
      const acct = s.accounts.find((x) => x.id === a.savedAccountId);
      return `${head("Account saved")}<div class="pane"><p class="ok">✓ ${a.isNew ? "Saved" : "Updated"} ${esc(acct?.email ?? "")} · ${esc(acct?.plan ?? "")}</p><label class="field"><span class="muted">Label</span><input class="input" id="label" maxlength="32" value="${esc(acct?.label ?? "")}"></label><button class="btn primary block" data-action="addDone" data-id="${esc(a.savedAccountId ?? "")}">Done</button></div>`;
    }
    case "mismatch":
      return `${head("Different account")}<div class="pane"><p>You signed in as ${esc(a.mismatchEmail ?? "")}, not ${esc(target?.email ?? "the account you picked")}.</p><button class="btn primary block" data-action="mismatchAdd">Add ${esc(a.mismatchEmail ?? "")} as a new account</button><button class="btn block" data-action="mismatchCancel">Cancel</button></div>`;
    case "error":
      return `${head("Something went wrong")}<div class="pane"><p class="err">${esc(a.message ?? "")}</p><button class="btn block" data-action="addDismiss">Close</button></div>`;
    default:
      return "";
  }
}

const filePick = (text: string, action: "avatar" | "background", id = "") =>
  `<label class="btn ghost filebtn">${text}<input type="file" accept="image/*" data-action="${action}" data-id="${esc(id)}"></label>`;

function renderManage(s: UiState, v: ViewState): string {
  const rows = s.accounts
    .map((a, i) => {
      const isActive = a.id === s.activeId;
      return `<div class="mrow" data-row="${esc(a.id)}"><button class="avatar-btn" draggable="true" data-action="color" data-id="${esc(a.id)}" title="Change colour">${avatarHtml(a.label, a.color, a.avatar)}</button><input class="input slim" data-action="rename" data-id="${esc(a.id)}" value="${esc(a.label)}" maxlength="32" aria-label="Label for ${esc(a.email)}">${a.avatar ? `<button class="btn ghost" data-action="noavatar" data-id="${esc(a.id)}">No photo</button>` : filePick("Photo", "avatar", a.id)}<button class="btn ghost icon" data-action="up" data-id="${esc(a.id)}" aria-label="Move up"${i === 0 ? " disabled" : ""}>↑</button><button class="btn ghost icon" data-action="down" data-id="${esc(a.id)}" aria-label="Move down"${i === s.accounts.length - 1 ? " disabled" : ""}>↓</button><button class="btn ghost danger" data-action="remove" data-id="${esc(a.id)}"${isActive ? ' disabled title="Switch to another account first"' : ""}>${v.confirmRemoveId === a.id ? "Confirm" : "Remove"}</button><input class="input slim mnote" data-action="note" data-id="${esc(a.id)}" value="${esc(a.note ?? "")}" maxlength="200" placeholder="Note shown on hover" aria-label="Note for ${esc(a.email)}">${a.expiresAt && a.expiresAt - Date.now() < 7 * 864e5 ? `<span class="mnote err">Session expires ${esc(new Date(a.expiresAt).toLocaleDateString())}. Sign in again soon.</span>` : ""}</div>`;
    })
    .join("");
  // [stored value, shown text]
  const seg = (pref: "theme" | "style" | "scene" | "nudgeAt", options: [string, string][], current: string) =>
    `<div class="seg" role="group" aria-label="${pref}">${options.map(([value, text]) => `<button data-action="pref" data-pref="${pref}" data-value="${value}" aria-pressed="${value === current}">${text}</button>`).join("")}</div>`;
  const toggle = (pref: "inPageSwitcher" | "badge" | "compact", label: string) =>
    `<div class="prefrow"><span>${label}</span><button class="switch" role="switch" data-action="toggle" data-pref="${pref}" aria-checked="${!!s.prefs[pref]}" aria-label="${label}"></button></div>`;
  return `${head("Manage", true)}<div class="pane">${rows || `<p class="muted">No accounts yet.</p>`}</div><hr class="divider"><div class="pane prefs"><div class="prefrow"><span>Theme</span>${seg("theme", [["system", "system"], ["dark", "dark"], ["light", "light"]], s.prefs.theme)}</div><div class="prefrow"><span>Scene</span>${seg("scene", [["aurora", "aurora"], ["sunset", "sunset"], ["ocean", "ocean"], ["forest", "forest"]], s.prefs.scene ?? "aurora")}</div><div class="prefrow"><span>Switch nudge</span>${seg("nudgeAt", [["0", "off"], ["70", "70%"], ["80", "80%"], ["90", "90%"]], String(s.prefs.nudgeAt ?? 80))}</div><div class="prefrow"><span>Style</span>${seg("style", [["app", "Claude"], ["cli", "CLI"]], s.prefs.style)}</div>${toggle("inPageSwitcher", "Switcher on claude.ai")}${toggle("badge", "Usage badge on the toolbar icon")}${toggle("compact", "Compact list")}<div class="prefrow"><span>Background</span><span>${filePick("Choose picture", "background")}${s.prefs.background ? `<button class="btn ghost" data-action="nobg">Reset</button>` : ""}</span></div>${s.prefs.background ? (["blur", "dim"] as const).map((k) => `<div class="prefrow"><span>Wallpaper ${k}</span><input type="range" data-action="${k}" min="0" max="${k === "blur" ? 20 : 80}" value="${s.prefs[k] ?? 0}" aria-label="Wallpaper ${k}"></div>`).join("") : ""}<div class="prefrow"><input class="input slim" type="password" id="pass" placeholder="Backup passphrase" aria-label="Backup passphrase"><button class="btn ghost" data-action="export">Export</button><label class="btn ghost filebtn">Import<input type="file" data-action="import"></label></div><p class="muted note">Window closes while choosing a picture? <a href="popup.html#manage" target="_blank">Open settings in a tab</a></p><p class="muted note">Saved sessions are stored unencrypted in this Chrome profile. Removing an account only forgets it here; it doesn't log you out.</p></div>`;
}

/** A failed request or the background's last error, shown under the header of whichever screen is up. */
const withBanner = (html: string, error: string | null) =>
  error ? html.replace("</header>", () => `</header><div class="error" role="alert">${esc(error)}</div>`) : html;

/** Shown instead of everything when the popup is opened from a private window. */
export function renderPrivateNotice(): string {
  return `${head("Private window")}<div class="pane"><p>This window has its own claude.ai login.</p><p class="muted">Switching and adding accounts only change your normal windows, so open this from one of those.</p></div>`;
}

export function render(s: UiState, v: ViewState, now: number, localError: string | null = null): string {
  const err = localError ?? s.error;
  if (s.add.phase !== "idle") return withBanner(renderAdd(s), err);
  if (v.screen === "addIntro") return withBanner(renderAddIntro(), err);
  if (v.screen === "manage") return withBanner(renderManage(s, v), err);
  return withBanner(renderList(s, now), err);
}
