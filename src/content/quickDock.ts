import type { Request } from "../shared/messages";
import type { UiState } from "../shared/types";

type Send = (req: Request) => Promise<unknown>;
type DockTab = "status" | "notes" | "prompts";
type NoteMode = "account" | "universal";
interface PromptSnippet { id: string; text: string; createdAt: number; }
interface PromptLast { text: string; at: number; }

const LAST_PROMPT_KEY = "cas:prompt:last";
const SNIPPETS_KEY = "cas:prompt:snippets";
const UNIVERSAL_NOTE_KEY = "cas:note:universal";
const html = (s: string): string => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const duration = (ms: number): string => {
  const total = Math.max(0, Math.floor(ms / 60_000));
  const h = Math.floor(total / 60);
  const m = total % 60;
  return h ? `${h}h ${m}m` : `${m}m`;
};
const clock = (ms: number | null): string => ms === null ? "—" : new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

function promptText(target: EventTarget | null): string {
  if (!(target instanceof HTMLElement)) return "";
  if (target instanceof HTMLTextAreaElement && !target.closest(".cas-dock-window")) return target.value.trim();
  if (target.isContentEditable || target.closest('[contenteditable="true"]')) {
    const el = target.closest<HTMLElement>('[contenteditable="true"]');
    return (el?.innerText ?? "").trim();
  }
  return "";
}

function currentComposerDraft(doc: Document, excludedHost: Element): string {
  const candidates = [
    ...doc.querySelectorAll<HTMLElement>('textarea, [contenteditable="true"]'),
  ].filter((el) => !excludedHost.contains(el) && el.getClientRects().length > 0);
  const target = candidates.find((el) => el.classList.contains("ProseMirror")) ?? candidates[0];
  if (!target) return "";
  return target instanceof HTMLTextAreaElement ? target.value.trim() : (target.innerText ?? target.textContent ?? "").trim();
}

function applyPrompt(doc: Document, text: string): boolean {
  const active = doc.activeElement;
  const candidates = [
    active instanceof HTMLElement && (active.isContentEditable || active instanceof HTMLTextAreaElement) ? active : null,
    doc.querySelector<HTMLElement>('[contenteditable="true"].ProseMirror'),
    doc.querySelector<HTMLElement>('[contenteditable="true"]'),
    doc.querySelector<HTMLTextAreaElement>("textarea"),
  ].filter((x): x is HTMLElement => x !== null);
  const target = candidates[0];
  if (!target) return false;
  target.focus();
  if (target instanceof HTMLTextAreaElement) {
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
    setter?.call(target, text);
    target.dispatchEvent(new Event("input", { bubbles: true }));
    target.dispatchEvent(new Event("change", { bubbles: true }));
    return true;
  }
  const selection = doc.getSelection();
  if (selection) {
    const range = doc.createRange();
    range.selectNodeContents(target);
    selection.removeAllRanges();
    selection.addRange(range);
  }
  const inserted = doc.execCommand("insertText", false, text);
  if (!inserted) {
    target.textContent = text;
    target.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: text }));
  }
  return true;
}

export function createQuickDock(root: ShadowRoot, doc: Document, send: Send) {
  const host = doc.createElement("div");
  host.className = "cas-switch cas-quick-dock";
  root.appendChild(host);

  let state: UiState | null = null;
  let tab: DockTab = "status";
  let noteMode: NoteMode = "account";
  let noteTimer: ReturnType<typeof setTimeout> | undefined;
  let noteAccountId: string | null = null;
  let snippets: PromptSnippet[] = [];
  let lastPrompt: PromptLast | null = null;
  let opened = false;

  const activeAccount = () => state?.accounts.find((a) => a.id === state?.activeId) ?? null;
  const noteKey = () => noteMode === "universal" ? UNIVERSAL_NOTE_KEY : noteAccountId ? `cas:note:account:${noteAccountId}` : UNIVERSAL_NOTE_KEY;

  const loadLocal = async () => {
    const key = noteKey();
    const data = await chrome.storage.local.get([key, LAST_PROMPT_KEY, SNIPPETS_KEY]);
    if (isPrompt(data[LAST_PROMPT_KEY])) lastPrompt = data[LAST_PROMPT_KEY];
    if (Array.isArray(data[SNIPPETS_KEY])) {
      snippets = data[SNIPPETS_KEY].filter((x): x is PromptSnippet =>
        x && typeof x.id === "string" && typeof x.text === "string" && typeof x.createdAt === "number",
      ).slice(-30);
    }
    if (opened && tab === "prompts") render();
    if (opened && tab === "notes") {
      const area = host.querySelector<HTMLTextAreaElement>("[data-note]");
      if (area) area.value = typeof data[key] === "string" ? data[key] as string : "";
    }
  };

  const isPrompt = (value: unknown): value is PromptLast =>
    !!value && typeof value === "object" && typeof (value as PromptLast).text === "string" && typeof (value as PromptLast).at === "number";

  const statusPanel = (): string => {
    const account = activeAccount();
    const activity = account && state?.activity?.[account.id];
    const health = account && state?.serviceHealth?.[account.id];
    const since = clock(activity?.today.firstOpenedAt ?? null);
    const healthMessage = health?.lastStatus === 429
      ? `<div class="cas-dock-alert">The server reported a rate limit.${health.retryAfter ? ` Retry after ${html(new Date(health.retryAfter).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }))}.` : ""}</div>`
      : health?.challenge
        ? `<div class="cas-dock-alert">A browser security challenge was returned. Complete it in this tab before retrying.</div>`
        : "";
    return `<div class="cas-dock-panel">
      <div class="cas-dock-account">${html(account?.label ?? "No active account")}</div>
      <div class="cas-dock-muted">${activity ? `Since ${since} · ${duration(activity.activeMsToday)} active` : "No activity recorded today"}</div>
      <div class="cas-dock-stats">
        <span>${activity?.today.opens ?? 0} opens</span><span>${activity?.today.switches ?? 0} switches</span><span>${activity?.today.requests ?? 0} completions</span>
      </div>
      <div class="cas-dock-muted">${activity?.window ? `Local activity window resets in ${duration(activity.window.resetAt - Date.now())}` : "Local activity window ready"}</div>
      ${activity?.cooldownUntil && activity.cooldownUntil > Date.now() ? `<div class="cas-dock-alert">Rest timer: ${duration(activity.cooldownUntil - Date.now())} remaining</div>` : ""}
      ${healthMessage}
      <div class="cas-dock-actions">
        ${account ? `<button data-cool="3600000">Rest 1h</button><button data-cool="10800000">Rest 3h</button><button data-cool="18000000">Rest 5h</button><button data-cool="clear">Clear</button><button data-reset-window>Reset local window</button>` : ""}
      </div>
    </div>`;
  };

  const notesPanel = (): string => `<div class="cas-dock-panel">
    <div class="cas-dock-actions"><button data-note-mode="account" aria-pressed="${noteMode === "account"}">This account</button><button data-note-mode="universal" aria-pressed="${noteMode === "universal"}">Universal</button></div>
    <textarea data-note rows="5" placeholder="Notes for ${noteMode === "universal" ? "all accounts" : "this account"}"></textarea>
    <div class="cas-dock-muted">Saved on this device only.</div>
  </div>`;

  const promptsPanel = (): string => {
    const draft = currentComposerDraft(doc, host);
    return `<div class="cas-dock-panel">
      <div class="cas-dock-section-title">Current chat draft</div>
      ${draft ? `<div class="cas-dock-snippet">${html(draft.slice(0, 500))}</div><button data-save-draft>Save current draft as snippet</button>` : '<div class="cas-dock-muted">Focus Claude’s composer and type a draft to save it here.</div>'}
      <div class="cas-dock-section-title">Previous prompt</div>
      ${lastPrompt ? `<div class="cas-dock-snippet">${html(lastPrompt.text.slice(0, 500))}</div><button data-insert-last>Insert previous prompt</button><button data-save-current>Save previous prompt as snippet</button>` : '<div class="cas-dock-muted">Press Enter in the Claude composer to capture the previous prompt before it is sent.</div>'}
      <div class="cas-dock-section-title">Saved snippets</div>
      ${snippets.map((s) => `<div class="cas-dock-snippet-row"><span>${html(s.text.slice(0, 110))}</span><button data-insert-snippet="${html(s.id)}">Insert</button><button data-delete-snippet="${html(s.id)}" aria-label="Delete snippet">×</button></div>`).join("") || '<div class="cas-dock-muted">No snippets saved.</div>'}
    </div>`;
  };

  const updateFab = () => {
    host.toggleAttribute("data-privacy", Boolean(state?.prefs.privacyMode));
    const fab = host.querySelector<HTMLButtonElement>(".cas-dock-fab");
    if (!fab) return;
    const health = state?.activeId ? state.serviceHealth?.[state.activeId] : undefined;
    fab.dataset.health = health?.lastStatus === 429 ? "pause" : health?.challenge ? "caution" : "ok";
    fab.title = `${activeAccount()?.label ?? "No active account"} · Claude quick dock`;
    fab.setAttribute("aria-expanded", String(opened));
  };

  const render = () => {
    const health = state?.activeId ? state.serviceHealth?.[state.activeId] : undefined;
    const healthLevel = health?.lastStatus === 429 ? "pause" : health?.challenge ? "caution" : "ok";
    const accountLabel = activeAccount()?.label ?? "No active account";
    host.innerHTML = `<button class="cas-dock-fab" data-health="${healthLevel}" data-dock-toggle aria-expanded="${opened}" title="${html(accountLabel)} · Claude quick dock">${opened ? "×" : "✦"}</button>
      ${opened ? `<section class="cas-dock-window" aria-label="Claude quick dock">
        <header class="cas-dock-head"><strong>Quick dock</strong><button data-dock-close aria-label="Close">×</button></header>
        <nav class="cas-dock-tabs">
          <button data-tab="status" aria-pressed="${tab === "status"}">Status</button>
          <button data-tab="notes" aria-pressed="${tab === "notes"}">Notes</button>
          <button data-tab="prompts" aria-pressed="${tab === "prompts"}">Prompts</button>
        </nav>
        ${tab === "status" ? statusPanel() : tab === "notes" ? notesPanel() : promptsPanel()}
      </section>` : ""}`;
    updateFab();
  };

  host.addEventListener("click", (event) => {
    const target = (event.target as Element | null)?.closest<HTMLElement>("[data-dock-toggle],[data-dock-close],[data-tab],[data-note-mode],[data-cool],[data-reset-window],[data-insert-last],[data-save-current],[data-save-draft],[data-insert-snippet],[data-delete-snippet]");
    if (!target) return;
    if (target.hasAttribute("data-dock-toggle") || target.hasAttribute("data-dock-close")) {
      opened = target.hasAttribute("data-dock-toggle") ? !opened : false;
      render();
    } else if (target.dataset.tab) {
      tab = target.dataset.tab as DockTab;
      render();
      if (tab === "notes" || tab === "prompts") void loadLocal();
    } else if (target.dataset.noteMode) {
      noteMode = target.dataset.noteMode as NoteMode;
      render();
      void loadLocal();
    } else if (target.dataset.cool && state?.activeId) {
      const durationMs = target.dataset.cool === "clear" ? null : Number(target.dataset.cool);
      void send({ type: "usage:cooldown", accountId: state.activeId, durationMs }).catch(() => undefined);
    } else if (target.hasAttribute("data-reset-window") && state?.activeId) {
      void send({ type: "usage:resetWindow", accountId: state.activeId }).catch(() => undefined);
    } else if (target.hasAttribute("data-insert-last") && lastPrompt) {
      applyPrompt(doc, lastPrompt.text);
    } else if (target.hasAttribute("data-save-draft")) {
      const draft = currentComposerDraft(doc, host);
      if (draft) {
        const snippet = { id: crypto.randomUUID(), text: draft.slice(0, 20_000), createdAt: Date.now() };
        snippets = [...snippets, snippet].slice(-30);
        void chrome.storage.local.set({ [SNIPPETS_KEY]: snippets }).then(render);
      }
    } else if (target.hasAttribute("data-save-current") && lastPrompt?.text) {
      const snippet = { id: crypto.randomUUID(), text: lastPrompt.text.slice(0, 20_000), createdAt: Date.now() };
      snippets = [...snippets, snippet].slice(-30);
      void chrome.storage.local.set({ [SNIPPETS_KEY]: snippets }).then(render);
    } else if (target.dataset.insertSnippet) {
      const snippet = snippets.find((x) => x.id === target.dataset.insertSnippet);
      if (snippet) applyPrompt(doc, snippet.text);
    } else if (target.dataset.deleteSnippet) {
      snippets = snippets.filter((x) => x.id !== target.dataset.deleteSnippet);
      void chrome.storage.local.set({ [SNIPPETS_KEY]: snippets }).then(render);
    }
  });

  host.addEventListener("input", (event) => {
    const target = event.target;
    if (!(target instanceof HTMLTextAreaElement) || !target.hasAttribute("data-note")) return;
    clearTimeout(noteTimer);
    const key = noteKey();
    const value = target.value.slice(0, 20_000);
    noteTimer = setTimeout(() => void chrome.storage.local.set({ [key]: value }), 250);
  });

  const capturePrompt = (event: KeyboardEvent) => {
    if (event.key !== "Enter" || event.shiftKey || event.isComposing || event.composedPath().includes(host)) return;
    const text = promptText(event.target);
    if (!text) return;
    const value = { text: text.slice(0, 20_000), at: Date.now() };
    lastPrompt = value;
    // Synchronous same-tab fallback plus persistent extension storage.
    try { doc.defaultView?.sessionStorage.setItem("__cas_prompt_last", JSON.stringify(value)); } catch { /* storage may be unavailable */ }
    void chrome.storage.local.set({ [LAST_PROMPT_KEY]: value }).then(() => { if (opened && tab === "prompts") render(); });
  };
  doc.addEventListener("keydown", capturePrompt, true);

  const update = (next: UiState) => {
    const previousId = noteAccountId;
    const previousLabel = activeAccount()?.label;
    state = next;
    noteAccountId = next.activeId;
    const activeLabelChanged = previousLabel !== activeAccount()?.label;
    if (!opened || tab !== "notes" || previousId !== noteAccountId || activeLabelChanged) {
      render();
    } else {
      updateFab();
    }
    if (opened && tab === "notes" && (previousId !== noteAccountId || activeLabelChanged)) void loadLocal();
  };
  const destroy = () => {
    clearTimeout(noteTimer);
    doc.removeEventListener("keydown", capturePrompt, true);
    host.remove();
  };
  return { update, destroy };
}
