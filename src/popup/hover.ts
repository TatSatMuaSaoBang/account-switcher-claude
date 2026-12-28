import type { UiState } from "../shared/types";

/** A floating card with the account's note. It lives outside #app, so redraws don't remove it. */
export function installHoverCard(root: HTMLElement, current: () => UiState): void {
  const doc = root.ownerDocument;
  const card = doc.createElement("div");
  card.className = "hovercard";
  card.setAttribute("role", "tooltip");
  doc.body.appendChild(card);
  const hide = () => card.classList.remove("on");
  const line = (tag: string, text: string, className = "") => Object.assign(doc.createElement(tag), { textContent: text, className });
  const show = (e: Event) => {
    const el = (e.target as Element).closest<HTMLElement>(".card");
    const id = el?.querySelector<HTMLElement>(".row")?.dataset.id;
    const a = current().accounts.find((x) => x.id === id);
    if (!el || !a) return hide();
    card.replaceChildren(line("b", a.label), line("small", `${a.email} (${a.plan})`), line("p", a.note || "No note yet. Add one in Manage.", a.note ? "" : "none"));
    const r = el.getBoundingClientRect();
    const below = r.bottom + 6;
    const fits = below + card.offsetHeight <= doc.defaultView!.innerHeight;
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
