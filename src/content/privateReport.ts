import { AuthError, whoAmI } from "../background/claudeApi";
import { paintAccent } from "./accent";
import { ensureHost } from "./host";
import { sendToBackground, type Push } from "../shared/messages";

/**
 * Runs in private tabs. Only a page can ask claude.ai with the private cookie jar (the service worker always
 * sends the normal one), so this is how the extension learns who is really signed in there.
 */
export async function reportPrivateLogin(): Promise<void> {
  const report = async () => {
    let accountId: string | null;
    try {
      accountId = (await whoAmI()).accountUuid;
    } catch (e) {
      // Offline, a Cloudflare check, a blocked request: that says nothing about the login.
      if (!(e instanceof AuthError && e.status === 401)) return;
      accountId = null;
    }
    const color = await sendToBackground<number | null>({ type: "private:report", accountId });
    if (color !== null) paintAccent(ensureHost(document), document, color, true);
  };
  const safely = () => void report().catch(() => console.warn("Could not check the private login"));
  chrome.runtime.onMessage.addListener((msg: unknown) => {
    if ((msg as Push | undefined)?.type === "private:check") safely();
    return false;
  });
  // Private windows the extension never opened a login in are left alone.
  if (await sendToBackground<boolean>({ type: "private:hello" })) safely();
}
