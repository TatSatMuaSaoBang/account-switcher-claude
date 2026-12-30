import type { StoreState } from "../shared/types";
import type { AccountStore } from "./accounts";
import { sealValue, unsealValue } from "./backup";
import type { UsageTracker, UsageTrackerState } from "./usageTracker";

export const FULL_BACKUP_FORMAT = "cas-full-backup";
export const FULL_BACKUP_SCHEMA = 2;
export const LAST_BACKUP_KEY = "cas:backup:last";
export const LAST_BACKUP_ACCOUNT_IDS_KEY = "cas:backup:lastAccountIds";

export interface FullBackupPayload {
  app: "account-switcher-claude";
  schemaVersion: 2;
  exportedAt: number;
  extensionVersion: string;
  store: StoreState;
  usage: UsageTrackerState;
  notes: Record<string, string>;
  prompts: { last?: { text: string; at: number }; snippets?: { id: string; text: string; createdAt: number }[] };
}

interface FullBackupFile {
  format: typeof FULL_BACKUP_FORMAT;
  schemaVersion: 2;
  encrypted: string;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

function pickNotesAndPrompts(all: Record<string, unknown>): Pick<FullBackupPayload, "notes" | "prompts"> {
  const notes: Record<string, string> = {};
  for (const [key, value] of Object.entries(all)) {
    if (key.startsWith("cas:note:") && typeof value === "string") notes[key] = value.slice(0, 20_000);
  }
  const last = all["cas:prompt:last"];
  const rawSnippets = all["cas:prompt:snippets"];
  const prompts: FullBackupPayload["prompts"] = {};
  if (isObject(last) && typeof last.text === "string" && typeof last.at === "number" && Number.isFinite(last.at)) {
    prompts.last = { text: last.text.slice(0, 20_000), at: last.at };
  }
  if (Array.isArray(rawSnippets)) {
    prompts.snippets = rawSnippets.filter((item): item is { id: string; text: string; createdAt: number } =>
      isObject(item) && typeof item.id === "string" && typeof item.text === "string" &&
      typeof item.createdAt === "number" && Number.isFinite(item.createdAt),
    ).slice(0, 30).map((item) => ({ id: item.id, text: item.text.slice(0, 20_000), createdAt: item.createdAt }));
  }
  return { notes, prompts };
}

export async function createFullBackup(
  store: AccountStore,
  area: chrome.storage.StorageArea,
  tracker: UsageTracker,
  passphrase: string,
  extensionVersion = chrome.runtime.getManifest().version,
  now = Date.now(),
): Promise<string> {
  const [stored, usage, all] = await Promise.all([store.load(), tracker.exportState(), area.get(null)]);
  const payload: FullBackupPayload = {
    app: "account-switcher-claude",
    schemaVersion: FULL_BACKUP_SCHEMA,
    exportedAt: now,
    extensionVersion,
    store: stored,
    usage,
    ...pickNotesAndPrompts(all),
  };
  const file: FullBackupFile = {
    format: FULL_BACKUP_FORMAT,
    schemaVersion: FULL_BACKUP_SCHEMA,
    encrypted: await sealValue(payload, passphrase),
  };
  await store.updatePrefs({ lastBackupAt: now });
  await area.set({ [LAST_BACKUP_KEY]: now, [LAST_BACKUP_ACCOUNT_IDS_KEY]: Object.keys(stored.accounts) });
  return JSON.stringify(file, null, 2);
}

function validatePayload(value: unknown): FullBackupPayload {
  if (!isObject(value) || value.app !== "account-switcher-claude" || value.schemaVersion !== FULL_BACKUP_SCHEMA ||
      typeof value.exportedAt !== "number" || !Number.isFinite(value.exportedAt) ||
      !isObject(value.store) || value.store.version !== 1 || !isObject(value.store.accounts) ||
      !isObject(value.usage) || !isObject(value.notes) || !isObject(value.prompts)) {
    throw new Error("This backup has an unsupported or invalid structure.");
  }
  return value as unknown as FullBackupPayload;
}

export async function restoreFullBackup(
  store: AccountStore,
  area: chrome.storage.StorageArea,
  tracker: UsageTracker,
  text: string,
  passphrase: string,
): Promise<{ accountsMerged: number; notesRestored: number }> {
  let file: unknown;
  try { file = JSON.parse(text) as unknown; } catch { throw new Error("That file is not valid JSON."); }
  if (!isObject(file) || file.format !== FULL_BACKUP_FORMAT || file.schemaVersion !== FULL_BACKUP_SCHEMA || typeof file.encrypted !== "string") {
    throw new Error("That is not a supported Account Switcher full backup.");
  }
  const payload = validatePayload(await unsealValue<unknown>(file.encrypted, passphrase));
  const accountsMerged = await store.mergeSnapshot(payload.store);
  await tracker.importState(payload.usage);

  const current = await area.get(null);
  const set: Record<string, unknown> = {};
  let notesRestored = 0;
  for (const [key, value] of Object.entries(payload.notes)) {
    if (!key.startsWith("cas:note:") || typeof value !== "string") continue;
    if (typeof current[key] !== "string") {
      set[key] = value.slice(0, 20_000);
      notesRestored++;
    }
  }
  if (payload.prompts.last && current["cas:prompt:last"] === undefined) set["cas:prompt:last"] = payload.prompts.last;
  if (Array.isArray(payload.prompts.snippets)) {
    const existing = Array.isArray(current["cas:prompt:snippets"]) ? current["cas:prompt:snippets"] as unknown[] : [];
    const merged = [...existing, ...payload.prompts.snippets].filter((item): item is { id: string; text: string; createdAt: number } =>
      isObject(item) && typeof item.id === "string" && typeof item.text === "string" && typeof item.createdAt === "number",
    );
    set["cas:prompt:snippets"] = [...new Map(merged.map((item) => [item.id, item])).values()].slice(-30);
  }
  if (Object.keys(set).length) await area.set(set);
  const backedUpAt = payload.exportedAt;
  await store.updatePrefs({ lastBackupAt: backedUpAt });
  await area.set({ [LAST_BACKUP_KEY]: backedUpAt, [LAST_BACKUP_ACCOUNT_IDS_KEY]: Object.keys(payload.store.accounts) });
  return { accountsMerged, notesRestored };
}

export function csvCell(value: string | number): string {
  const text = String(value);
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export async function buildUsageCsv(tracker: UsageTracker): Promise<string> {
  const state = await tracker.exportState();
  const rows: (string | number)[][] = [[
    "accountId", "day", "firstOpenedAt", "lastOpenedAt", "activeMs", "opens", "switches", "requests",
  ]];
  for (const [accountId, record] of Object.entries(state.accounts)) {
    rows.push([
      accountId, record.today.day, record.today.firstOpenedAt ?? "", record.today.lastOpenedAt ?? "",
      record.today.activeMs, record.today.opens, record.today.switches, record.today.requests,
    ]);
    for (const bucket of Object.values(record.history)) {
      rows.push([
        accountId, bucket.day, bucket.firstOpenedAt ?? "", bucket.lastOpenedAt ?? "",
        bucket.activeMs, bucket.opens, bucket.switches, bucket.requests,
      ]);
    }
  }
  return rows.map((row) => row.map(csvCell).join(",")).join("\r\n");
}

/** Starts a user-visible download without storing the backup passphrase in extension storage. */
export async function downloadTextFile(text: string, filename: string, mime = "text/plain;charset=utf-8"): Promise<number> {
  const url = `data:${mime},${encodeURIComponent(text)}`;
  return chrome.downloads.download({ url, filename, saveAs: true, conflictAction: "uniquify" });
}
