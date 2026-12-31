import type { PublicAccount } from "../shared/types";
import type { UsageSummary } from "./usageTracker";

export type AccountSortMode =
  | "manual"
  | "freshFirst"
  | "leastUsed"
  | "mostUsed"
  | "recent"
  | "firstOpened"
  | "cooldownSoon"
  | "label"
  | "plan";

export type AccountFilterChip = "all" | "unused" | "used" | "cooldown" | "signedOut";

const PLAN_RANK = (plan: string): number => {
  const p = plan.toLowerCase();
  if (p.includes("max")) return 0;
  if (p.includes("pro")) return 1;
  if (p.includes("team")) return 2;
  if (p.includes("enterprise")) return 3;
  return 4;
};

export function sortAccounts(
  accounts: PublicAccount[],
  usageById: Record<string, UsageSummary>,
  mode: AccountSortMode = "manual",
  nowMs = Date.now(),
): PublicAccount[] {
  const out = [...accounts];
  if (mode === "manual") return out;
  const pinnedFirst = (a: PublicAccount, b: PublicAccount) =>
    Number(usageById[b.id]?.pinned ?? false) - Number(usageById[a.id]?.pinned ?? false);
  const tie = (a: PublicAccount, b: PublicAccount) => a.label.localeCompare(b.label) || a.id.localeCompare(b.id);
  out.sort((a, b) => {
    const pin = pinnedFirst(a, b);
    if (pin) return pin;
    const ua = usageById[a.id];
    const ub = usageById[b.id];
    switch (mode) {
      case "freshFirst": {
        const coolingA = Boolean(ua?.cooldownUntil && ua.cooldownUntil > nowMs);
        const coolingB = Boolean(ub?.cooldownUntil && ub.cooldownUntil > nowMs);
        return Number(coolingA) - Number(coolingB) ||
          Number(ua?.today.firstOpenedAt !== null && ua !== undefined) -
          Number(ub?.today.firstOpenedAt !== null && ub !== undefined) || tie(a, b);
      }
      case "leastUsed":
        return (ua?.activeMsToday ?? 0) - (ub?.activeMsToday ?? 0) || tie(a, b);
      case "mostUsed":
        return (ub?.activeMsToday ?? 0) - (ua?.activeMsToday ?? 0) || tie(a, b);
      case "recent":
        return (b.lastUsedAt ?? 0) - (a.lastUsedAt ?? 0) || tie(a, b);
      case "firstOpened":
        return (ua?.today.firstOpenedAt ?? Number.MAX_SAFE_INTEGER) -
          (ub?.today.firstOpenedAt ?? Number.MAX_SAFE_INTEGER) || tie(a, b);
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

export interface AccountFilterOptions {
  chip?: AccountFilterChip;
  query?: string;
  tag?: string | null;
}

export function filterAccounts(
  accounts: PublicAccount[],
  usageById: Record<string, UsageSummary>,
  options: AccountFilterOptions = {},
  nowMs = Date.now(),
): PublicAccount[] {
  const chip = options.chip ?? "all";
  const query = (options.query ?? "").trim().toLocaleLowerCase();
  const tag = options.tag?.trim().toLocaleLowerCase();
  return accounts.filter((account) => {
    const usage = usageById[account.id];
    const cooldown = usage?.cooldownUntil !== null && usage?.cooldownUntil !== undefined && usage.cooldownUntil > nowMs;
    switch (chip) {
      case "unused": if (usage && usage.today.firstOpenedAt !== null) return false; break;
      case "used": if (!usage || usage.today.firstOpenedAt === null) return false; break;
      case "cooldown": if (!cooldown) return false; break;
      case "signedOut": if (account.status !== "signedOut") return false; break;
    }
    if (tag && !usage?.tags.some((x) => x.toLocaleLowerCase() === tag)) return false;
    if (!query) return true;
    const haystack = [account.label, account.email, account.note ?? "", ...(usage?.tags ?? [])].join("\n").toLocaleLowerCase();
    return haystack.includes(query);
  });
}
