// Runs in claude.ai's own page. Copies ONLY the 5h / 7d usage figures out of replies; no chat text is kept or sent.
// Stream formats are undocumented and may change. Free accounts get these numbers nowhere else.
type Win = { key: string; used: number; reset: number };
const report = (w: Win[]) => w.length && window.postMessage({ casUsage: w }, location.origin);

function fromJson(line: string): Win[] {
  const windows = JSON.parse(line.slice(5))?.message_limit?.windows ?? {};
  return ["5h", "7d"].flatMap((key) => {
    const w = windows[key];
    return w ? [{ key, used: w.status === "exceeded_limit" ? 1 : Number(w.utilization ?? 0), reset: Number(w.resets_at) }] : [];
  });
}

type Field = { wire: number; value: number; bytes: Uint8Array };
/** Schema-free protobuf walk; null when the bytes aren't a message. */
function fields(b: Uint8Array): Field[] | null {
  const out: Field[] = [];
  let i = 0;
  const varint = () => {
    let v = 0;
    for (let m = 1; i < b.length; m *= 128) {
      const x = b[i++]!;
      v += (x & 127) * m;
      if (x < 128) break;
    }
    return v;
  };
  while (i < b.length) {
    const wire = varint() & 7;
    const value = wire === 0 ? varint() : 0;
    const size = wire === 2 ? varint() : wire === 1 ? 8 : wire === 5 ? 4 : 0;
    if (wire > 2 && wire !== 5) return null;
    if (i + size > b.length) return null;
    out.push({ wire, value, bytes: b.subarray(i, (i += size)) });
  }
  return out;
}

function fromProto(b: Uint8Array, found: Win[], depth = 0): void {
  const list = depth < 6 ? fields(b) : null;
  if (!list) return;
  const label = list.find((f) => f.wire === 2 && f.bytes.length === 2 && /^(5h|7d)$/.test(String.fromCharCode(...f.bytes)));
  if (!label) return list.forEach((f) => f.wire === 2 && fromProto(f.bytes, found, depth + 1));
  const win = { key: String.fromCharCode(...label.bytes), used: 0, reset: 0 };
  const now = Date.now() / 1000;
  const dig = (items: Field[], d: number) => {
    for (const f of items) {
      if (f.wire === 1) win.used = new DataView(f.bytes.slice().buffer).getFloat64(0, true);
      else if (f.wire === 0 && f.value > now - 3600 && f.value < now + 8 * 86400) win.reset = f.value;
      else if (f.wire === 2 && f !== label && d < 4) dig(fields(f.bytes) ?? [], d + 1);
    }
  };
  dig(list, 0);
  if (win.reset && win.used >= 0 && win.used <= 1.5) found.push(win);
}

async function scan(res: Response): Promise<void> {
  const type = res.headers.get("content-type") ?? "";
  const sse = type.includes("event-stream");
  if (!res.body || (!sse && !type.includes("connect+proto"))) return;
  const reader = res.body.getReader();
  let buf = new Uint8Array(0);
  const text = new TextDecoder();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return;
    const next = new Uint8Array(buf.length + value.length);
    next.set(buf);
    next.set(value, buf.length);
    buf = next;
    if (sse) {
      for (let at = buf.indexOf(10); at >= 0; at = buf.indexOf(10)) {
        const line = text.decode(buf.subarray(0, at));
        buf = buf.slice(at + 1);
        if (line.startsWith("data:") && line.includes('"message_limit"')) report(fromJson(line));
      }
    } else {
      while (buf.length >= 5) {
        const size = new DataView(buf.buffer, buf.byteOffset + 1, 4).getUint32(0);
        if (size > 4_000_000) return void reader.cancel();
        if (buf.length < 5 + size) break;
        const found: Win[] = [];
        if (buf[0] === 0) fromProto(buf.subarray(5, 5 + size), found); // compressed frames (the reply) are skipped
        report(found);
        buf = buf.slice(5 + size);
      }
    }
  }
}

const original = window.fetch;
window.fetch = function (this: unknown, ...args: Parameters<typeof fetch>) {
  const pending = original.apply(this as Window, args);
  const url = String(args[0] instanceof Request ? args[0].url : args[0]);
  if (/\/completion|\/retry_completion|StreamTimeline/.test(url)) void pending.then((r) => scan(r.clone())).catch(() => undefined);
  return pending;
};
