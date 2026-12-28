// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
import { AccountStore } from "../../src/background/accounts";
import { createSwitcher } from "../../src/content/switcherUi";
import { mount } from "../../src/popup/popup";
import { NOW, acct, ui } from "./uiFixtures";

const COUNT = 50;
const many = Array.from({ length: COUNT }, (_, i) => acct(`id-${i}`, `Account ${i + 1}`));

/** Just enough of chrome.storage.local for AccountStore. */
function memoryArea(): chrome.storage.StorageArea {
  const data: Record<string, unknown> = {};
  return {
    get: async (key: string) => (key in data ? { [key]: structuredClone(data[key]) } : {}),
    set: async (items: Record<string, unknown>) => void Object.assign(data, structuredClone(items)),
  } as unknown as chrome.storage.StorageArea;
}

describe(`${COUNT} accounts`, () => {
  it("saves every one, in order, with a unique label", async () => {
    const store = new AccountStore(memoryArea());
    for (let i = 0; i < COUNT; i++) {
      await store.upsert(
        { accountUuid: `id-${i}`, email: `user${i}@gmail.com`, name: "U", orgUuid: `org-${i}`, orgName: "O", plan: "Free" },
        [],
        i,
      );
    }
    const list = await store.list();
    expect(list.map((a) => a.id)).toEqual(many.map((a) => a.id));
    expect(new Set(list.map((a) => a.label)).size).toBe(COUNT);
  });

  it("shows every one in the popup and keeps the scroll position on redraw", () => {
    document.body.innerHTML = `<div id="app"></div>`;
    const root = document.getElementById("app")!;
    const app = mount(root, vi.fn(async () => null), ui({ accounts: many }), () => NOW);
    expect(root.querySelectorAll(".row")).toHaveLength(COUNT);
    root.querySelector(".list")!.scrollTop = 300;
    app.update(ui({ accounts: many, switchingTo: "id-40" }));
    expect(root.querySelector(".list")!.scrollTop).toBe(300);
  });

  it("shows every one in the claude.ai menu, in its own scrolling area", () => {
    const host = document.body.appendChild(document.createElement("div"));
    const view = createSwitcher(host.attachShadow({ mode: "open" }), document, vi.fn());
    view.update(ui({ accounts: many }));
    view.element.querySelector<HTMLElement>('[data-action="toggle"]')!.click();
    expect(view.element.querySelectorAll(".items .item")).toHaveLength(COUNT);
    expect(view.element.querySelector(".menu > [data-action=add]")).not.toBeNull(); // stays pinned below the list
    view.element.querySelector(".items")!.scrollTop = 200;
    view.update(ui({ accounts: many, activeId: "id-3" }));
    expect(view.element.querySelector(".items")!.scrollTop).toBe(200);
    view.destroy();
  });
});
