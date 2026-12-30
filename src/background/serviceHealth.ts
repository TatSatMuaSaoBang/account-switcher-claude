const KEY = "cas:service-health:v1";

export interface AccountServiceHealth {
  accountId: string;
  lastStatus: number;
  lastAt: number;
  retryAfter: number | null;
  challenge: boolean;
  detail: string;
}

export type ServiceHealthState = Record<string, AccountServiceHealth>;

function header(headers: chrome.webRequest.HttpHeader[] | undefined, name: string): string | undefined {
  return headers?.find((h) => h.name?.toLowerCase() === name.toLowerCase())?.value;
}

export function parseRetryAfter(value: string | undefined, nowMs: number): number | null {
  if (!value) return null;
  const seconds = Number(value.trim());
  if (Number.isFinite(seconds) && seconds >= 0) return nowMs + Math.min(seconds, 24 * 60 * 60) * 1000;
  const date = Date.parse(value);
  return Number.isFinite(date) && date > nowMs ? Math.min(date, nowMs + 24 * 60 * 60_000) : null;
}

/** Records server-provided backoff instructions; it never fabricates timing or cycles accounts. */
export class ServiceHealthTracker {
  constructor(
    private readonly area: chrome.storage.StorageArea = chrome.storage.local,
    private readonly now: () => number = Date.now,
  ) {}

  async all(): Promise<ServiceHealthState> {
    const raw = (await this.area.get(KEY))[KEY];
    if (!raw || typeof raw !== "object") return {};
    const state = raw as ServiceHealthState;
    const now = this.now();
    for (const [id, item] of Object.entries(state)) {
      if (!item || !Number.isFinite(item.lastAt) || now - item.lastAt > 7 * 86_400_000) delete state[id];
      else if (item.retryAfter !== null && (!Number.isFinite(item.retryAfter) || item.retryAfter <= now)) item.retryAfter = null;
    }
    return state;
  }

  async record(accountId: string, status: number, headers?: chrome.webRequest.HttpHeader[]): Promise<void> {
    const state = await this.all();
    const now = this.now();
    const challenge = status === 403 && (
      header(headers, "cf-mitigated") === "challenge" ||
      header(headers, "server")?.toLowerCase().includes("cloudflare") === true
    );
    const retryAfter = status === 429 ? parseRetryAfter(header(headers, "retry-after"), now) : null;
    state[accountId] = {
      accountId,
      lastStatus: status,
      lastAt: now,
      retryAfter,
      challenge,
      detail: status === 429
        ? retryAfter ? "Server requested a cooldown until the indicated time." : "Rate limit reported by the server."
        : challenge ? "A browser security challenge was returned. Complete it in the affected tab." : `HTTP ${status}`,
    };
    await this.area.set({ [KEY]: state });
  }

  async clear(accountId: string): Promise<void> {
    const state = await this.all();
    delete state[accountId];
    await this.area.set({ [KEY]: state });
  }
}
