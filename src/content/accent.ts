import { ACCOUNT_COLORS } from "../shared/types";

/** A thin top bar in the account's colour; dashed in private windows. */
export function paintAccent(root: ShadowRoot, doc: Document, color: number | null | undefined, dashed = false): void {
  let bar = root.querySelector<HTMLElement>(".accent");
  if (!bar) {
    bar = doc.createElement("div");
    bar.className = "accent";
    root.appendChild(bar);
  }
  const c = color == null ? null : ACCOUNT_COLORS[color % ACCOUNT_COLORS.length];
  const fill = dashed ? `repeating-linear-gradient(90deg, ${c} 0 14px, transparent 14px 20px)` : c;
  bar.style.cssText = c ? `position:fixed;top:0;left:0;right:0;height:3px;z-index:2147483647;pointer-events:none;background:${fill}` : "display:none";
}
