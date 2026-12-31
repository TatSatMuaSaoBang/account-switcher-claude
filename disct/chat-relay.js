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

// Offer a reload instead of forcing one, so an unsent draft is never thrown away.
chrome.runtime.onMessage.addListener((m) => {
  if (m?.cas !== "chat:stale" || !location.pathname.includes(m.id) || document.getElementById("cas-stale")) return;
  const b = Object.assign(document.createElement("button"), { id: "cas-stale", textContent: "New reply from side chat · Refresh" });
  b.style.cssText = "position:fixed;top:12px;left:50%;transform:translateX(-50%);z-index:2147483647;padding:8px 14px;border:0;border-radius:999px;transition:opacity .2s;background:#c96442;color:#fff;font:13px system-ui;cursor:pointer;box-shadow:0 8px 24px rgba(0,0,0,.3)";
  b.onclick = () => location.reload();
  document.body.appendChild(b);
});
