import { AuthError, whoAmI } from "../background/claudeApi";
import { paintAccent } from "./accent";
import { ensureHost } from "./host";
import { sendToBackground, type Push } from "../shared/messages";

/** In an Incognito container, verify the live identity and persist cookie rotations only after it matches. */
export async function reportPrivateLogin(): Promise<void> {
  document.addEventListener("cas:cookie:set", (event) => {
    const raw = (event as CustomEvent<{ raw?: unknown }>).detail?.raw;
    if (typeof raw === "string") {
      void sendToBackground({ type: "private:cookie", raw }).catch(() => console.warn("Could not update the private cookie"));
    }
  });

  const report = async () => {
    let accountId: string | null;
    try {
      accountId = (await whoAmI()).accountUuid;
    } catch (e) {
      if (!(e instanceof AuthError && e.status === 401)) return;
      accountId = null;
    }
    const color = await sendToBackground<number | null>({ type: "private:report", accountId });
    paintAccent(ensureHost(document), document, color, true);
  };
  const safely = () => void report().catch(() => console.warn("Could not check the private login"));
  chrome.runtime.onMessage.addListener((msg: unknown) => {
    if ((msg as Push | undefined)?.type === "private:check") safely();
    return false;
  });
  if (await sendToBackground<boolean>({ type: "private:hello" })) safely();
}
