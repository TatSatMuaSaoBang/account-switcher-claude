import type { Request } from "../shared/messages";
import type { UiState } from "../shared/types";

/** A small offer to switch when the active account is nearly out of usage. */
export function createNudge(root: ShadowRoot, doc: Document, send: (req: Request) => Promise<unknown>) {
  const el = doc.createElement("div");
  el.className = "nudge";
  el.hidden = true;
  root.appendChild(el);
  let dismissed: string | null = null;
  let target = "";
  let active = "";
  el.addEventListener("click", (e) => {
    const act = (e.target as Element).getAttribute("data-nudge");
    if (!act) return;
    el.hidden = true;
    dismissed = active;
    if (act === "go") void send({ type: "switch", accountId: target }).catch(() => console.warn("Could not switch account"));
  });
  return (s: UiState) => {
    const limit = s.prefs.nudgeAt ?? 80;
    // A limit that has reset since it was read no longer counts.
    const used = (id: string) => {
      const u = s.usage[id];
      return u ? Math.max(0, ...u.limits.filter((l) => !l.resetsAt || Date.parse(l.resetsAt) > Date.now()).map((l) => l.percent)) : null;
    };
    active = s.activeId ?? "";
    const now = used(active);
    const best = s.accounts
      .flatMap((a) => {
        const p = used(a.id);
        return a.id !== active && a.status === "ok" && p !== null && p < limit ? [{ a, p }] : [];
      })
      .sort((x, y) => x.p - y.p)[0];
    if (now === null || now < limit) dismissed = null;
    el.hidden = !limit || now === null || now < limit || !best || dismissed === active;
    if (el.hidden || !best) return;
    target = best.a.id;
    el.textContent = `Usage is at ${Math.round(now!)}%. ${best.a.label} was at ${Math.round(best.p)}% when last checked. `;
    for (const [act, text] of [["go", "Switch"], ["no", "Dismiss"]]) {
      const b = doc.createElement("button");
      b.setAttribute("data-nudge", act!);
      b.textContent = text!;
      el.appendChild(b);
    }
  };
}
