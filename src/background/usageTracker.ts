import { createSerialQueue } from "./serial";

export const USAGE_TRACKER_KEY = "cas:usage:v1";
export const USAGE_TICK_ALARM = "cas:usage-tick";
export const USAGE_TICK_PERIOD_MIN = 1;
export const MAX_ACTIVE_DELTA_MS = 2 * 60_000;
export const ROLLING_WINDOW_MS = 5 * 60 * 60_000;
export const HISTORY_DAYS = 7;

export interface DailyBucket {
  day: string;
  firstOpenedAt: number | null;
  lastOpenedAt: number | null;
  activeMs: number;
  opens: number;
  switches: number;
  requests: number;
}

export interface RollingWindow {
  startedAt: number;
  resetAt: number;
  count: number;
}

export interface AccountUsageRecord {
  today: DailyBucket;
  history: Record<string, DailyBucket>;
  window: RollingWindow | null;
  cooldownUntil: number | null;
  pinned: boolean;
  dailyLimitMs: number | null;
  tags: string[];
  defaultUrl?: string;
}

export interface ActiveDwell {
  accountId: string;
  tabId: number;
  startedAt: number;
}

export interface UsageTrackerState {
  version: 1;
  accounts: Record<string, AccountUsageRecord>;
  active: ActiveDwell | null;
}

export interface UsageSummary extends AccountUsageRecord {
  accountId: string;
  activeMsToday: number;
  status: "unused" | "active" | "light" | "moderate" | "heavy" | "cooldown";
  sessionExpiresInMs?: number;
  overSoftLimit: boolean;
}

export interface UsageDigest {
  usedAccounts: number;
  totalAccounts: number;
  activeMs: number;
  readyAccounts: number;
  opens: number;
  switches: number;
  requests: number;
  day: string;
}

const queue = createSerialQueue();
const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const safeCount = (value: unknown): number => finite(value) ? Math.max(0, Math.floor(value)) : 0;
const dayOrdinal = (day: string): number => {
  const [year, month, date] = day.split("-").map(Number);
  return Date.UTC(year ?? 1970, (month ?? 1) - 1, date ?? 1) / 86_400_000;
};

export function localDay(nowMs: number): string {
  const d = new Date(nowMs);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function emptyBucket(day: string): DailyBucket {
  return { day, firstOpenedAt: null, lastOpenedAt: null, activeMs: 0, opens: 0, switches: 0, requests: 0 };
}

function emptyRecord(day: string): AccountUsageRecord {
  return {
    today: emptyBucket(day),
    history: {},
    window: null,
    cooldownUntil: null,
    pinned: false,
    dailyLimitMs: null,
    tags: [],
  };
}

function cleanBucket(value: unknown, day: string): DailyBucket {
  const raw = value && typeof value === "object" ? value as Partial<DailyBucket> : {};
  return {
    day,
    firstOpenedAt: finite(raw.firstOpenedAt) ? raw.firstOpenedAt : null,
    lastOpenedAt: finite(raw.lastOpenedAt) ? raw.lastOpenedAt : null,
    activeMs: safeCount(raw.activeMs),
    opens: safeCount(raw.opens),
    switches: safeCount(raw.switches),
    requests: safeCount(raw.requests),
  };
}

function cleanRecord(value: unknown, today: string): AccountUsageRecord {
  const raw = value && typeof value === "object" ? value as Partial<AccountUsageRecord> : {};
  const history: Record<string, DailyBucket> = {};
  if (raw.history && typeof raw.history === "object") {
    for (const [day, bucket] of Object.entries(raw.history)) {
      if (/^\d{4}-\d{2}-\d{2}$/.test(day) && day < today) history[day] = cleanBucket(bucket, day);
    }
  }
  const w = raw.window;
  const window = w && typeof w === "object" && finite(w.startedAt) && finite(w.resetAt)
    ? { startedAt: w.startedAt, resetAt: w.resetAt, count: safeCount(w.count) }
    : null;
  const defaultUrl = typeof raw.defaultUrl === "string" && /^https:\/\/claude\.ai\//.test(raw.defaultUrl)
    ? raw.defaultUrl.slice(0, 2048)
    : undefined;
  const rawToday = raw.today && typeof raw.today === "object" ? raw.today as Partial<DailyBucket> : null;
  const todayBucket = rawToday?.day === today
    ? cleanBucket(rawToday, today)
    : emptyBucket(today);
  if (rawToday && typeof rawToday.day === "string" && rawToday.day < today && /^\d{4}-\d{2}-\d{2}$/.test(rawToday.day)) {
    history[rawToday.day] = cleanBucket(rawToday, rawToday.day);
  }
  return {
    today: todayBucket,
    history,
    window,
    cooldownUntil: finite(raw.cooldownUntil) ? raw.cooldownUntil : null,
    pinned: Boolean(raw.pinned),
    dailyLimitMs: finite(raw.dailyLimitMs) && raw.dailyLimitMs > 0 ? raw.dailyLimitMs : null,
    tags: Array.isArray(raw.tags) ? [...new Set(raw.tags.filter((x): x is string => typeof x === "string").map((x) => x.trim().slice(0, 32)).filter(Boolean))].slice(0, 20) : [],
    ...(defaultUrl ? { defaultUrl } : {}),
  };
}

/** Reconciles corrupt/future timestamps and rolls the local-day bucket forward. */
export function reconcileRecord(record: AccountUsageRecord, nowMs: number): AccountUsageRecord {
  const today = localDay(nowMs);
  if (record.today.day !== today) {
    if (/^\d{4}-\d{2}-\d{2}$/.test(record.today.day) && record.today.day < today) {
      record.history[record.today.day] = record.today;
    }
    record.today = emptyBucket(today);
  }
  for (const key of Object.keys(record.history)) {
    const age = dayOrdinal(today) - dayOrdinal(key);
    if (!Number.isFinite(age) || age < 1 || age > HISTORY_DAYS) delete record.history[key];
  }
  const w = record.window;
  if (w && (
    !finite(w.startedAt) || !finite(w.resetAt) || w.startedAt > nowMs + 60_000 ||
    w.resetAt <= w.startedAt || nowMs >= w.resetAt
  )) record.window = null;
  if (record.cooldownUntil !== null && (!finite(record.cooldownUntil) || record.cooldownUntil <= nowMs || record.cooldownUntil > nowMs + 30 * 86_400_000)) {
    record.cooldownUntil = null;
  }
  record.today.activeMs = safeCount(record.today.activeMs);
  record.today.opens = safeCount(record.today.opens);
  record.today.switches = safeCount(record.today.switches);
  record.today.requests = safeCount(record.today.requests);
  return record;
}

export class UsageTracker {
  constructor(
    private readonly area: chrome.storage.StorageArea = chrome.storage.local,
    private readonly now: () => number = Date.now,
  ) {}

  private async load(): Promise<UsageTrackerState> {
    const day = localDay(this.now());
    const raw = (await this.area.get(USAGE_TRACKER_KEY))[USAGE_TRACKER_KEY] as Partial<UsageTrackerState> | undefined;
    const accounts: Record<string, AccountUsageRecord> = {};
    if (raw?.accounts && typeof raw.accounts === "object") {
      for (const [id, value] of Object.entries(raw.accounts)) accounts[id] = reconcileRecord(cleanRecord(value, day), this.now());
    }
    const active = raw?.active && typeof raw.active === "object" &&
      typeof raw.active.accountId === "string" && finite(raw.active.tabId) && finite(raw.active.startedAt) &&
      raw.active.startedAt <= this.now() + 60_000
      ? { accountId: raw.active.accountId, tabId: raw.active.tabId, startedAt: raw.active.startedAt }
      : null;
    return { version: 1, accounts, active };
  }

  private async save(state: UsageTrackerState): Promise<void> {
    await this.area.set({ [USAGE_TRACKER_KEY]: state });
  }

  private record(state: UsageTrackerState, accountId: string): AccountUsageRecord {
    state.accounts[accountId] ??= emptyRecord(localDay(this.now()));
    return reconcileRecord(state.accounts[accountId]!, this.now());
  }

  private async flush(state: UsageTrackerState, nowMs: number): Promise<void> {
    const active = state.active;
    if (!active) return;
    const record = this.record(state, active.accountId);
    const delta = Math.min(Math.max(0, nowMs - active.startedAt), MAX_ACTIVE_DELTA_MS);
    record.today.activeMs += delta;
    state.active = { ...active, startedAt: nowMs };
  }

  clearActiveTab(tabId: number): Promise<void> {
    return queue(async () => {
      const state = await this.load();
      if (state.active?.tabId !== tabId) return;
      await this.flush(state, this.now());
      state.active = null;
      await this.save(state);
    });
  }

  flushActive(): Promise<void> {
    return queue(async () => {
      const state = await this.load();
      await this.flush(state, this.now());
      await this.save(state);
    });
  }

  setActive(accountId: string | null, tabId: number | null): Promise<void> {
    return queue(async () => {
      const now = this.now();
      const state = await this.load();
      await this.flush(state, now);
      if (accountId === null || tabId === null) {
        state.active = null;
      } else {
        this.record(state, accountId);
        state.active = { accountId, tabId, startedAt: now };
      }
      await this.save(state);
    });
  }

  recordOpen(accountId: string): Promise<void> {
    return queue(async () => {
      const now = this.now();
      const state = await this.load();
      const r = this.record(state, accountId);
      r.today.opens++;
      r.today.firstOpenedAt ??= now;
      r.today.lastOpenedAt = now;
      await this.save(state);
    });
  }

  recordSwitch(accountId: string): Promise<void> {
    return queue(async () => {
      const now = this.now();
      const state = await this.load();
      const r = this.record(state, accountId);
      r.today.switches++;
      r.today.firstOpenedAt ??= now;
      r.today.lastOpenedAt = now;
      await this.save(state);
    });
  }

  recordRequest(accountId: string): Promise<void> {
    return queue(async () => {
      const now = this.now();
      const state = await this.load();
      const r = this.record(state, accountId);
      r.today.requests++;
      if (!r.window) r.window = { startedAt: now, resetAt: now + ROLLING_WINDOW_MS, count: 0 };
      r.window.count++;
      await this.save(state);
    });
  }

  setCooldown(accountId: string, durationMs: number | null): Promise<void> {
    return queue(async () => {
      const state = await this.load();
      const r = this.record(state, accountId);
      r.cooldownUntil = durationMs === null ? null : this.now() + Math.max(0, Math.min(durationMs, 7 * 86_400_000));
      await this.save(state);
    });
  }

  resetWindow(accountId: string): Promise<void> {
    return queue(async () => {
      const state = await this.load();
      this.record(state, accountId).window = null;
      await this.save(state);
    });
  }

  setMeta(accountId: string, patch: Partial<Pick<AccountUsageRecord, "pinned" | "dailyLimitMs" | "tags" | "defaultUrl">>): Promise<void> {
    return queue(async () => {
      const state = await this.load();
      const r = this.record(state, accountId);
      if (patch.pinned !== undefined) r.pinned = Boolean(patch.pinned);
      if (patch.dailyLimitMs !== undefined) r.dailyLimitMs = finite(patch.dailyLimitMs) && patch.dailyLimitMs > 0 ? Math.min(patch.dailyLimitMs, 24 * 60 * 60_000) : null;
      if (patch.tags !== undefined) r.tags = [...new Set(patch.tags.filter((x) => typeof x === "string").map((x) => x.trim().slice(0, 32)).filter(Boolean))].slice(0, 20);
      if (patch.defaultUrl !== undefined) {
        if (patch.defaultUrl === "") delete r.defaultUrl;
        else if (/^https:\/\/claude\.ai\//.test(patch.defaultUrl)) r.defaultUrl = patch.defaultUrl.slice(0, 2048);
      }
      await this.save(state);
    });
  }

  forget(accountId: string): Promise<void> {
    return queue(async () => {
      const state = await this.load();
      delete state.accounts[accountId];
      if (state.active?.accountId === accountId) state.active = null;
      await this.save(state);
    });
  }

  async getAllSummaries(): Promise<Record<string, UsageSummary>> {
    return queue(async () => {
      const now = this.now();
      const state = await this.load();
      await this.flush(state, now);
      const out: Record<string, UsageSummary> = {};
      for (const [accountId, record] of Object.entries(state.accounts)) {
        const activeMsToday = record.today.activeMs;
        const cooldown = record.cooldownUntil !== null && record.cooldownUntil > now;
        const status: UsageSummary["status"] = state.active?.accountId === accountId ? "active" : cooldown ? "cooldown"
          : record.today.firstOpenedAt === null ? "unused"
          : activeMsToday < 30 * 60_000 ? "light"
          : activeMsToday < 2 * 60 * 60_000 ? "moderate" : "heavy";
        out[accountId] = {
          ...record,
          accountId,
          activeMsToday,
          status,
          overSoftLimit: record.dailyLimitMs !== null && activeMsToday >= record.dailyLimitMs,
        };
      }
      await this.save(state);
      return out;
    });
  }

  async getSummary(accountId: string): Promise<UsageSummary | null> {
    const all = await this.getAllSummaries();
    return all[accountId] ?? null;
  }

  async digest(totalAccounts: number): Promise<UsageDigest> {
    const all = await this.getAllSummaries();
    const records = Object.values(all);
    return {
      usedAccounts: records.filter((r) => r.today.firstOpenedAt !== null).length,
      totalAccounts,
      activeMs: records.reduce((sum, r) => sum + r.activeMsToday, 0),
      readyAccounts: Math.max(0, totalAccounts - records.filter((r) => r.cooldownUntil !== null && r.cooldownUntil > this.now()).length),
      opens: records.reduce((sum, r) => sum + r.today.opens, 0),
      switches: records.reduce((sum, r) => sum + r.today.switches, 0),
      requests: records.reduce((sum, r) => sum + r.today.requests, 0),
      day: localDay(this.now()),
    };
  }

  /** Lazily heals timestamps on every wake/alarm, even when no account is currently active. */
  reconcileAll(): Promise<void> {
    return queue(async () => {
      const state = await this.load();
      for (const record of Object.values(state.accounts)) reconcileRecord(record, this.now());
      await this.flush(state, this.now());
      await this.save(state);
    });
  }

  exportState(): Promise<UsageTrackerState> {
    return queue(async () => {
      const state = await this.load();
      await this.flush(state, this.now());
      await this.save(state);
      return structuredClone(state);
    });
  }

  async importState(incoming: unknown): Promise<void> {
    await queue(async () => {
      const current = await this.load();
      const raw = incoming && typeof incoming === "object" ? incoming as Partial<UsageTrackerState> : {};
      if (!raw.accounts || typeof raw.accounts !== "object") return;
      for (const [id, value] of Object.entries(raw.accounts)) {
        const incomingRecord = cleanRecord(value, localDay(this.now()));
        const existing = current.accounts[id];
        if (!existing) {
          current.accounts[id] = incomingRecord;
          continue;
        }
        const chooseIncoming = incomingRecord.today.activeMs > existing.today.activeMs;
        if (chooseIncoming) existing.today = incomingRecord.today;
        for (const [day, bucket] of Object.entries(incomingRecord.history)) {
          const cur = existing.history[day];
          if (!cur || bucket.activeMs > cur.activeMs) existing.history[day] = bucket;
        }
        if (incomingRecord.cooldownUntil && (!existing.cooldownUntil || incomingRecord.cooldownUntil > existing.cooldownUntil)) {
          existing.cooldownUntil = incomingRecord.cooldownUntil;
        }
        existing.pinned ||= incomingRecord.pinned;
        existing.tags = [...new Set([...existing.tags, ...incomingRecord.tags])].slice(0, 20);
        reconcileRecord(existing, this.now());
      }
      await this.save(current);
    });
  }
}
