import { sendToBackground } from "../shared/messages";
import { boot } from "./boot";

// Private windows hold their own login: the switcher there would act on the normal window, so stay out.
if (!globalThis.chrome?.extension?.inIncognitoContext) void boot({
  doc: document,
  win: window,
  send: (req) => sendToBackground(req),
  onMessage: (cb) =>
    chrome.runtime.onMessage.addListener((msg: unknown) => {
      cb(msg);
      return false;
    }),
});
