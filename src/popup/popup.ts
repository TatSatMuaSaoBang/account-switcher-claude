import type { Request } from "../shared/messages";
import type { Prefs, UiState } from "../shared/types";
import { ACCOUNT_COLORS } from "../shared/types";
import { shrink } from "./image";
import { render, type ViewState } from "./view";

export type Send = (req: Request) => Promise<unknown>;

export function applyPrefs(doc: Document, s: UiState): void {
  const html = doc.documentElement;
  if (s.prefs.theme === "system") html.removeAttribute("data-theme");
  else html.setAttribute("data-theme", s.prefs.theme);
  html.setAttribute("data-style", s.prefs.style);
  const bg = s.prefs.background;
  html.setAttribute("data-scene", s.prefs.scene ?? "aurora");
  html.toggleAttribute("data-bg", !!bg);
  html.toggleAttribute("data-compact", !!s.prefs.compact);
  html.style.setProperty("--wall", bg ? `url("${bg}")` : "none");
  html.style.setProperty("--blur", `${s.prefs.blur ?? 0}px`);
  html.style.setProperty("--dim", String((s.prefs.dim ?? 0) / 100));
  if (doc.body) Object.assign(doc.body.style, { backgroundImage: bg ? `url("${bg}")` : "", backgroundSize: bg ? "cover" : "", backgroundPosition: bg ? "center" : "" });
}

const isEditable = (t: EventTarget | null): boolean =>
  t instanceof HTMLElement && (t.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(t.tagName));

export function mount(root: HTMLElement, send: Send, initial: UiState, now: () => number = Date.now) {
  let state = initial;
  let failure: string | null = null; // the last request the background answered with an error
  const view: ViewState = { screen: "list", confirmRemoveId: null };
  const doc = root.ownerDocument;

  let lastHtml: string | null = null;

  /** CSS selector for an element inside root, by what the view gives it (id, or data-action + data attributes). */
  const selectorOf = (el: HTMLElement): string | null => {
    const q = (v: string) => v.replace(/["\\]/g, "\\$&");
    if (el.id) return `#${el.id}`;
    const action = el.dataset.action;
    if (!action) return null;
    return (["id", "pref", "value"] as const).reduce(
      (sel, k) => (el.dataset[k] !== undefined ? `${sel}[data-${k}="${q(el.dataset[k]!)}"]` : sel),
      `[data-action="${q(action)}"]`,
    );
  };

  let query = "";
  const applyFilter = () => {
    const find = root.querySelector<HTMLInputElement>("#find");
    if (!find) return;
    find.value = query;
    for (const card of root.querySelectorAll<HTMLElement>(".card")) card.hidden = !(card.textContent ?? "").toLowerCase().includes(query.toLowerCase());
  };

  const draw = () => {
    applyPrefs(doc, state);
    const html = render(state, view, now(), failure);
    if (html === lastHtml) return; // nothing to show: keep the DOM, so typing, focus and caret survive the timer
    const active = doc.activeElement instanceof HTMLElement && root.contains(doc.activeElement) ? doc.activeElement : null;
    const sel = active ? selectorOf(active) : null;
    const typed = active instanceof HTMLInputElement && active.type !== "file" ? { value: active.value, start: active.selectionStart, end: active.selectionEnd } : null;
    const scrolled = root.querySelector(".list")?.scrollTop ?? 0;
    root.innerHTML = html;
    lastHtml = html;
    applyFilter();
    const list = root.querySelector(".list");
    if (list) list.scrollTop = scrolled; // a redraw must not jump a long list back to the top
    const next = sel ? root.querySelector<HTMLElement>(sel) : null;
    if (!next) return;
    next.focus({ preventScroll: true });
    if (typed && next instanceof HTMLInputElement) {
      next.value = typed.value;
      if (typed.start !== null && typed.end !== null) next.setSelectionRange(typed.start, typed.end);
    }
  };

  /** Sends a request; a failure is shown in the popup rather than lost. Resolves false on failure. */
  const run = async (req: Request): Promise<boolean> => {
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
  const fire = (req: Request) => void run(req);
  const passphrase = () => root.querySelector<HTMLInputElement>("#pass")?.value ?? "";
  const showError = (e: unknown) => {
    failure = e instanceof Error ? e.message : String(e);
    draw();
  };

  root.addEventListener("input", (e) => {
    const t = e.target as HTMLInputElement;
    if (t.id !== "find") return;
    query = t.value;
    applyFilter();
  });

  let drag = "";
  const rowOf = (e: Event) => (e.target as Element).closest<HTMLElement>("[data-row]")?.dataset.row ?? "";
  root.addEventListener("dragstart", (e) => (drag = rowOf(e)));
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
    const mail = (e.target as Element).closest<HTMLElement>(".row .email");
    if (mail) {
      const text = state.accounts.find((a) => a.id === mail.closest<HTMLElement>(".row")?.dataset.id)?.email ?? "";
      void navigator.clipboard.writeText(text).then(() => {
        mail.textContent = "Copied";
        setTimeout(() => (mail.textContent = text), 1000);
      });
      return;
    }
    const el = (e.target as Element | null)?.closest<HTMLElement>("[data-action]");
    if (!el || (el instanceof HTMLButtonElement && el.disabled)) return;
    const id = el.dataset.id ?? "";
    if (el.dataset.action !== "remove" && view.confirmRemoveId !== null) {
      view.confirmRemoveId = null; // Remove always needs its own confirmation
      draw();
    }
    switch (el.dataset.action) {
      case "switch":
        fire({ type: "switch", accountId: id });
        break;
      case "private":
        fire({ type: "private:open", accountId: id });
        break;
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
        const label = root.querySelector<HTMLInputElement>("#label")?.value ?? "";
        void run({ type: "account:update", accountId: id, patch: { label } }).then((saved) =>
          saved ? run({ type: "addAccount:dismiss" }) : undefined,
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
        [order[i], order[j]] = [order[j]!, order[i]!];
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
        send({ type: "backup:export", passphrase: passphrase() }).then((data) => {
          const a = doc.createElement("a");
          a.href = URL.createObjectURL(new Blob([data as string]));
          a.download = "claude-accounts.backup";
          a.click();
        }, showError);
        break;
      case "pref": {
        const pref = el.dataset.pref as "theme" | "style" | "scene" | "nudgeAt";
        fire({ type: "prefs:update", patch: { [pref]: pref === "nudgeAt" ? Number(el.dataset.value) : el.dataset.value } as Partial<Prefs> });
        break;
      }
      case "toggle": {
        const pref = el.dataset.pref as "inPageSwitcher" | "badge" | "compact" | "recent";
        fire({ type: "prefs:update", patch: { [pref]: !state.prefs[pref] } });
        break;
      }
    }
  });

  root.addEventListener("change", (e) => {
    const el = e.target as HTMLInputElement;
    const file = el.files?.[0];
    const kind = el.dataset.action;
    if (kind === "blur" || kind === "dim") fire({ type: "prefs:update", patch: { [kind]: Number(el.value) } });
    if (file && kind === "import") void file.text().then((data) => run({ type: "backup:import", passphrase: passphrase(), data }));
    if (file && (kind === "avatar" || kind === "background")) {
      const id = el.dataset.id ?? "";
      shrink(file, kind === "avatar").then(
        (url) => fire(kind === "avatar" ? { type: "account:update", accountId: id, patch: { avatar: url } } : { type: "prefs:update", patch: { background: url } }),
        () => {
          failure = "Could not read that picture.";
          draw();
        },
      );
    }
    if (el.dataset.action === "note" && el.dataset.id) fire({ type: "account:update", accountId: el.dataset.id, patch: { note: el.value } });
    if (el.dataset.action === "rename" && el.dataset.id) fire({ type: "account:update", accountId: el.dataset.id, patch: { label: el.value } });
  });

  doc.addEventListener("keydown", (e) => {
    if (view.screen !== "list" || state.add.phase !== "idle" || e.ctrlKey || e.metaKey || e.altKey || isEditable(e.target)) return;
    const rows = [...root.querySelectorAll<HTMLElement>(".card:not([hidden]) .row")];
    const at = rows.indexOf(doc.activeElement as HTMLElement);
    const step = e.key === "ArrowDown" || e.key === "j" ? 1 : e.key === "ArrowUp" || e.key === "k" ? -1 : 0;
    const id = rows[at]?.dataset.id;
    if (step) {
      e.preventDefault();
      rows[Math.max(0, Math.min(rows.length - 1, at + step))]?.focus();
    } else if (e.key === "/") {
      e.preventDefault();
      root.querySelector<HTMLElement>("#find")?.focus();
    } else if (e.key === "p" && id) fire({ type: "private:open", accountId: id });
    else if (e.key === "e" && id) {
      e.preventDefault();
      view.screen = "manage";
      draw();
      root.querySelector<HTMLElement>(`[data-action="note"][data-id="${id}"]`)?.focus();
    }
    const m = /^Digit([1-9])$/.exec(e.code);
    const a = m ? state.accounts[Number(m[1]) - 1] : undefined;
    if (a && a.status === "ok") fire({ type: "switch", accountId: a.id });
  });

  draw();
  return {
    update(next: UiState) {
      state = next;
      draw();
    },
    current: () => state,
    view,
  };
}
