import { describe, expect, it } from "vitest";
import { AccountStore } from "../../src/background/accounts";

const PIC = "data:image/jpeg;base64,abcd";
const who = { accountUuid: "a", email: "a@x.example", name: "A", orgUuid: "o", orgName: "O", plan: "Pro" };

function store() {
  const data: Record<string, unknown> = {};
  return new AccountStore({
    get: async () => structuredClone(data),
    set: async (v: object) => void Object.assign(data, structuredClone(v)),
  } as never);
}

describe("personalising", () => {
  it("keeps the picture when the account is saved again", async () => {
    const s = store();
    await s.upsert(who, [], 1);
    await s.setAvatar("a", PIC);
    await s.upsert(who, [], 2);
    expect((await s.get("a"))?.avatar).toBe(PIC);
    await s.setAvatar("a", null);
    expect((await s.get("a"))?.avatar).toBeUndefined();
  });

  it("stores only inline images, and can reset the background", async () => {
    const s = store();
    await s.upsert(who, [], 1);
    await s.setAvatar("a", "https://evil.example/x.png");
    expect((await s.get("a"))?.avatar).toBeUndefined();
    await s.updatePrefs({ background: PIC });
    expect((await s.load()).prefs.background).toBe(PIC);
    await s.updatePrefs({ background: "" });
    expect((await s.load()).prefs.background).toBeUndefined();
  });
});
