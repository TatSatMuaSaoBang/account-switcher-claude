import { sendToBackground } from "../shared/messages";
import { boot } from "./boot";
import { reportPrivateLogin } from "./privateReport";

// Private windows hold their own login: the switcher there would act on the normal window, so stay out.
if (globalThis.chrome?.extension?.inIncognitoContext) void reportPrivateLogin().catch(() => console.warn("Could not check the private login"));
else void boot({
  doc: document,
  win: window,
  send: (req) => sendToBackground(req),
  onMessage: (cb) =>
    chrome.runtime.onMessage.addListener((msg: unknown) => {
      cb(msg);
      return false;
    }),
});
