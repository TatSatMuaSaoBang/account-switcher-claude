export type SameSite = "no_restriction" | "lax" | "strict" | "unspecified";

export interface StoredCookie {
  name: string;
  value: string;
  domain: string;
  path: string;
  secure: boolean;
  httpOnly: boolean;
  sameSite: SameSite;
  hostOnly: boolean;
  expirationDate?: number; // seconds since epoch; absent = session cookie
}

export interface Identity {
  accountUuid: string;
  email: string;
  name: string;
  orgUuid: string;
  orgName: string;
  plan: string;
}

export type AccountStatus = "ok" | "signedOut";

export interface Account {
  id: string;
  email: string;
  name: string;
  label: string;
  color: number;
  lastUsedAt?: number;
  note?: string;
  avatar?: string;
  plan: string;
  orgUuid: string;
  cookies: StoredCookie[];
  savedAt: number;
  status: AccountStatus;
}

export type PublicAccount = Omit<Account, "cookies"> & { expiresAt?: number };

export interface Prefs {
  theme: "system" | "dark" | "light";
  style: "app" | "cli";
  inPageSwitcher: boolean;
  badge: boolean;
  scene?: "aurora" | "sunset" | "ocean" | "forest";
  nudgeAt?: number;
  compact?: boolean;
  recent?: boolean;
  blur?: number;
  dim?: number;
  background?: string;
}

export interface RememberedResource {
  accountId: string;
  at: number;
}

export interface StoreState {
  version: 1;
  accounts: Record<string, Account>;
  order: string[];
  activeId: string | null;
  resourceMap: Record<string, RememberedResource>;
  prefs: Prefs;
}

export interface UsageLimit {
  kind: string;
  label: string;
  percent: number;
  resetsAt: string | null;
}

export interface UsageSnapshot {
  limits: UsageLimit[];
  fetchedAt: number;
}

export type AddPhase = "idle" | "waitingLogin" | "saved" | "mismatch" | "error";

export interface AddFlowPublic {
  phase: AddPhase;
  targetAccountId: string | null;
  savedAccountId: string | null;
  isNew: boolean;
  mismatchEmail: string | null;
  message: string | null;
}

export interface UiState {
  accounts: PublicAccount[];
  activeId: string | null;
  prefs: Prefs;
  switchingTo: string | null;
  lastSwitch: { accountId: string; reloadedTabs: number; at: number } | null;
  add: AddFlowPublic;
  usage: Record<string, UsageSnapshot>;
  error: string | null;
  privateIds?: string[];
}

export type ResourceKind = "artifact" | "chat" | "project" | "codeArtifact";

export interface RescueInfo {
  resourceKey: string;
  kind: ResourceKind;
  currentAccountId: string | null;
  candidates: PublicAccount[];
  rememberedAccountId: string | null;
  before?: boolean;
}

export const ACCOUNT_COLORS = ["#c96442", "#7d8b4e", "#5b7aa6", "#8e5a8a", "#b0893e", "#4f8f87"] as const;
