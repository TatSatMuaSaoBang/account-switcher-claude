import type { Account } from "../shared/types";

const b64 = (b: Uint8Array) => btoa(Array.from(b, (x) => String.fromCharCode(x)).join(""));
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

async function keyFrom(passphrase: string, salt: Uint8Array<ArrayBuffer>) {
  const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(passphrase), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "PBKDF2", salt, iterations: 600_000, hash: "SHA-256" }, base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}

export async function sealValue(value: unknown, passphrase: string): Promise<string> {
  if (passphrase.length < 8) throw new Error("Use a passphrase of at least 8 characters.");
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await keyFrom(passphrase, salt), new TextEncoder().encode(JSON.stringify(value)));
  return JSON.stringify({ v: 1, salt: b64(salt), iv: b64(iv), data: b64(new Uint8Array(data)) });
}

export async function unsealValue<T = unknown>(text: string, passphrase: string): Promise<T> {
  try {
    const f = JSON.parse(text);
    const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(f.iv) }, await keyFrom(passphrase, unb64(f.salt)), unb64(f.data));
    return JSON.parse(new TextDecoder().decode(plain)) as T;
  } catch {
    throw new Error("Wrong passphrase, or not a backup file.");
  }
}

export async function seal(accounts: Account[], passphrase: string): Promise<string> {
  return sealValue(accounts, passphrase);
}

export async function unseal(text: string, passphrase: string): Promise<Account[]> {
  const value = await unsealValue<unknown>(text, passphrase);
  if (!Array.isArray(value)) throw new Error("Wrong passphrase, or not a backup file.");
  return value as Account[];
}
