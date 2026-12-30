import { USAGE_TRACKER_KEY } from "./usageTracker";

export const PRE_UPDATE_BACKUP_KEY = "cas:preUpdateBackup";
export const MIGRATION_VERSION_KEY = "cas:migrations:version";
export const UPDATE_INFO_KEY = "cas:updateInfo";
export const UPDATE_CHECK_ALARM = "cas:update-check";
export const UPDATE_CHECK_PERIOD_MIN = 24 * 60;

export interface PreUpdateSnapshot {
  schemaVersion: 1;
  capturedAt: number;
  previousVersion: string;
  data: Record<string, unknown>;
}

export interface UpdateInfo {
  checkedAt: number;
  currentVersion: string;
  latestVersion: string | null;
  releaseUrl: string | null;
  updateAvailable: boolean;
  error?: string;
}

const validVersion = (v: string): number[] | null => {
  const normalized = v.trim().replace(/^v/i, "").split("-", 1)[0] ?? "";
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(normalized);
  return match ? match.slice(1).map(Number) : null;
};

export function compareVersions(a: string, b: string): number {
  const av = validVersion(a);
  const bv = validVersion(b);
  if (!av || !bv) return 0;
  for (let i = 0; i < 3; i++) {
    if (av[i] !== bv[i]) return (av[i] ?? 0) > (bv[i] ?? 0) ? 1 : -1;
  }
  return 0;
}

/** Capture all extension-owned local data before any schema migration runs. */
export async function createPreUpdateBackup(
  area: chrome.storage.StorageArea = chrome.storage.local,
  previousVersion = chrome.runtime.getManifest().version,
  now = Date.now(),
): Promise<PreUpdateSnapshot> {
  const all = await area.get(null);
  const data = Object.fromEntries(Object.entries(all).filter(([key]) => key !== PRE_UPDATE_BACKUP_KEY));
  const snapshot: PreUpdateSnapshot = { schemaVersion: 1, capturedAt: now, previousVersion, data };
  await area.set({ [PRE_UPDATE_BACKUP_KEY]: snapshot });
  return snapshot;
}

export async function restorePreUpdateBackup(area: chrome.storage.StorageArea = chrome.storage.local): Promise<boolean> {
  const value = (await area.get(PRE_UPDATE_BACKUP_KEY))[PRE_UPDATE_BACKUP_KEY] as PreUpdateSnapshot | undefined;
  if (!value || value.schemaVersion !== 1 || !value.data || typeof value.data !== "object") return false;
  const current = await area.get(null);
  const remove = Object.keys(current).filter((key) => key !== PRE_UPDATE_BACKUP_KEY && !(key in value.data));
  if (remove.length) await area.remove(remove);
  await area.set(value.data);
  return true;
}

/** Idempotent migrations. Bump this only when a new migration is added. */
export async function runMigrations(area: chrome.storage.StorageArea = chrome.storage.local): Promise<number> {
  const got = await area.get(MIGRATION_VERSION_KEY);
  let version = typeof got[MIGRATION_VERSION_KEY] === "number" ? got[MIGRATION_VERSION_KEY] as number : 0;
  if (version < 1) {
    const usage = (await area.get(USAGE_TRACKER_KEY))[USAGE_TRACKER_KEY];
    if (!usage || typeof usage !== "object") {
      await area.set({ [USAGE_TRACKER_KEY]: { version: 1, accounts: {}, active: null } });
    }
    version = 1;
    await area.set({ [MIGRATION_VERSION_KEY]: version });
  }
  return version;
}

export async function handleInstalled(
  details: chrome.runtime.InstalledDetails,
  area: chrome.storage.StorageArea = chrome.storage.local,
): Promise<void> {
  if (details.reason === "update") await createPreUpdateBackup(area, details.previousVersion ?? "unknown");
  await runMigrations(area);
}

interface GitHubRelease {
  tag_name?: string;
  html_url?: string;
  draft?: boolean;
}

export async function checkLatestRelease(
  area: chrome.storage.StorageArea = chrome.storage.local,
  currentVersion = chrome.runtime.getManifest().version,
  fetcher: typeof fetch = fetch,
  now = Date.now(),
): Promise<UpdateInfo> {
  let info: UpdateInfo;
  try {
    const response = await fetcher("https://api.github.com/repos/TatSatMuaSaoBang/account-switcher-claude/releases/latest", {
      headers: { Accept: "application/vnd.github+json" },
      cache: "no-store",
    });
    if (!response.ok) throw new Error(`GitHub returned HTTP ${response.status}`);
    const release = await response.json() as GitHubRelease;
    const latestVersion = typeof release.tag_name === "string" ? release.tag_name.replace(/^v/i, "") : null;
    if (!latestVersion || !validVersion(latestVersion)) throw new Error("The latest release has no valid version tag.");
    info = {
      checkedAt: now,
      currentVersion,
      latestVersion,
      releaseUrl: typeof release.html_url === "string" ? release.html_url : null,
      updateAvailable: compareVersions(latestVersion, currentVersion) > 0,
    };
  } catch (error) {
    info = {
      checkedAt: now,
      currentVersion,
      latestVersion: null,
      releaseUrl: null,
      updateAvailable: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
  await area.set({ [UPDATE_INFO_KEY]: info });
  return info;
}

export async function scheduleUpdateCheck(): Promise<void> {
  const existing = await chrome.alarms.get(UPDATE_CHECK_ALARM);
  if (!existing) await chrome.alarms.create(UPDATE_CHECK_ALARM, { periodInMinutes: UPDATE_CHECK_PERIOD_MIN });
}
