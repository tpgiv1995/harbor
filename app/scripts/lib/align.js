// Does what stands side by side stand on one line? One function to run inside a page: executeJavaScript('(' + source + ')()').
// It measures what is DRAWN, never the element's box: a centred button hides an icon whose lines sit high in their own square. An icon is the box of
// its lines, a picture the box of its pixels, a word the middle of its capitals, a symbol the box of its shape. Returns sentences; empty is good.
// Built 2026-12-27: icons beside words, buttons and other icons had been a fraction off in seven projects, and looking at a screenshot found none.
(o) => {
  const ICON = o?.icon ?? 0.3, SYMBOL = 0.6, WORD = 1.1, BLOCK = 2, TALL = 64, out = new Map();
  const canvas = document.createElement('canvas'), pen = canvas.getContext('2d', { willReadFrequently: true });
  const box = (l, t, r, b) => ({ l, t, r, b, mid: (t + b) / 2, x: (l + r) / 2 });
  const join = (all) => box(Math.min(...all.map((i) => i.l)), Math.min(...all.map((i) => i.t)), Math.max(...all.map((i) => i.r)), Math.max(...all.map((i) => i.b)));
  const clear = (c) => !c || c === 'none' || c === 'transparent' || /,\s*0\)$|\/\s*0\)$/.test(c);
  const paints = (s) => !clear(s.backgroundColor) || s.backgroundImage !== 'none' || (parseFloat(s.borderTopWidth) > 0 && s.borderTopStyle !== 'none' && !clear(s.borderTopColor) && parseFloat(s.borderBottomWidth) > 0);
  const shown = (e) => e.checkVisibility ? e.checkVisibility({ opacityProperty: true, visibilityProperty: true }) : true;
  const off = (e) => e.closest('[data-lint^="ok"], [inert], [aria-hidden="true"][hidden]');

  function drawing(svg) {
    const parts = [...svg.querySelectorAll('path,circle,ellipse,rect,line,polyline,polygon,text,use')].filter((e) => {
      if (e.closest('defs,clipPath,mask,symbol')) return false;
      const s = getComputedStyle(e); return !clear(s.fill) || !clear(s.stroke) || e.tagName === 'use';
    }).map((e) => e.getBoundingClientRect()).filter((r) => r.width || r.height);
    if (!parts.length) return null;
    const own = svg.getBoundingClientRect(); // a trend line or a small chart: where its line runs is the data's doing, so its frame counts
    if (own.width > 44 && own.width > own.height * 1.8) return { ...box(own.left, own.top, own.right, own.bottom), kind: 'picture', chart: true };
    const all = join(parts.map((r) => box(r.left, r.top, r.right, r.bottom))), only = svg.querySelectorAll('path,polygon,circle,rect,line,polyline');
    let play = false; // a play triangle is set to the right on purpose: its weight is at its left
    if (only.length && only.length < 4 && only[0].isPointInFill) {
      const each = [...only].map((e) => e.getBBox()), b = join(each.map((q) => box(q.x, q.y, q.x + q.width, q.y + q.height))), at = (x, y) => [...only].some((e) => e.isPointInFill?.(new DOMPoint(b.l + (b.r - b.l) * x, b.t + (b.b - b.t) * y)));
      play = at(0.12, 0.25) && at(0.12, 0.75) && at(0.8, 0.5) && !at(0.8, 0.12) && !at(0.8, 0.88);
    }
    return { ...all, kind: 'icon', play };
  }
  const pictures = new Map();
  function picture(img) {
    const r = img.getBoundingClientRect(); if (!r.width || !r.height) return null;
    let part = pictures.get(img.currentSrc);
    if (!part && r.width <= TALL && img.naturalWidth) {
      part = [0, 0, 1, 1];
      try {
        const n = 64; canvas.width = canvas.height = n; pen.clearRect(0, 0, n, n); pen.drawImage(img, 0, 0, n, n);
        const d = pen.getImageData(0, 0, n, n).data; let l = n, t = n, x = -1, y = -1;
        for (let i = 0; i < n * n; i += 1) if (d[i * 4 + 3] > 40) { l = Math.min(l, i % n); x = Math.max(x, i % n); t = Math.min(t, i / n | 0); y = Math.max(y, i / n | 0); }
        if (x >= 0) part = [l / n, t / n, (x + 1) / n, (y + 1) / n];
      } catch { /* another site's picture: its box has to do */ }
      pictures.set(img.currentSrc, part);
    }
    const [a, b, c, d] = part || [0, 0, 1, 1];
    return { ...box(r.left + r.width * a, r.top + r.height * b, r.left + r.width * c, r.top + r.height * d), kind: 'picture' };
  }
  function words(node) {
    const text = node.data.trim(); if (!text) return null;
    const range = document.createRange(); range.selectNodeContents(node);
    const lines = [...range.getClientRects()].filter((r) => r.width > 0.5 && r.height > 0.5); if (!lines.length) return null;
    const e = node.parentElement, s = getComputedStyle(e), size = parseFloat(s.fontSize), zoom = e.offsetHeight ? e.getBoundingClientRect().height / e.offsetHeight : 1; // a drawing that is zoomed
    const at = (px) => { pen.font = `${s.fontStyle} ${s.fontWeight} ${px}px ${s.fontFamily}`; };
    const symbol = !e.closest('[contenteditable]') && [...text].length <= 2 && !/[\p{L}\p{N}:;,.!?%$&#@/()'"]/u.test(text) && !(/^[-\u2013\u2014]$/.test(text) && !e.closest('button')); // a dash for a missing figure is read as the figure
    // The line's own ascent is rounded as the page rounds it; the height of a letter is not, so it is read large and scaled.
    at(size); const line = pen.measureText('H'), base = lines[0].top + lines[0].height * line.fontBoundingBoxAscent / (line.fontBoundingBoxAscent + line.fontBoundingBoxDescent);
    at(100); const large = (t) => { const q = pen.measureText(t); return { up: q.actualBoundingBoxAscent * size * zoom / 100, down: q.actualBoundingBoxDescent * size * zoom / 100 }; }, m = large(symbol ? text : 'H'), all = large('H');
    const last = lines.at(-1), many = last.top > lines[0].bottom - 2;
    return { ...box(lines[0].left, base - m.up, Math.max(...lines.map((r) => r.right)), many ? last.top + base - lines[0].top : base + (symbol ? m.down : 0)),
      kind: symbol ? 'symbol' : 'word', first: base - all.up / 2, many };
  }
  // What one child of a row shows: its own face (a button, a chip, a dot), or all that is drawn in it.
  function ink(node) {
    if (node.nodeType === 3) return words(node);
    if (node.nodeType !== 1 || !shown(node) || off(node)) return null;
    if (node.tagName === 'svg') return drawing(node);
    if (/^(IMG|CANVAS|VIDEO)$/.test(node.tagName)) return node.tagName === 'IMG' ? picture(node) : null;
    if (/^(SCRIPT|STYLE|TEMPLATE|BR|HR|IFRAME)$/.test(node.tagName)) return null;
    const s = getComputedStyle(node), r = node.getBoundingClientRect();
    if (s.position === 'absolute' || s.position === 'fixed') return null; // a badge or a layer stands where it was put
    if (/^(INPUT|SELECT|TEXTAREA)$/.test(node.tagName) || (paints(s) && r.width && r.height && !(s.display === 'inline' && node.textContent.trim()))) { // marked words in a line are words
      if (node.tagName === 'TEXTAREA') return { ...box(r.left, r.top, r.right, r.bottom), kind: 'box', top: r.top + parseFloat(s.paddingTop) + (parseFloat(s.lineHeight) || 1.3 * parseFloat(s.fontSize)) / 2 }; // its label stands by its first line
      const text = r.width && r.height > 30 && !/^(BUTTON|INPUT|SELECT)$/.test(node.tagName) ? [...node.childNodes].map(ink).filter((i) => i?.first) : []; // a box of several lines may stand level by its first
      return r.width ? { ...box(r.left, r.top, r.right, r.bottom), kind: 'box', many: node.tagName === 'BUTTON' && r.height > 30 && [...node.childNodes].some((n) => ink(n)?.many), top: text.some((i) => i.many) || text.length > 1 ? text[0].first : undefined } : null;
    }
    const inner = [...node.childNodes].map(ink).filter(Boolean); if (!inner.length) return null;
    if (/hidden|clip/.test(s.overflowY) && inner.some((i) => i.t < r.top - 1 || i.b > r.bottom + 1)) return { ...box(r.left, r.top, r.right, r.bottom), kind: 'word', many: r.height > 30, first: inner.find((i) => i.first && i.first > r.top)?.first }; // rolling figures, or lines cut short: the window is what is seen
    const one = inner.length === 1 ? inner[0] : null;
    return one || { ...join(inner), kind: inner.every((i) => i.kind === 'word') ? 'word' : 'group', first: inner.find((i) => i.first)?.first, lines: inner.flatMap((i) => i.lines || [i.mid]), many: inner.some((i) => i.many) || inner.some((a) => inner.some((b) => b.t >= a.b - 1)) };
  }
  const name = (n) => {
    const e = n.nodeType === 3 ? n.parentElement : n, said = (e.getAttribute('aria-label') || e.getAttribute('title') || (n.textContent || '').trim().replace(/\s+/g, ' ')).slice(0, 34);
    const at = e.closest('[class]'), cls = typeof at?.className === 'string' ? at.className : at?.getAttribute('class') || '';
    const up = at?.parentElement?.closest('[class]'), over = typeof up?.className === 'string' && up !== document.body ? up.className.trim().split(/\s+/)[0] : '';
    return `${said ? `"${said}" ` : ''}(${e.tagName.toLowerCase()}${cls ? '.' + cls.trim().split(/\s+/)[0] : ''}${over ? ' in .' + over : ''})`;
  };
  const room = (i) => i.kind === 'box' && i.many ? WORD : i.b - i.t > 36 && (i.kind === 'icon' || i.kind === 'picture') ? 0.03 * (i.b - i.t) : i.kind === 'icon' || i.kind === 'picture' || i.kind === 'box' ? ICON : i.kind === 'symbol' ? SYMBOL : WORD;
  const say = (key, text) => { if (!out.has(key)) out.set(key, text); };

  for (const at of document.querySelectorAll('body *')) {
    if (at.closest('svg') || !shown(at) || off(at)) continue;
    const r = at.getBoundingClientRect(); if (!r.width || r.bottom < 0 || r.top > innerHeight * 6) continue;
    const s = getComputedStyle(at), kids = [...at.childNodes].map((node) => ({ node, i: ink(node) })).filter((k) => k.i && k.i.r - k.i.l > 0 && (k.i.b - k.i.t <= TALL || (k.i.first && /word|group/.test(k.i.kind)))); // a tall text counts by its lines

    // In running text a code word, a mark or a colon stands where its letters do.
    const prose = !/flex|grid/.test(s.display), beside = (k) => !prose || !(k.i.kind === 'symbol' || (k.i.kind === 'box' && k.node.textContent.trim() && !/^(INPUT|SELECT)$/.test(k.node.tagName)));

    // in a row: each against the middle of the others, and never when it stands level with the one beside it
    const rows = [];
    for (const k of kids.filter(beside).sort((a, b) => a.i.l - b.i.l)) {
      const row = rows.find((q) => q.every((p) => k.i.l >= p.i.r - 1) && q.some((p) => Math.min(p.i.b, k.i.b) - Math.max(p.i.t, k.i.t) > 0.5 * Math.min(p.i.b - p.i.t, k.i.b - k.i.t)
        || Math.abs(p.i.mid - k.i.mid) < 4)); // a dash has no height to overlap with
      if (row) row.push(k); else rows.push([k]);
    }
    for (const row of rows) {
      if (row.length < 2 || row.every((k) => k.i.kind === 'word')) continue;
      row.forEach((k, n) => {
        if (k.i.kind === 'word' || k.i.kind === 'group') return;
        const others = row.filter((p) => p !== k), mids = others.map((p) => p.i.mid).sort((a, b) => a - b), mid = mids.length % 2 ? mids[mids.length >> 1] : (mids[mids.length / 2 - 1] + mids[mids.length / 2]) / 2;
        const near = (p) => Math.min(Math.abs(k.i.mid - p.i.mid), k.i.top ? Math.abs(k.i.top - (p.i.first || p.i.mid)) : Infinity, p.i.many && p.i.first ? Math.abs(k.i.mid - p.i.first) : Infinity, ...(p.i.kind === 'group' ? p.i.lines.map((y) => Math.abs(k.i.mid - y)) : []));
        // Bars stand on one foot, and a small thing beside a very large figure is level with the figure.
        const bare = (p) => p.i.kind === 'box' && (p.i.r - p.i.l < 13 || (!p.node.textContent.trim() && !p.node.querySelector?.('svg,img')));
        const foot = bare(k) ? others.filter((p) => bare(p) && Math.abs(p.i.b - k.i.b) < 0.6) : [];
        if (foot.length && foot.length >= others.length / 2) return;
        const large = row.reduce((a, b) => (b.i.b - b.i.t > a.i.b - a.i.t ? b : a));
        if (large !== k && large.i.kind === 'word' && Math.abs(large.i.mid - k.i.mid) <= room(large.i)) return;
        const far = (p) => near(p) - Math.max(room(k.i), room(p.i));
        const next = [row[n - 1], row[n + 1]].filter(Boolean), by = k.i.mid - mid, most = Math.max(room(k.i), Math.min(...others.map((p) => room(p.i))));
        // More than a few pixels beside a block of several lines is a place somebody chose, not a slip.
        if (Math.min(...next.map(near)) > 4 && next.some((p) => p.i.many || p.i.kind === 'group')) return;
        if (Math.abs(by) <= most || next.some((p) => far(p) <= 0 && (row.length === 2 || p.i.kind === 'word' || p.i.kind === 'group' || Math.abs(p.i.mid - mid) > most))) return;
        // One thing beside two lines that are siblings of their own (a name, and what it is) stands level with both together.
        const stack = (p) => {
          const pile = [p], level = () => { const all = join(pile.map((q) => q.i)); return Math.abs(k.i.mid - all.mid) - Math.max(0, 0.055 * (all.b - all.t) - BLOCK); }; let more = true, best = Infinity;
          while (more) { more = false; for (const q of kids) if (!row.includes(q) && !pile.includes(q) && pile.some((o) => Math.min(q.i.r, o.i.r) - Math.max(q.i.l, o.i.l) > 0.5 * Math.min(q.i.r - q.i.l, o.i.r - o.i.l) && Math.max(q.i.t - o.i.b, o.i.t - q.i.b) < 24)) { pile.push(q); best = Math.min(best, level()); more = true; } }
          return best;
        };
        if ((kids.length < 60 ? others : next).some((p) => stack(p) <= BLOCK) || others.some((p) => ((p.i.many || p.i.kind === 'group') && Math.abs(k.i.mid - p.i.mid) <= Math.max(BLOCK, 0.055 * (p.i.b - p.i.t))))) return; // the middle of several lines is no line: 2 px is level
        // said against the nearest line, so that whoever fixes it moves it the right way
        const gap = next.flatMap((p) => [p.i.mid, ...(p.i.many && p.i.first ? [p.i.first] : []), ...(p.i.kind === 'group' ? p.i.lines : [])]).map((y) => k.i.mid - y).sort((a, b) => Math.abs(a) - Math.abs(b))[0];
        say(at + name(k.node), `off the line: ${name(k.node)} stands ${Math.abs(gap).toFixed(1)}px ${gap < 0 ? 'higher' : 'lower'} than what is beside it`);
      });
    }

    // a button or chip with one thing in it holds it in its middle, both ways
    if (kids.length === 1 && r.height <= TALL && r.width <= 160 && /^(BUTTON|A|SPAN|I|B|LABEL)$/.test(at.tagName) && paints(s)) {
      const i = kids[0].i; if (i.kind === 'group' || i.kind === 'picture' || i.many || i.kind === 'box') continue;
      const down = i.mid - (r.top + r.bottom) / 2, side = i.x - (r.left + r.right) / 2, most = i.kind === 'word' ? 1.4 : i.kind === 'symbol' ? 1 : 0.6;
      const centred = i.kind !== 'word' || s.textAlign === 'center' || s.justifyContent === 'center' || s.placeItems === 'center';
      if (Math.abs(down) > most) say('in' + name(at), `not in its middle: what ${name(at)} holds stands ${Math.abs(down).toFixed(1)}px too ${down < 0 ? 'high' : 'low'}`);
      if (centred && r.width <= r.height * 1.3 && Math.abs(side) > most && !(i.play && side > 0 && side < (i.r - i.l) / 6 + 0.6)) say('side' + name(at), `not in its middle: what ${name(at)} holds stands ${Math.abs(side).toFixed(1)}px too far ${side < 0 ? 'left' : 'right'}`);
    }
  }
  return [...out.values()];
}
