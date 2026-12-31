"use strict";
(() => {
  // src/shared/messages.ts
  async function sendToBackground(req) {
    const reply = await chrome.runtime.sendMessage(req);
    if (!reply) throw new Error("No reply from the extension background");
    if (!reply.ok) throw new Error(reply.error);
    return reply.data;
  }

  // src/popup/hover.ts
  function installHoverCard(root, current) {
    const doc = root.ownerDocument;
    const card = doc.createElement("div");
    card.className = "hovercard";
    card.setAttribute("role", "tooltip");
    doc.body.appendChild(card);
    const hide = () => card.classList.remove("on");
    const line = (tag, text, className = "") => Object.assign(doc.createElement(tag), { textContent: text, className });
    const show = (e) => {
      const el = e.target.closest(".card");
      const id = el?.querySelector(".row")?.dataset.id;
      const a = current().accounts.find((x) => x.id === id);
      if (!el || !a) return hide();
      card.replaceChildren(line("b", a.label), line("small", `${a.email} (${a.plan})`), line("p", a.note || "No note yet. Add one in Manage.", a.note ? "" : "none"));
      const r = el.getBoundingClientRect();
      const below = r.bottom + 6;
      const fits = below + card.offsetHeight <= doc.defaultView.innerHeight;
      card.style.top = `${fits ? below : Math.max(4, r.top - card.offsetHeight - 6)}px`;
      card.style.left = `${r.left + 40}px`;
      card.classList.add("on");
    };
    root.addEventListener("mouseover", show);
    root.addEventListener("focusin", show);
    root.addEventListener("mouseleave", hide);
    root.addEventListener("focusout", hide);
    root.addEventListener("click", hide);
  }

  // src/shared/types.ts
  var ACCOUNT_COLORS = ["#c96442", "#7d8b4e", "#5b7aa6", "#8e5a8a", "#b0893e", "#4f8f87"];

  // src/popup/image.ts
  async function shrink(file, square) {
    const img = await createImageBitmap(file);
    const side = Math.min(img.width, img.height);
    const scale = square ? 64 / side : Math.min(1, 1200 / Math.max(img.width, img.height));
    const canvas = document.createElement("canvas");
    canvas.width = square ? 64 : Math.max(1, Math.round(img.width * scale));
    canvas.height = square ? 64 : Math.max(1, Math.round(img.height * scale));
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    const w = img.width * scale;
    const h = img.height * scale;
    ctx.drawImage(img, (canvas.width - w) / 2, (canvas.height - h) / 2, w, h);
    img.close();
    return canvas.toDataURL("image/jpeg", 0.8);
  }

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

  // src/shared/usageFormat.ts
  function levelOf(percent) {
    if (percent >= 90) return "crit";
    if (percent >= 70) return "warn";
    return "ok";
  }
  function formatAge(ms) {
    const min = Math.floor(ms / 6e4);
    if (min < 1) return "just now";
    if (min < 60) return `${min}m ago`;
    const h = Math.floor(min / 60);
    if (h < 48) return `${h}h ago`;
    return `${Math.floor(h / 24)}d ago`;
  }
  var DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  var pad = (n) => String(n).padStart(2, "0");
  function formatReset(resetsAt, now) {
    if (!resetsAt) return "";
    const t = Date.parse(resetsAt);
    if (Number.isNaN(t)) return "";
    const diff = t - now;
    if (diff < 24 * 36e5) {
      const total = Math.max(0, Math.round(diff / 6e4));
      const h = Math.floor(total / 60);
      const m = total % 60;
      return h > 0 ? `in ${h}h ${m}m` : `in ${m}m`;
    }
    const d = new Date(t);
    return `${DAYS[d.getDay()]} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }
  function resetTitle(limits2, now) {
    return limits2.map((l) => ({ l, when: formatReset(l.resetsAt, now) })).filter((x) => x.when).map((x) => `${x.l.label} resets ${x.when}`).join(" \xB7 ");
  }

  // src/background/sortAccounts.ts
  var PLAN_RANK = (plan) => {
    const p = plan.toLowerCase();
    if (p.includes("max")) return 0;
    if (p.includes("pro")) return 1;
    if (p.includes("team")) return 2;
    if (p.includes("enterprise")) return 3;
    return 4;
  };
  function sortAccounts(accounts, usageById, mode = "manual", nowMs = Date.now()) {
    const out = [...accounts];
    if (mode === "manual") return out;
    const pinnedFirst = (a, b) => Number(usageById[b.id]?.pinned ?? false) - Number(usageById[a.id]?.pinned ?? false);
    const tie = (a, b) => a.label.localeCompare(b.label) || a.id.localeCompare(b.id);
    out.sort((a, b) => {
      const pin = pinnedFirst(a, b);
      if (pin) return pin;
      const ua = usageById[a.id];
      const ub = usageById[b.id];
      switch (mode) {
        case "freshFirst": {
          const coolingA = Boolean(ua?.cooldownUntil && ua.cooldownUntil > nowMs);
          const coolingB = Boolean(ub?.cooldownUntil && ub.cooldownUntil > nowMs);
          return Number(coolingA) - Number(coolingB) || Number(ua?.today.firstOpenedAt !== null && ua !== void 0) - Number(ub?.today.firstOpenedAt !== null && ub !== void 0) || tie(a, b);
        }
        case "leastUsed":
          return (ua?.activeMsToday ?? 0) - (ub?.activeMsToday ?? 0) || tie(a, b);
        case "mostUsed":
          return (ub?.activeMsToday ?? 0) - (ua?.activeMsToday ?? 0) || tie(a, b);
        case "recent":
          return (b.lastUsedAt ?? 0) - (a.lastUsedAt ?? 0) || tie(a, b);
        case "firstOpened":
          return (ua?.today.firstOpenedAt ?? Number.MAX_SAFE_INTEGER) - (ub?.today.firstOpenedAt ?? Number.MAX_SAFE_INTEGER) || tie(a, b);
        case "cooldownSoon": {
          const ca = ua?.cooldownUntil && ua.cooldownUntil > nowMs ? ua.cooldownUntil : Number.MAX_SAFE_INTEGER;
          const cb = ub?.cooldownUntil && ub.cooldownUntil > nowMs ? ub.cooldownUntil : Number.MAX_SAFE_INTEGER;
          return ca - cb || tie(a, b);
        }
        case "label":
          return a.label.localeCompare(b.label) || tie(a, b);
        case "plan":
          return PLAN_RANK(a.plan) - PLAN_RANK(b.plan) || a.plan.localeCompare(b.plan) || tie(a, b);
        default:
          return tie(a, b);
      }
    });
    return out;
  }
  function filterAccounts(accounts, usageById, options = {}, nowMs = Date.now()) {
    const chip = options.chip ?? "all";
    const query = (options.query ?? "").trim().toLocaleLowerCase();
    const tag = options.tag?.trim().toLocaleLowerCase();
    return accounts.filter((account) => {
      const usage = usageById[account.id];
      const cooldown = usage?.cooldownUntil !== null && usage?.cooldownUntil !== void 0 && usage.cooldownUntil > nowMs;
      switch (chip) {
        case "unused":
          if (usage && usage.today.firstOpenedAt !== null) return false;
          break;
        case "used":
          if (!usage || usage.today.firstOpenedAt === null) return false;
          break;
        case "cooldown":
          if (!cooldown) return false;
          break;
        case "signedOut":
          if (account.status !== "signedOut") return false;
          break;
      }
      if (tag && !usage?.tags.some((x) => x.toLocaleLowerCase() === tag)) return false;
      if (!query) return true;
      const haystack = [account.label, account.email, account.note ?? "", ...usage?.tags ?? []].join("\n").toLocaleLowerCase();
      return haystack.includes(query);
    });
  }

  // src/popup/view.ts
  var plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
  var labelOf = (s, id) => s.accounts.find((a) => a.id === id)?.label ?? "account";
  var head = (title, back = false) => `<header class="head">${back ? `<button class="btn ghost back" data-action="back" aria-label="Back">\u2039</button>` : ""}<span class="title">${esc(title)}</span></header>`;
  var duration = (ms) => {
    const total = Math.max(0, Math.floor(ms / 6e4));
    return total >= 60 ? `${Math.floor(total / 60)}h ${total % 60}m` : `${total}m`;
  };
  var meter = (pct) => `<span class="segs ${levelOf(pct)}">${Array.from({ length: 10 }, (_, i) => `<i${i < Math.ceil(pct / 10) ? ' class="on"' : ""}></i>`).join("")}</span>`;
  function limits(a, s, now) {
    const list = s.usage[a.id]?.limits.slice(0, 3) ?? [];
    const stale = a.id !== s.activeId;
    if (!list.length) return "";
    return `<div class="limits usage${stale ? " stale" : ""}" title="${esc(resetTitle(s.usage[a.id].limits, now))}">${list.map((l) => {
      const p = Math.round(l.percent);
      const reset = formatReset(l.resetsAt, now);
      return `<div class="u ${levelOf(l.percent)}"><span>${esc(l.label)} limit: ${p}% used</span><span class="line">${meter(p)} ${p}%${reset ? ` \xB7 ${esc(reset)}` : ""}</span></div>`;
    }).join("")}${stale ? `<span class="asof">as of ${esc(formatAge(now - s.usage[a.id].fetchedAt))}</span>` : ""}</div>`;
  }
  function row(a, i, s, now) {
    const active = a.id === s.activeId;
    const signedOut = a.status === "signedOut";
    const stats = s.activity?.[a.id];
    const pinned = stats?.pinned ?? false;
    const id = esc(a.id);
    const action = signedOut ? "signin" : "switch";
    const when = signedOut ? "Signed out" : active ? a.expiresAt ? `Session: ${new Date(a.expiresAt).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })} (Active)` : "Active" : a.lastUsedAt ? `Last active: ${formatAge(now - a.lastUsedAt)}` : "Not used yet";
    return `<div class="card" data-account-id="${id}">
    <div class="row acct${active ? " active" : ""}" data-action="${action}" data-id="${id}">
      <span class="av ${signedOut ? "off" : active ? "on" : ""}">${avatarHtml(a.label, a.color, a.avatar)}</span>
      <div class="body">
        <div class="name"><span class="label">${esc(a.label)}</span><span class="badge">${esc(a.plan)}</span>${s.privateIds?.includes(a.id) ? `<span class="pvt">In private</span>` : ""}<span class="grow"></span>${accountRowParts(a, i, s).right}
          ${signedOut ? "" : `<button class="btn pin" data-action="pin" data-id="${id}" title="${pinned ? "Unpin account" : "Pin account"}">${pinned ? "\u2605" : "\u2606"}</button><button class="btn private" data-action="private" data-id="${id}" title="Open in a private tab">Private</button>`}</div>
        <div class="sub">${accountRowParts(a, i, s).sub} \xB7 ${esc(when)}</div>
        ${signedOut ? "" : limits(a, s, now)}${a.note ? `<div class="memo">${esc(a.note)}</div>` : ""}
        <div class="acts"><button class="btn" data-action="${action}" data-id="${id}">${signedOut ? "Sign in" : "\u21C4 Switch"}</button><button class="btn" data-action="manage">\u270E Edit</button></div>
      </div>
    </div>
  </div>`;
  }
  function renderList(s, now, view) {
    const limited = s.accounts.filter((x) => (s.usage[x.id]?.limits ?? []).some((l) => l.percent >= 100)).length;
    const signedIn = s.accounts.filter((x) => x.status !== "signedOut").length;
    const top = `<header class="head"><span class="title"><img class="logo" src="icons/icon-32.png" width="22" height="22" alt=""> Claude Account Switcher</span><span class="kbd" title="Open this popup">\u2325\u21E7A</span><span class="grow"></span><span class="health">${signedIn - limited} Active / ${limited} Limited</span></header>`;
    const status = s.switchingTo ? `<div class="status"><span class="spinner"></span> Switching to ${esc(labelOf(s, s.switchingTo))}\u2026</div>` : s.lastSwitch && now - s.lastSwitch.at < 1e4 ? `<div class="status muted">${s.lastSwitch.reloadedTabs > 0 ? `Reloaded ${plural(s.lastSwitch.reloadedTabs, "claude.ai tab")}` : "Switched"}</div>` : "";
    const d = s.activityDigest;
    const used = d && d.totalAccounts ? Math.round(d.usedAccounts / d.totalAccounts * 100) : 0;
    const last = s.prefs.lastBackupAt;
    const digest = d ? `<div class="tiles"><div><b>Daily usage</b><span>${d.usedAccounts} / ${d.totalAccounts} used \xB7 ${used}%</span><span class="bar"><i style="width:${used}%"></i></span></div><div><b>Active sessions</b><span>${duration(d.activeMs)} active \xB7 ${d.readyAccounts} ready</span></div><div data-action="manage"><b>Backup</b><span>${last ? `\u2713 ${esc(formatAge(now - last))}` : "None yet"} \xB7 Back up</span></div></div>` : "";
    const health = s.activeId ? s.serviceHealth?.[s.activeId] : void 0;
    const healthNotice = health?.lastStatus === 429 ? `<div class="health-notice">Server reported a rate limit.${health.retryAfter ? ` Retry after ${esc(new Date(health.retryAfter).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }))}.` : " Wait for the server's limit to clear."}</div>` : health?.challenge ? `<div class="health-notice">A browser security challenge was returned. Complete it in Claude before retrying.</div>` : "";
    const lastBackup = s.prefs.lastBackupAt ?? 0;
    const accountsAfterBackup = Boolean(s.backupNeedsUpdate);
    const backupOld = !lastBackup || now - lastBackup > 7 * 864e5 || accountsAfterBackup;
    const backupNotice = backupOld ? `<div class="backup-notice">Backup reminder: ${accountsAfterBackup ? "an account changed since the last backup." : lastBackup ? "your last backup is over 7 days old." : "no full backup recorded yet."} <button class="btn" data-action="manage">Back up now</button></div>` : "";
    const updateNotice = s.updateInfo?.updateAvailable && s.updateInfo.releaseUrl ? `<div class="update-notice">Version ${esc(s.updateInfo.latestVersion ?? "")} is available. <a href="${esc(s.updateInfo.releaseUrl)}" target="_blank" rel="noreferrer">View release</a></div>` : "";
    const sorted = sortAccounts(s.accounts, s.activity ?? {}, view.sortMode, now);
    const filtered = filterAccounts(sorted, s.activity ?? {}, { chip: view.chip, query: view.query, tag: view.tag }, now);
    const visibleIds = new Set(filtered.map((a) => a.id));
    const tags = [...new Set(Object.values(s.activity ?? {}).flatMap((x) => x.tags))].sort((a, b) => a.localeCompare(b));
    const body = s.accounts.length ? `<div class="toolbar"><input class="input slim" id="find" value="${esc(view.query)}" placeholder="Search label, email, note, tag\u2026" aria-label="Search accounts"><div class="seg">${[["manual", "Manual"], ["freshFirst", "Auto"]].map(([mode, text]) => `<button data-action="sort" data-value="${mode}" aria-pressed="${view.sortMode === mode}">${text}</button>`).join("")}</div></div>
      <div class="tag-filter"><select class="input slim" id="tag"><option value="">All groups (Default)</option>${tags.map((tag) => `<option value="${esc(tag)}"${view.tag === tag ? " selected" : ""}>${esc(tag)}</option>`).join("")}</select></div>
      <div class="filter-chips">${["all", "unused", "used", "cooldown", "signedOut"].map((chip) => `<button class="chip" data-action="chip" data-chip="${chip}" aria-pressed="${view.chip === chip}">${chip === "all" ? "All" : chip === "unused" ? "Unused" : chip === "used" ? "Used" : chip === "cooldown" ? "Resting" : "Signed out"} <em>${filterAccounts(s.accounts, s.activity ?? {}, { chip, query: "", tag: view.tag }, now).length}</em></button>`).join("")}</div>
      <div class="list">${sorted.map((a, i) => row(a, i, s, now).replace(`data-account-id="${esc(a.id)}"`, `data-account-id="${esc(a.id)}"${visibleIds.has(a.id) ? "" : " hidden"}`)).join("")}</div>` : `<div class="empty"><p>No accounts yet.</p><p class="muted">+ Add account first saves the claude.ai account you're signed into, then opens claude.ai signed out so you can sign in to another.</p></div>`;
    const foot = `<footer class="foot"><button class="btn primary" data-action="addIntro">+ Add account</button><button class="btn" data-action="manage">Manage &amp; settings \u2699</button><span class="muted count">${plural(s.accounts.length, "account")} loaded</span></footer>`;
    return top + status + digest + healthNotice + backupNotice + updateNotice + body + foot;
  }
  function renderAddIntro() {
    return `${head("Add account", true)}<div class="pane"><p>First we save the claude.ai account you're signed into (if any). Then claude.ai opens signed out, so you can sign in to another account with Google or email.</p><p class="muted">Open the email magic link in this Chrome profile.</p><button class="btn primary block" data-action="addStart">Open claude.ai login</button></div>`;
  }
  function renderAdd(s) {
    const a = s.add;
    const target = s.accounts.find((x) => x.id === a.targetAccountId);
    switch (a.phase) {
      case "waitingLogin": {
        const hint = a.message ? `<p class="err">${esc(a.message)}</p>` : `<p class="muted">Google or email magic link, in the claude.ai tab we opened. It gives up after 15 minutes.</p>`;
        return `${head("Add account")}<div class="pane"><p><span class="spinner"></span> Waiting for you to sign in${target ? ` as ${esc(target.email)}` : ""}\u2026</p>${hint}<button class="btn block" data-action="addCancel">Cancel</button></div>`;
      }
      case "saved": {
        const acct = s.accounts.find((x) => x.id === a.savedAccountId);
        return `${head("Account saved")}<div class="pane"><p class="ok">\u2713 ${a.isNew ? "Saved" : "Updated"} ${esc(acct?.email ?? "")} \xB7 ${esc(acct?.plan ?? "")}</p><label class="field"><span class="muted">Label</span><input class="input" id="label" maxlength="32" value="${esc(acct?.label ?? "")}"></label><button class="btn primary block" data-action="addDone" data-id="${esc(a.savedAccountId ?? "")}">Done</button></div>`;
      }
      case "mismatch":
        return `${head("Different account")}<div class="pane"><p>You signed in as ${esc(a.mismatchEmail ?? "")}, not ${esc(target?.email ?? "the account you picked")}.</p><button class="btn primary block" data-action="mismatchAdd">Add ${esc(a.mismatchEmail ?? "")} as a new account</button><button class="btn block" data-action="mismatchCancel">Cancel</button></div>`;
      case "error":
        return `${head("Something went wrong")}<div class="pane"><p class="err">${esc(a.message ?? "")}</p><button class="btn block" data-action="addDismiss">Close</button></div>`;
      default:
        return "";
    }
  }
  var filePick = (text, action, id = "") => `<label class="btn ghost filebtn">${text}<input type="file" accept="image/*" data-action="${action}" data-id="${esc(id)}"></label>`;
  function renderManage(s, v) {
    const rows = s.accounts.map((a, i) => {
      const isActive = a.id === s.activeId;
      const pinned = s.activity?.[a.id]?.pinned ?? false;
      const usageMeta = s.activity?.[a.id];
      return `<div class="mrow" data-row="${esc(a.id)}"><button class="avatar-btn" draggable="true" data-action="color" data-id="${esc(a.id)}" title="Change colour">${avatarHtml(a.label, a.color, a.avatar)}</button><input class="input slim" data-action="rename" data-id="${esc(a.id)}" value="${esc(a.label)}" maxlength="32" aria-label="Label for ${esc(a.email)}"><button class="btn ghost" data-action="pin" data-id="${esc(a.id)}">${pinned ? "\u2605 Pinned" : "\u2606 Pin"}</button>${a.avatar ? `<button class="btn ghost" data-action="noavatar" data-id="${esc(a.id)}">No photo</button>` : filePick("Photo", "avatar", a.id)}<button class="btn ghost icon" data-action="up" data-id="${esc(a.id)}" aria-label="Move up"${i === 0 ? " disabled" : ""}>\u2191</button><button class="btn ghost icon" data-action="down" data-id="${esc(a.id)}" aria-label="Move down"${i === s.accounts.length - 1 ? " disabled" : ""}>\u2193</button><button class="btn ghost danger" data-action="remove" data-id="${esc(a.id)}"${isActive ? ' disabled title="Switch to another account first"' : ""}>${v.confirmRemoveId === a.id ? "Confirm" : "Remove"}</button><input class="input slim mnote" data-action="note" data-id="${esc(a.id)}" value="${esc(a.note ?? "")}" maxlength="200" placeholder="Note shown on hover" aria-label="Note for ${esc(a.email)}"><input class="input slim mnote" data-action="defaultUrl" data-id="${esc(a.id)}" value="${esc(usageMeta?.defaultUrl ?? "")}" placeholder="Default Claude project URL (optional)" aria-label="Default Claude project URL for ${esc(a.email)}">${`<input class="input slim mnote" data-action="tags" data-id="${esc(a.id)}" value="${esc((usageMeta?.tags ?? []).join(", "))}" placeholder="Tags: Coding, Writing\u2026" aria-label="Tags for ${esc(a.email)}"><input class="input slim mnote" type="number" min="1" max="1440" data-action="dailyLimit" data-id="${esc(a.id)}" value="${usageMeta?.dailyLimitMs ? Math.round(usageMeta.dailyLimitMs / 6e4) : ""}" placeholder="Daily soft cap (minutes)" aria-label="Daily soft cap in minutes">`}${a.expiresAt && a.expiresAt - Date.now() < 48 * 60 * 6e4 ? `<span class="mnote err">Session expires in less than 48 hours.</span>` : ""}</div>`;
    }).join("");
    const seg = (pref, options, current) => `<div class="seg" role="group" aria-label="${pref}">${options.map(([value, text]) => `<button data-action="pref" data-pref="${pref}" data-value="${value}" aria-pressed="${value === current}">${text}</button>`).join("")}</div>`;
    const toggle = (pref, label) => `<div class="prefrow"><span>${label}</span><button class="switch" role="switch" data-action="toggle" data-pref="${pref}" aria-checked="${!!s.prefs[pref]}" aria-label="${label}"></button></div>`;
    const backupAt = s.prefs.lastBackupAt ? new Date(s.prefs.lastBackupAt).toLocaleString() : "Never";
    return `${head("Manage", true)}<div class="pane">${rows || `<p class="muted">No accounts yet.</p>`}</div><hr class="divider"><div class="pane prefs"><div class="prefrow"><span>Theme</span>${seg("theme", [["system", "system"], ["dark", "dark"], ["light", "light"]], s.prefs.theme)}</div><div class="prefrow"><span>Scene</span>${seg("scene", [["aurora", "aurora"], ["sunset", "sunset"], ["ocean", "ocean"], ["forest", "forest"]], s.prefs.scene ?? "aurora")}</div><div class="prefrow"><span>Switch nudge</span>${seg("nudgeAt", [["0", "off"], ["70", "70%"], ["80", "80%"], ["90", "90%"]], String(s.prefs.nudgeAt ?? 80))}</div><div class="prefrow"><span>Style</span>${seg("style", [["app", "Claude"], ["cli", "CLI"]], s.prefs.style)}</div>${toggle("inPageSwitcher", "Switcher on claude.ai")}${toggle("badge", "Usage badge on the toolbar icon")}${toggle("compact", "Compact list")}${toggle("privacyMode", "Streamer / privacy mode")}<div class="prefrow"><span>Background</span><span>${filePick("Choose picture", "background")}${s.prefs.background ? `<button class="btn ghost" data-action="nobg">Reset</button>` : ""}</span></div>${s.prefs.background ? ["blur", "dim"].map((k) => `<div class="prefrow"><span>Wallpaper ${k}</span><input type="range" data-action="${k}" min="0" max="${k === "blur" ? 20 : 80}" value="${s.prefs[k] ?? 0}" aria-label="Wallpaper ${k}"></div>`).join("") : ""}
    <hr class="divider"><p class="muted note">Encrypted full backup \xB7 last backup: ${esc(backupAt)}</p>
    <div class="backup-actions"><input class="input slim" type="password" id="pass" placeholder="Backup passphrase (8+ chars)" aria-label="Backup passphrase"><button class="btn ghost" data-action="exportFull">Export full</button><label class="btn ghost filebtn">Import full<input type="file" data-action="importFull" accept=".json,.backup,application/json"></label></div>
    <div class="backup-actions"><button class="btn ghost" data-action="exportCsv">Export CSV</button><button class="btn ghost" data-action="updateCheck">Check updates</button>${s.preUpdateBackupAvailable ? '<button class="btn ghost danger" data-action="rollback">Restore pre-update snapshot</button>' : ""}</div>
    <p class="muted note">Backup files contain account session cookies. Keep the encrypted file private and remember your passphrase; it is not stored by the extension. Saved sessions are stored unencrypted in this Chrome profile.</p>
    <p class="muted note">Window closes while choosing a picture? <a href="popup.html#manage" target="_blank">Open settings in a tab</a></p>
  </div>`;
  }
  var withBanner = (html, error) => error ? html.replace("</header>", () => `</header><div class="error" role="alert">${esc(error)}</div>`) : html;
  function renderPrivateNotice() {
    return `${head("Private window")}<div class="pane"><p>This window has its own claude.ai login.</p><p class="muted">Switching and adding accounts only change your normal windows, so open this from one of those.</p></div>`;
  }
  function render(s, v, now, localError = null) {
    const err = localError ?? s.error;
    if (s.add.phase !== "idle") return withBanner(renderAdd(s), err);
    if (v.screen === "addIntro") return withBanner(renderAddIntro(), err);
    if (v.screen === "manage") return withBanner(renderManage(s, v), err);
    return withBanner(renderList(s, now, v), err);
  }

  // src/popup/popup.ts
  function applyPrefs(doc, s) {
    const html = doc.documentElement;
    if (s.prefs.theme === "system") html.removeAttribute("data-theme");
    else html.setAttribute("data-theme", s.prefs.theme);
    html.setAttribute("data-style", s.prefs.style);
    const bg = s.prefs.background;
    html.setAttribute("data-scene", s.prefs.scene ?? "aurora");
    html.toggleAttribute("data-bg", !!bg);
    html.toggleAttribute("data-compact", !!s.prefs.compact);
    html.toggleAttribute("data-privacy", !!s.prefs.privacyMode);
    html.style.setProperty("--wall", bg ? `url("${bg}")` : "none");
    html.style.setProperty("--blur", `${s.prefs.blur ?? 0}px`);
    html.style.setProperty("--dim", String((s.prefs.dim ?? 0) / 100));
    if (doc.body) Object.assign(doc.body.style, { backgroundImage: bg ? `url("${bg}")` : "", backgroundSize: bg ? "cover" : "", backgroundPosition: bg ? "center" : "" });
  }
  var isEditable = (t) => t instanceof HTMLElement && (t.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(t.tagName));
  function mount(root, send, initial, now = Date.now) {
    let state = initial;
    let failure = null;
    const view = { screen: "list", confirmRemoveId: null, sortMode: "manual", chip: "all", query: "", tag: null };
    const doc = root.ownerDocument;
    let lastHtml = null;
    const selectorOf = (el) => {
      const q = (v) => v.replace(/["\\]/g, "\\$&");
      if (el.id) return `#${el.id}`;
      const action = el.dataset.action;
      if (!action) return null;
      return ["id", "pref", "value"].reduce(
        (sel, k) => el.dataset[k] !== void 0 ? `${sel}[data-${k}="${q(el.dataset[k])}"]` : sel,
        `[data-action="${q(action)}"]`
      );
    };
    let query = "";
    const applyFilter = () => {
      const find = root.querySelector("#find");
      if (find && find.value !== query) find.value = query;
      const matches = new Set(filterAccounts(state.accounts, state.activity ?? {}, { chip: view.chip, query, tag: view.tag }, Date.now()).map((a) => a.id));
      for (const card of root.querySelectorAll(".card[data-account-id]")) {
        card.hidden = !matches.has(card.dataset.accountId ?? "");
      }
    };
    const draw = () => {
      applyPrefs(doc, state);
      const html = render(state, view, now(), failure);
      if (html === lastHtml) return;
      const active = doc.activeElement instanceof HTMLElement && root.contains(doc.activeElement) ? doc.activeElement : null;
      const sel = active ? selectorOf(active) : null;
      const typed = active instanceof HTMLInputElement && active.type !== "file" ? { value: active.value, start: active.selectionStart, end: active.selectionEnd } : null;
      const scrolled = root.querySelector(".list")?.scrollTop ?? 0;
      root.innerHTML = html;
      lastHtml = html;
      applyFilter();
      const list = root.querySelector(".list");
      if (list) list.scrollTop = scrolled;
      const next = sel ? root.querySelector(sel) : null;
      if (!next) return;
      next.focus({ preventScroll: true });
      if (typed && next instanceof HTMLInputElement) {
        next.value = typed.value;
        if (typed.start !== null && typed.end !== null) next.setSelectionRange(typed.start, typed.end);
      }
    };
    const run = async (req) => {
      try {
        await send(req);
        if (failure !== null) {
          failure = null;
          draw();
        }
        return true;
      } catch (e) {
        failure = e instanceof Error ? e.message : String(e);
        draw();
        return false;
      }
    };
    const fire = (req) => void run(req);
    const passphrase = () => root.querySelector("#pass")?.value ?? "";
    const showError = (e) => {
      failure = e instanceof Error ? e.message : String(e);
      draw();
    };
    root.addEventListener("input", (e) => {
      const t = e.target;
      if (t.id !== "find") return;
      query = t.value;
      view.query = query;
      applyFilter();
    });
    let drag = "";
    const rowOf = (e) => e.target.closest("[data-row]")?.dataset.row ?? "";
    root.addEventListener("dragstart", (e) => drag = rowOf(e));
    root.addEventListener("dragover", (e) => {
      if (drag && rowOf(e)) e.preventDefault();
    });
    root.addEventListener("drop", (e) => {
      const order = state.accounts.map((a) => a.id);
      const to = order.indexOf(rowOf(e));
      if (!drag || to < 0) return;
      e.preventDefault();
      order.splice(to, 0, ...order.splice(order.indexOf(drag), 1));
      drag = "";
      fire({ type: "account:reorder", order });
    });
    root.addEventListener("click", (e) => {
      const mail = e.target.closest(".row .email");
      if (mail) {
        const text = state.accounts.find((a) => a.id === mail.closest(".row")?.dataset.id)?.email ?? "";
        void navigator.clipboard.writeText(text).then(() => {
          mail.textContent = "Copied";
          setTimeout(() => mail.textContent = text, 1e3);
        });
        return;
      }
      const el = e.target?.closest("[data-action]");
      if (!el || el instanceof HTMLButtonElement && el.disabled) return;
      const id = el.dataset.id ?? "";
      if (el.dataset.action !== "remove" && view.confirmRemoveId !== null) {
        view.confirmRemoveId = null;
        draw();
      }
      switch (el.dataset.action) {
        case "switch":
          fire({ type: "switch", accountId: id });
          break;
        case "private":
          fire({ type: "private:open", accountId: id });
          break;
        case "sort":
          view.sortMode = el.dataset.value;
          draw();
          break;
        case "chip":
          view.chip = el.dataset.chip;
          draw();
          break;
        case "pin": {
          const pinned = state.activity?.[id]?.pinned ?? false;
          fire({ type: "usage:setMeta", accountId: id, patch: { pinned: !pinned } });
          break;
        }
        case "noavatar":
          fire({ type: "account:update", accountId: id, patch: { avatar: null } });
          break;
        case "nobg":
          fire({ type: "prefs:update", patch: { background: "" } });
          break;
        case "signin":
          fire({ type: "addAccount:start", targetAccountId: id });
          break;
        case "addIntro":
          view.screen = "addIntro";
          draw();
          break;
        case "addStart":
          view.screen = "list";
          fire({ type: "addAccount:start" });
          break;
        case "addCancel":
          fire({ type: "addAccount:cancel" });
          break;
        case "addDone": {
          const label = root.querySelector("#label")?.value ?? "";
          void run({ type: "account:update", accountId: id, patch: { label } }).then(
            (saved) => saved ? run({ type: "addAccount:dismiss" }) : void 0
          );
          break;
        }
        case "addDismiss":
          fire({ type: "addAccount:dismiss" });
          break;
        case "mismatchAdd":
          fire({ type: "addAccount:resolveMismatch", addAsNew: true });
          break;
        case "mismatchCancel":
          fire({ type: "addAccount:resolveMismatch", addAsNew: false });
          break;
        case "manage":
          view.screen = "manage";
          draw();
          break;
        case "back":
          view.screen = "list";
          view.confirmRemoveId = null;
          draw();
          break;
        case "color": {
          const a = state.accounts.find((x) => x.id === id);
          if (a) fire({ type: "account:update", accountId: id, patch: { color: (a.color + 1) % ACCOUNT_COLORS.length } });
          break;
        }
        case "up":
        case "down": {
          const order = state.accounts.map((a) => a.id);
          const i = order.indexOf(id);
          const j = el.dataset.action === "up" ? i - 1 : i + 1;
          if (i < 0 || j < 0 || j >= order.length) break;
          [order[i], order[j]] = [order[j], order[i]];
          fire({ type: "account:reorder", order });
          break;
        }
        case "remove":
          if (view.confirmRemoveId === id) {
            view.confirmRemoveId = null;
            fire({ type: "account:remove", accountId: id });
          } else {
            view.confirmRemoveId = id;
            draw();
          }
          break;
        case "export":
        case "exportFull":
          send({ type: "backup:exportFull", passphrase: passphrase() }).then((data) => {
            const url = URL.createObjectURL(new Blob([data], { type: "application/json" }));
            const a = doc.createElement("a");
            a.href = url;
            a.download = "claude-account-switcher-full-backup.json";
            a.click();
            URL.revokeObjectURL(url);
          }, showError);
          break;
        case "exportCsv":
          fire({ type: "backup:exportCsv" });
          break;
        case "updateCheck":
          fire({ type: "update:check" });
          break;
        case "rollback":
          void send({ type: "update:restorePreUpdate" }).then((restored) => {
            failure = restored ? "Pre-update data restored. Reopen the popup to refresh the restored state." : "No pre-update snapshot was found.";
            draw();
          }, showError);
          break;
        case "pref": {
          const pref = el.dataset.pref;
          fire({ type: "prefs:update", patch: { [pref]: pref === "nudgeAt" ? Number(el.dataset.value) : el.dataset.value } });
          break;
        }
        case "toggle": {
          const pref = el.dataset.pref;
          fire({ type: "prefs:update", patch: { [pref]: !state.prefs[pref] } });
          break;
        }
      }
    });
    root.addEventListener("change", (e) => {
      const el = e.target;
      const file = el.files?.[0];
      const kind = el.dataset.action;
      if (kind === "blur" || kind === "dim") fire({ type: "prefs:update", patch: { [kind]: Number(el.value) } });
      if (file && (kind === "import" || kind === "importFull")) void file.text().then((data) => run({ type: "backup:importFull", passphrase: passphrase(), data }));
      if (el.id === "sort") {
        view.sortMode = el.value;
        draw();
      }
      if (el.id === "tag") {
        view.tag = el.value || null;
        draw();
      }
      if (file && (kind === "avatar" || kind === "background")) {
        const id = el.dataset.id ?? "";
        shrink(file, kind === "avatar").then(
          (url) => fire(kind === "avatar" ? { type: "account:update", accountId: id, patch: { avatar: url } } : { type: "prefs:update", patch: { background: url } }),
          () => {
            failure = "Could not read that picture.";
            draw();
          }
        );
      }
      if (el.dataset.action === "note" && el.dataset.id) fire({ type: "account:update", accountId: el.dataset.id, patch: { note: el.value } });
      if (el.dataset.action === "tags" && el.dataset.id) fire({ type: "usage:setMeta", accountId: el.dataset.id, patch: { tags: el.value.split(",").map((x) => x.trim()).filter(Boolean) } });
      if (el.dataset.action === "dailyLimit" && el.dataset.id) fire({ type: "usage:setMeta", accountId: el.dataset.id, patch: { dailyLimitMs: el.value ? Number(el.value) * 6e4 : null } });
      if (el.dataset.action === "defaultUrl" && el.dataset.id) fire({ type: "usage:setMeta", accountId: el.dataset.id, patch: { defaultUrl: el.value.trim() } });
      if (el.dataset.action === "rename" && el.dataset.id) fire({ type: "account:update", accountId: el.dataset.id, patch: { label: el.value } });
    });
    doc.addEventListener("keydown", (e) => {
      if (view.screen !== "list" || state.add.phase !== "idle" || e.ctrlKey || e.metaKey || e.altKey || isEditable(e.target)) return;
      const rows = [...root.querySelectorAll(".card:not([hidden]) .row")];
      const at = rows.indexOf(doc.activeElement);
      const step = e.key === "ArrowDown" || e.key === "j" ? 1 : e.key === "ArrowUp" || e.key === "k" ? -1 : 0;
      const id = rows[at]?.dataset.id;
      if (step) {
        e.preventDefault();
        rows[Math.max(0, Math.min(rows.length - 1, at + step))]?.focus();
      } else if (e.key === "/") {
        e.preventDefault();
        root.querySelector("#find")?.focus();
      } else if (e.key === "p" && id) fire({ type: "private:open", accountId: id });
      else if (e.key === "e" && id) {
        e.preventDefault();
        view.screen = "manage";
        draw();
        root.querySelector(`[data-action="note"][data-id="${id}"]`)?.focus();
      }
      const m = /^Digit([1-9])$/.exec(e.code);
      const a = m ? state.accounts[Number(m[1]) - 1] : void 0;
      if (a && a.status === "ok") fire({ type: "switch", accountId: a.id });
    });
    draw();
    return {
      update(next) {
        state = next;
        draw();
      },
      current: () => state,
      view
    };
  }

  // src/popup/main.ts
  void (async () => {
    const root = document.getElementById("app");
    if (!root) return;
    if ((await chrome.windows.getCurrent()).incognito) {
      root.innerHTML = renderPrivateNotice();
      return;
    }
    let initial;
    try {
      initial = await sendToBackground({ type: "getState" });
    } catch (e) {
      root.textContent = e instanceof Error ? e.message : "Could not reach the extension";
      root.className = "error";
      return;
    }
    const app = mount(root, (req) => sendToBackground(req), initial);
    installHoverCard(root, app.current);
    document.documentElement.classList.add("intro");
    setTimeout(() => document.documentElement.classList.remove("intro"), 700);
    if (location.hash === "#manage") {
      app.view.screen = "manage";
      app.update(app.current());
    }
    chrome.runtime.onMessage.addListener((msg) => {
      const push = msg;
      if (push?.type === "state") app.update(push.state);
      return false;
    });
    setInterval(() => app.update(app.current()), 5e3);
  })();
})();
