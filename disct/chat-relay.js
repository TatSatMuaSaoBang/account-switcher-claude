// Runs on claude.ai: performs the chat's API calls from the page's own origin.
chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== "cas-relay") return;
  port.onMessage.addListener(async ({ path, init }) => {
    const post = (m) => { try { port.postMessage(m); } catch {} };
    try {
      if (!path.startsWith("/api/")) throw new Error("Blocked path");
      const res = await fetch(location.origin + path, { ...init, credentials: "include", cache: "no-store" });
      post({ status: res.status });
      const reader = res.body?.getReader(), dec = new TextDecoder();
      while (reader) {
        const { done, value } = await reader.read();
        if (done) break;
        post({ chunk: dec.decode(value, { stream: true }) });
      }
      post({ done: true });
    } catch (e) {
      post({ error: e.message });
    }
  });
});
