// Small Markdown renderer. Builds DOM nodes and never uses innerHTML, so replies can't inject markup.
function md(src) {
  const el = (tag, ...kids) => { const n = document.createElement(tag); n.append(...kids); return n; };
  const inline = (s) => {
    const out = [], re = /`([^`]+)`|\*\*(.+?)\*\*|\*([^*\s](?:[^*]*[^*\s])?)\*|\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g;
    let at = 0, m;
    while ((m = re.exec(s))) {
      const [all, code, bold, em, label, url] = m, from = m.index;
      if (from > at) out.push(s.slice(at, from));
      at = from + all.length;
      if (code !== undefined) out.push(el("code", code));
      else if (bold !== undefined) out.push(el("strong", ...inline(bold)));
      else if (em !== undefined) out.push(el("em", ...inline(em)));
      else { const a = el("a", label); a.href = url; a.target = "_blank"; a.rel = "noreferrer"; out.push(a); }
    }
    if (at < s.length) out.push(s.slice(at));
    return out;
  };
  const root = document.createDocumentFragment();
  const lines = String(src).replace(/\r/g, "").split("\n");
  const special = /^\s*(```|#{1,6}\s|[-*+]\s|\d+[.)]\s|>|\||(-{3,}|\*{3,})\s*$)/;
  const cells = (l) => l.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
  for (let i = 0; i < lines.length; ) {
    const line = lines[i];
    let m;
    if (!line.trim()) i++;
    else if (/^\s*```/.test(line)) {
      const body = [];
      for (i++; i < lines.length && !/^\s*```/.test(lines[i]); i++) body.push(lines[i]);
      i++;
      root.append(el("pre", el("code", body.join("\n"))));
    } else if ((m = /^\s*(#{1,6})\s+(.*)/.exec(line))) { root.append(el("h" + Math.min(m[1].length + 2, 6), ...inline(m[2]))); i++; }
    else if (/^\s*(-{3,}|\*{3,})\s*$/.test(line)) { root.append(el("hr")); i++; }
    else if (/^\s*([-*+]|\d+[.)])\s/.test(line)) {
      const ordered = /^\s*\d/.test(line), list = el(ordered ? "ol" : "ul");
      if (ordered) list.start = parseInt(line, 10);
      const item = ordered ? /^\s*\d+[.)]\s+(.*)/ : /^\s*[-*+]\s+(.*)/;
      for (; i < lines.length && (m = item.exec(lines[i])); i++) list.append(el("li", ...inline(m[1])));
      root.append(list);
    } else if (/^\s*>/.test(line)) {
      const q = [];
      for (; i < lines.length && /^\s*>/.test(lines[i]); i++) q.push(lines[i].replace(/^\s*>\s?/, ""));
      root.append(el("blockquote", ...inline(q.join(" "))));
    } else if (/^\s*\|/.test(line) && /^[\s|:-]+$/.test(lines[i + 1] || "")) {
      const table = el("table", el("tr", ...cells(line).map((c) => el("th", ...inline(c)))));
      for (i += 2; i < lines.length && /^\s*\|/.test(lines[i]); i++) table.append(el("tr", ...cells(lines[i]).map((c) => el("td", ...inline(c)))));
      root.append(table);
    } else {
      const p = [line];
      for (i++; i < lines.length && lines[i].trim() && !special.test(lines[i]); i++) p.push(lines[i]);
      root.append(el("p", ...inline(p.join("\n"))));
    }
  }
  return root;
}
