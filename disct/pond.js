// Painted backdrop: drifting clouds, layered waves, rain that ripples where it lands.
(() => {
  const c = document.body.appendChild(document.createElement("canvas"));
  c.style.cssText = "position:fixed;inset:0;width:100%;height:100%;z-index:-1";
  const g = c.getContext("2d"), still = matchMedia("(prefers-reduced-motion: reduce)");
  let w = 0, h = 0, ripples = [];
  const drops = Array.from({ length: 34 }, () => ({ x: Math.random(), y: Math.random(), end: .66 + Math.random() * .32, v: .004 + Math.random() * .004 }));
  const fit = () => { w = innerWidth; h = innerHeight; c.width = w * devicePixelRatio; c.height = h * devicePixelRatio; g.setTransform(devicePixelRatio, 0, 0, devicePixelRatio, 0, 0); };
  function draw(t) {
    if (w !== innerWidth || h !== innerHeight) fit();
    if (!w || !h) return;
    const css = getComputedStyle(document.body), v = (n) => css.getPropertyValue(n).trim();
    const sky = g.createLinearGradient(0, 0, 0, h);
    sky.addColorStop(0, v("--sky")); sky.addColorStop(1, v("--win"));
    g.globalAlpha = 1; g.fillStyle = sky; g.fillRect(0, 0, w, h);
    for (let i = 0; i < 9; i++) { // fluffy clouds
      const x = ((i * 67 + t * .006) % (w + 160)) - 80, y = 90 + (i % 3) * 24, r = 34 + (i % 4) * 13;
      const puff = g.createRadialGradient(x, y, 0, x, y, r);
      puff.addColorStop(0, v("--cloud")); puff.addColorStop(1, "transparent");
      g.fillStyle = puff; g.beginPath(); g.arc(x, y, r, 0, 7); g.fill();
    }
    ["--w1", "--w2", "--w3"].forEach((name, i) => {
      const base = h * (.64 + i * .1);
      g.fillStyle = v(name); g.globalAlpha = .34; g.beginPath(); g.moveTo(0, h);
      for (let x = 0; x <= w + 8; x += 8) g.lineTo(x, base + Math.sin(x / (46 + i * 18) + t / (900 + i * 400) * (i % 2 ? -1 : 1)) * (7 + i * 2));
      g.lineTo(w, h); g.fill();
    });
    g.strokeStyle = v("--rain"); g.lineCap = "round"; g.lineWidth = 1.4;
    for (const d of drops) {
      g.globalAlpha = .4; g.beginPath(); g.moveTo(d.x * w, d.y * h); g.lineTo(d.x * w - 1, d.y * h + 11); g.stroke();
      if ((d.y += d.v) > d.end) { ripples.push({ x: d.x * w, y: d.end * h, a: 0, max: 16 }); d.y = -.05; d.x = Math.random(); }
    }
    ripples = ripples.filter((r) => (r.a += .018) < 1);
    for (const r of ripples) for (const k of [1, .55]) {
      g.globalAlpha = (1 - r.a) * .7; g.beginPath(); g.ellipse(r.x, r.y, r.a * r.max * k, r.a * r.max * k * .38, 0, 0, 7); g.stroke();
    }
  }
  const loop = (t) => { if (!still.matches) { if (!document.hidden) draw(t); requestAnimationFrame(loop); } else draw(0); };
  addEventListener("pointerdown", (e) => { if (!still.matches) ripples.push({ x: e.clientX, y: e.clientY, a: 0, max: 46 }); });
  addEventListener("resize", () => still.matches && draw(0));
  still.addEventListener("change", () => requestAnimationFrame(loop));
  requestAnimationFrame(loop);
})();
