'use strict';

// THE LOOK OF A PROJECT ICON, in one place: a dark tile lit from above, white shapes, one
// color of the project's own, and an edge that catches that color.
//
// An image model draws only the MARK, flat, on white, in three fixed colors (markPrompt).
// This file turns that drawing into exact shapes (traceMark) and puts them on the tile
// (logoSvg). The model never draws the tile, the light or the final colors, so every icon
// is a member of one family however the drawing came out, and the file is a vector of a
// few kilobytes that is sharp at any size.
//
// No dependency and no Python: the PNG is read with zlib and traced with plain arrays.
// Tracing takes about a second of processor time, so the app does it in a thread
// (traceInThread) and never on its main one.

const zlib = require('node:zlib');
const { Worker, isMainThread, parentPort, workerData } = require('node:worker_threads');

// paint: light, main and deep, as they stand on the tile. ask: what the image model is told
// to use, a word and a color for the main part and for its pale form. The two sets differ on
// purpose: the asked colors lie far from each other, from navy and from white, so it is
// clear which part a pixel belongs to.
const HUES = {
  blue: { paint: ['#b4c5ff', '#6c8aff', '#2f4ddb'], ask: ['bright blue', '#2F7BF0', 'pale blue', '#BBD5FB'] },
  azure: { paint: ['#8fe0ff', '#2fb4f2', '#0b6fb8'], ask: ['azure blue', '#179FE3', 'pale azure', '#B5E1F8'] },
  teal: { paint: ['#8af0df', '#2dd4bf', '#0b8175'], ask: ['teal', '#0FA394', 'pale teal', '#AEE5DE'] },
  green: { paint: ['#9af3c2', '#34d17f', '#0f8a4c'], ask: ['green', '#17AE62', 'pale green', '#B4E8CB'] },
  orange: { paint: ['#ffc58f', '#ff8f3a', '#c9560b'], ask: ['orange', '#F27C1B', 'pale orange', '#FBD3AE'] },
  red: { paint: ['#ffa8b0', '#fb5f6c', '#b92536'], ask: ['red', '#E23E4A', 'pale rose', '#F8C1C5'] },
  violet: { paint: ['#d2c8ff', '#9a88ff', '#5843d6'], ask: ['violet', '#6E56E3', 'pale violet', '#CFC7F8'] },
  magenta: { paint: ['#ffb0d6', '#f45ba4', '#ad2169'], ask: ['magenta pink', '#DB3A88', 'pale pink', '#F6BFD9'] },
  gold: { paint: ['#ffe09a', '#ffbe3d', '#bf7a06'], ask: ['golden yellow', '#F3AF1D', 'pale yellow', '#FBE2A6'] },
};
const HUE_NAMES = Object.keys(HUES);
const NAVY = '#123A66'; // becomes white on the dark tile
const SIZE = 512;

function markPrompt(idea, hue) {
  const [name, color, paleName, pale] = HUES[hue].ask;
  return `Design one flat vector logo mark on a pure white (#FFFFFF) square canvas: ${idea}. `
    + 'It is the symbol of a premium software product, drawn by a top identity designer: precise geometry built only from '
    + 'perfect circles, straight lines and a few consistent corner radii; bold solid shapes; razor-sharp clean edges; '
    + 'generous even gaps between shapes; optically balanced; instantly readable at 24 pixels. '
    + `Only these flat solid colors: navy ${NAVY}, ${name} ${color}, ${paleName} ${pale} and white. `
    + 'No gradients, no shading, no shadows, no texture, no outlines around shapes, no thin lines, no 3D, no perspective '
    + 'beyond what is described, no text, no extra decoration, no frame, no tile, no background shape. '
    + 'The mark is centered and fills about 78 percent of the canvas.';
}

// ---- reading the drawing ----

// 8-bit RGB or RGBA, not interlaced: what the image models answer with.
function decodePng(buffer) {
  if (buffer.length < 33 || buffer.readUInt32BE(0) !== 0x89504e47) throw new Error('not a PNG');
  const width = buffer.readUInt32BE(16);
  const height = buffer.readUInt32BE(20);
  const [depth, type, , , interlace] = buffer.subarray(24, 29);
  const channels = { 2: 3, 6: 4 }[type];
  if (depth !== 8 || !channels || interlace) throw new Error(`unsupported PNG (depth ${depth}, type ${type}, interlace ${interlace})`);
  if (width * height > 20e6) throw new Error('the PNG is too large');
  const parts = [];
  for (let at = 8; at + 8 <= buffer.length;) {
    const length = buffer.readUInt32BE(at);
    const name = buffer.toString('latin1', at + 4, at + 8);
    if (name === 'IDAT') parts.push(buffer.subarray(at + 8, at + 8 + length));
    if (name === 'IEND') break;
    at += 12 + length;
  }
  const raw = zlib.inflateSync(Buffer.concat(parts));
  const stride = width * channels;
  if (raw.length < (stride + 1) * height) throw new Error('the PNG is cut short');
  const rgb = new Uint8Array(width * height * 3);
  let before = new Uint8Array(stride);
  let line = new Uint8Array(stride);
  for (let y = 0; y < height; y += 1) {
    const from = y * (stride + 1);
    const filter = raw[from];
    for (let i = 0; i < stride; i += 1) {
      const a = i >= channels ? line[i - channels] : 0;
      const b = before[i];
      let add = 0;
      if (filter === 1) add = a;
      else if (filter === 2) add = b;
      else if (filter === 3) add = (a + b) >> 1;
      else if (filter === 4) {
        const c = i >= channels ? before[i - channels] : 0;
        const pa = Math.abs(b - c);
        const pb = Math.abs(a - c);
        const pc = Math.abs(a + b - 2 * c);
        if (pa <= pb && pa <= pc) add = a;
        else add = pb <= pc ? b : c;
      }
      line[i] = raw[from + 1 + i] + add;
    }
    for (let x = 0; x < width; x += 1) {
      const alpha = channels === 4 ? line[x * 4 + 3] / 255 : 1;
      for (let k = 0; k < 3; k += 1) rgb[(y * width + x) * 3 + k] = line[x * channels + k] * alpha + 255 * (1 - alpha);
    }
    [before, line] = [line, before];
  }
  return { width, height, rgb };
}

// ---- tracing ----

const rgbOf = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const LINEAR = Float64Array.from({ length: 256 }, (_, v) => { const s = v / 255; return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; });
const bend = (t) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
function lab(r, g, b) {
  const [R, G, B] = [LINEAR[r], LINEAR[g], LINEAR[b]];
  const x = bend((0.4124564 * R + 0.3575761 * G + 0.1804375 * B) / 0.95047);
  const y = bend(0.2126729 * R + 0.7151522 * G + 0.072175 * B);
  const z = bend((0.0193339 * R + 0.119192 * G + 0.9503041 * B) / 1.08883);
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
}

// Each pixel goes to the nearest of white (0), navy (1), the color (2) and its pale form (3).
function classify({ width, height, rgb }, hue) {
  const [, color, , pale] = HUES[hue].ask;
  const goals = ['#FFFFFF', NAVY, color, pale].map((hex) => lab(...rgbOf(hex)));
  const pick = new Uint8Array(width * height);
  const known = new Map(); // a flat drawing holds few colors
  for (let i = 0; i < pick.length; i += 1) {
    const [r, g, b] = [rgb[i * 3], rgb[i * 3 + 1], rgb[i * 3 + 2]];
    const key = (r << 16) | (g << 8) | b;
    let best = known.get(key);
    if (best === undefined) {
      const [L, A, B] = lab(r, g, b);
      let near = Infinity;
      goals.forEach(([l, a, c], k) => { const d = (L - l) ** 2 + (A - a) ** 2 + (B - c) ** 2; if (d < near) { near = d; best = k; } });
      known.set(key, best);
    }
    pick[i] = best;
  }
  return pick;
}

// Rows, then columns: the same one-line filter over both.
function bothWays(field, width, height, filter) {
  return filter(filter(field, height, width, 1, width), width, height, width, 1);
}

// A square of side 2r+1 around each pixel: set where all of it is set (shrink) or any of it (grow).
function square(mask, width, height, r, shrink) {
  return bothWays(mask, width, height, (src, lines, length, step, jump) => {
    const out = new Uint8Array(src.length);
    for (let n = 0; n < lines; n += 1) {
      const base = n * jump;
      let sum = 0;
      for (let i = -r; i < length; i += 1) {
        if (i + r < length) sum += src[base + (i + r) * step];
        if (i - r - 1 >= 0) sum -= src[base + (i - r - 1) * step];
        if (i < 0) continue;
        const under = Math.min(length - 1, i + r) - Math.max(0, i - r) + 1;
        out[base + i * step] = Number(shrink ? sum === under : sum > 0);
      }
    }
    return out;
  });
}

function blur(field, width, height, sigma) {
  const r = Math.ceil(sigma * 3);
  const kernel = Float32Array.from({ length: 2 * r + 1 }, (_, i) => Math.exp(-((i - r) ** 2) / (2 * sigma * sigma)));
  const total = kernel.reduce((a, b) => a + b, 0);
  return bothWays(field, width, height, (src, lines, length, step, jump) => {
    const out = new Float32Array(src.length);
    for (let n = 0; n < lines; n += 1) {
      const base = n * jump;
      for (let i = 0; i < length; i += 1) {
        let sum = 0;
        for (let k = -r; k <= r; k += 1) sum += kernel[k + r] * src[base + Math.min(length - 1, Math.max(0, i + k)) * step];
        out[base + i * step] = sum / total;
      }
    }
    return out;
  });
}

// Between two colors the soft edge passes through a third. Such a sliver goes to its neighbors.
function dropSlivers(pick, width, height, unit) {
  const lost = new Uint8Array(pick.length); // 1: has no color, 2: is in the queue
  for (let k = 1; k < 4; k += 1) {
    const mask = pick.map((v) => Number(v === k));
    const core = square(square(mask, width, height, Math.round(3 * unit), true), width, height, Math.round(5 * unit), false);
    for (let i = 0; i < pick.length; i += 1) if (mask[i] && !core[i]) lost[i] = 1;
  }
  const around = (i) => { const x = i % width; return [x > 0 ? i - 1 : -1, x < width - 1 ? i + 1 : -1, i - width, i + width < pick.length ? i + width : -1].filter((n) => n >= 0); };
  let edge = [];
  for (let i = 0; i < pick.length; i += 1) if (lost[i] && around(i).some((n) => !lost[n])) edge.push(i);
  while (edge.length) {
    const colors = edge.map((i) => pick[around(i).find((n) => !lost[n])]);
    edge.forEach((i, at) => { pick[i] = colors[at]; lost[i] = 0; });
    const next = [];
    for (const i of edge) for (const n of around(i)) if (lost[n] === 1) { lost[n] = 2; next.push(n); }
    edge = next;
  }
}

// Marching squares at one half, each crossing placed between its two pixels. t, r, b, l are
// the sides of a cell; a piece runs from one to another with the shape always on the same
// hand, so pieces join end to start and every ring closes.
const PIECES = {
  1: ['tl'], 2: ['rt'], 3: ['rl'], 4: ['br'], 5: ['tl', 'br'], 6: ['bt'], 7: ['bl'], 8: ['lb'],
  9: ['tb'], 10: ['rt', 'lb'], 11: ['rb'], 12: ['lr'], 13: ['tr'], 14: ['lt'],
};
function rings(field, width, height) {
  const at = (x, y) => (x < 0 || y < 0 || x >= width || y >= height ? 0 : field[y * width + x]);
  const cut = (p, q) => (0.5 - p) / (q - p);
  const W = width + 2;
  const next = new Map();
  const spot = new Map();
  for (let y = -1; y < height; y += 1) {
    for (let x = -1; x < width; x += 1) {
      const [a, b, c, d] = [at(x, y), at(x + 1, y), at(x + 1, y + 1), at(x, y + 1)];
      const pieces = PIECES[(a > 0.5) | ((b > 0.5) << 1) | ((c > 0.5) << 2) | ((d > 0.5) << 3)];
      if (!pieces) continue;
      const cell = (y + 1) * W + x + 1;
      const id = { t: cell * 2, l: cell * 2 + 1, b: (cell + W) * 2, r: (cell + 1) * 2 + 1 };
      const point = { t: () => [x + cut(a, b), y], l: () => [x, y + cut(a, d)], b: () => [x + cut(d, c), y + 1], r: () => [x + 1, y + cut(b, c)] };
      for (const [from, to] of pieces) { next.set(id[from], id[to]); spot.set(id[from], point[from]()); }
    }
  }
  const out = [];
  while (next.size) {
    const ring = [];
    for (let i = next.keys().next().value; next.has(i);) { ring.push(spot.get(i)); const to = next.get(i); next.delete(i); i = to; }
    out.push(ring);
  }
  return out;
}

const area = (ring) => Math.abs(ring.reduce((sum, [x, y], i) => { const [u, v] = ring[(i + 1) % ring.length]; return sum + x * v - u * y; }, 0) / 2);

function evenly(ring, step) {
  const out = [];
  let along = 0;
  ring.forEach(([x, y], i) => {
    const [u, v] = ring[(i + 1) % ring.length];
    const length = Math.hypot(u - x, v - y);
    for (; along < length; along += step) out.push([x + ((u - x) * along) / length, y + ((v - y) * along) / length]);
    along -= length;
  });
  return out;
}

const SMOOTH = 3.2;
function smoothAt(list, i, closed) {
  const reach = Math.ceil(SMOOTH * 3);
  const last = list.length - 1;
  // Past an end the run goes on, turned around that end, so the end itself stays in place.
  const get = (k) => {
    if (closed) return list[(k + list.length * reach) % list.length];
    if (k >= 0 && k <= last) return list[k];
    const end = k < 0 ? list[0] : list[last];
    const twin = k < 0 ? list[Math.min(last, -k)] : list[Math.max(0, 2 * last - k)];
    return [2 * end[0] - twin[0], 2 * end[1] - twin[1]];
  };
  let [x, y, total] = [0, 0, 0];
  for (let k = -reach; k <= reach; k += 1) {
    const weight = Math.exp(-(k * k) / (2 * SMOOTH * SMOOTH));
    const p = get(i + k);
    x += p[0] * weight; y += p[1] * weight; total += weight;
  }
  return [x / total, y / total];
}

// Corners stay corners. Between two of them a straight run becomes one line and a bend is smoothed.
function tidy(ring, unit) {
  const c = evenly(ring, unit);
  const n = c.length;
  const step = 6;
  if (n < 4 * step) return c;
  const turn = c.map(([x, y], i) => {
    const [ax, ay] = c[(i - step + n) % n];
    const [bx, by] = c[(i + step) % n];
    const cos = ((ax - x) * (bx - x) + (ay - y) * (by - y)) / (Math.hypot(ax - x, ay - y) * Math.hypot(bx - x, by - y) + 1e-9);
    return (Math.acos(Math.min(1, Math.max(-1, cos))) * 180) / Math.PI;
  });
  const corners = [];
  for (let i = 0; i < n; i += 1) {
    if (turn[i] >= 146 || (corners.length && i - corners.at(-1) <= step)) continue;
    let sharpest = true;
    for (let k = -step; k <= step && sharpest; k += 1) sharpest = turn[i] <= turn[(i + k + n) % n];
    if (sharpest) corners.push(i);
  }
  const every = 2;
  const out = [];
  if (corners.length < 2) {
    for (let i = 0; i < n; i += every) out.push(smoothAt(c, i, true));
    return out;
  }
  corners.forEach((from, at) => {
    const count = (corners[(at + 1) % corners.length] - from + n) % n;
    const run = Array.from({ length: count + 1 }, (_, i) => c[(from + i) % n]);
    const [x0, y0] = run[0];
    const [x1, y1] = run[count];
    const length = Math.hypot(x1 - x0, y1 - y0) || 1e-9;
    const off = run.reduce((most, [x, y]) => Math.max(most, Math.abs((x1 - x0) * (y - y0) - (y1 - y0) * (x - x0)) / length), 0);
    out.push(run[0]);
    if (off < 1.5 * unit + length * 0.006) return;
    for (let i = every; i < count; i += every) out.push(smoothAt(run, i, false));
  });
  return out;
}

// Leaves out the points a straight line already passes.
function thin(points, off) {
  const keep = new Set([0, points.length - 1]);
  const todo = [[0, points.length - 1]];
  while (todo.length) {
    const [i, j] = todo.pop();
    const [[x0, y0], [x1, y1]] = [points[i], points[j]];
    const length = Math.hypot(x1 - x0, y1 - y0);
    let [far, best] = [off, -1];
    for (let k = i + 1; k < j; k += 1) {
      const [x, y] = points[k];
      const d = length > 1e-6 ? Math.abs((x1 - x0) * (y0 - y) - (x0 - x) * (y1 - y0)) / length : Math.hypot(x - x0, y - y0);
      if (d > far) { far = d; best = k; }
    }
    if (best > 0) { keep.add(best); todo.push([i, best], [best, j]); }
  }
  return [...keep].sort((a, b) => a - b).map((k) => points[k]);
}

/**
 * A flat drawing -> { hue, l: [[part, path], ...] } on a 512 square, back to front.
 * Parts: ink (navy in the drawing, white on the tile), main, pale. White inside the mark is
 * a hole, so the tile shows through. Throws when the picture is not a mark on white.
 */
function traceMark(image, hue) {
  if (!HUES[hue]) throw new Error(`unknown color ${hue}`);
  const { width, height } = image;
  const unit = width / 1024;
  const pick = classify(image, hue);

  let filled = 0;
  let onEdge = 0;
  for (let i = 0; i < pick.length; i += 1) {
    if (!pick[i]) continue;
    filled += 1;
    const x = i % width;
    if (x === 0 || x === width - 1 || i < width || i >= pick.length - width) onEdge += 1;
  }
  if (onEdge > width * 0.02) throw new Error('the drawing has a background');
  if (filled < pick.length * 0.04) throw new Error('the drawing is empty');

  dropSlivers(pick, width, height, unit);
  const least = pick.length * 0.00045;
  const parts = [];
  ['ink', 'main', 'pale'].forEach((part, k) => {
    const soft = blur(Float32Array.from(pick, (v) => Number(v === k + 1)), width, height, 1.2 * unit);
    const shapes = rings(soft, width, height).filter((ring) => area(ring) > least).map((ring) => tidy(ring, unit));
    if (shapes.length) parts.push([part, shapes]);
  });
  if (!parts.length) throw new Error('the drawing holds no shape');

  const points = parts.flatMap(([, shapes]) => shapes.flat());
  const span = (axis) => points.reduce(([lo, hi], p) => [Math.min(lo, p[axis]), Math.max(hi, p[axis])], [Infinity, -Infinity]);
  const [[x0, x1], [y0, y1]] = [span(0), span(1)];
  const long = Math.max(x1 - x0, y1 - y0);
  const short = Math.min(x1 - x0, y1 - y0);
  // Optical size: a wide or narrow mark is drawn larger than a square one.
  const scale = ((SIZE * 0.6) / long) * Math.min(1.12, (short / long) ** -0.25);
  const place = ([x, y]) => [SIZE / 2 + (x - (x0 + x1) / 2) * scale, SIZE / 2 + (y - (y0 + y1) / 2) * scale];
  const path = (ring) => {
    const q = ring.map(place);
    const half = q.length >> 1;
    const r = q.length > 12 ? [...thin(q.slice(0, half + 1), 0.3).slice(0, -1), ...thin(q.slice(half), 0.3)] : q;
    return `M${r.map(([x, y]) => `${+x.toFixed(1)} ${+y.toFixed(1)}`).join('L')}Z`;
  };
  return { hue, l: parts.map(([part, shapes]) => [part, shapes.map(path).join('')]) };
}

// ---- the tile ----

function mix(a, b, k) {
  const [x, y] = [rgbOf(a), rgbOf(b)];
  return `#${x.map((v, i) => Math.round(v + (y[i] - v) * k).toString(16).padStart(2, '0')).join('')}`;
}

function squircle(inset) {
  const N = 96;
  const r = SIZE / 2 - inset;
  const p = Array.from({ length: N }, (_, i) => [Math.cos, Math.sin].map((f) => {
    const v = f((2 * Math.PI * i) / N);
    return SIZE / 2 + r * Math.sign(v) * Math.abs(v) ** (2 / 4.6);
  }));
  const curves = p.map((b, i) => {
    const [a, c, e] = [p[(i + N - 1) % N], p[(i + 1) % N], p[(i + 2) % N]];
    return `C${[b[0] + (c[0] - a[0]) / 6, b[1] + (c[1] - a[1]) / 6, c[0] - (e[0] - b[0]) / 6, c[1] - (e[1] - b[1]) / 6, c[0], c[1]].map((v) => v.toFixed(1)).join(' ')}`;
  });
  return `M${p[0].map((v) => v.toFixed(1)).join(' ')}${curves.join('')}Z`;
}
const TILE = squircle(0);
const EDGE = squircle(3);

const gradient = (id, a, b, y0 = 90, y1 = 420) => `<linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="0" y1="${y0}" x2="0" y2="${y1}"><stop offset="0" stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient>`;

function logoSvg({ hue, l }) {
  const [light, main, deep] = HUES[hue].paint;
  const paint = { ink: ['#ffffff', '#cfd0dc'], main: [mix(light, main, 0.38), main], pale: [mix(main, deep, 0.12), mix(main, deep, 0.55)] };
  const defs = l.map(([part]) => gradient(`p${part}`, ...paint[part])).join('')
    + gradient('t', '#3b3b46', '#17171d', 0, 512) + gradient('e', mix(light, '#ffffff', 0.12), main, 0, 460)
    + '<filter id="d" x="-20%" y="-20%" width="140%" height="150%"><feDropShadow dx="0" dy="9" stdDeviation="9" flood-color="#000" flood-opacity=".42"/></filter>';
  const body = l.map(([part, d]) => `<path d="${d}" fill="url(#p${part})" fill-rule="evenodd"/>`).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${SIZE} ${SIZE}" data-hue="${hue}"><defs>${defs}</defs><path d="${TILE}" fill="url(#t)"/><path d="${EDGE}" fill="none" stroke="url(#e)" stroke-width="9"/><g filter="url(#d)" transform="translate(256 256) scale(1.12) translate(-256 -256)">${body}</g></svg>\n`;
}

// The same icon for Harbor's own places, 16 to 24 px on a near-black list. There the dark tile
// melts into the list and the eye takes the drawing for the icon, so the drawing fills 76% of
// the tile (at most 1.12 times larger) where the family's 69% suits a page. 82% was too much. An svg that is not
// of the family, or that has been through here, comes back as it is.
const FAMILY_GROUP = /(<g filter="url\(#d\)" transform="translate\(256 256\) scale\()([\d.]+)(\) translate\(-256 -256\)">)((?:<path\b[^>]*\/>)+)<\/g>/;
function forSmallSizes(svg) {
  const [, before, scale, after, paths] = FAMILY_GROUP.exec(svg) || [];
  if (!paths || svg.includes('data-small')) return svg;
  let reach = 0;
  for (const [, d] of paths.matchAll(/ d="([^"]*)"/g)) {
    if (/[^MLCZ\d\s.,-]/.test(d)) return svg; // only points counted from the corner can be measured
    for (const n of d.match(/-?[\d.]+/g) || []) reach = Math.max(reach, Math.abs(n - SIZE / 2) / (SIZE / 2));
  }
  const larger = Math.min(1.12, Math.max(1, 0.76 / (reach * scale)));
  return svg.replace(FAMILY_GROUP, () => `${before}${(scale * larger).toFixed(3)}${after}${paths}</g>`).replace('<svg ', '<svg data-small="1" ');
}

const traceDrawing = (png, hue) => traceMark(decodePng(png), hue);

function traceInThread(png, hue) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(__filename, { workerData: { iconMark: true, png, hue } });
    worker.once('message', ({ mark, error }) => (error ? reject(new Error(error)) : resolve(mark)));
    worker.once('error', reject);
    worker.once('exit', () => reject(new Error('the tracer stopped')));
  });
}

if (!isMainThread && workerData?.iconMark) {
  let answer;
  try { answer = { mark: traceDrawing(Buffer.from(workerData.png), workerData.hue) }; } catch (error) { answer = { error: error.message }; }
  parentPort.postMessage(answer);
}

module.exports = { HUES, HUE_NAMES, decodePng, forSmallSizes, logoSvg, markPrompt, traceDrawing, traceInThread, traceMark };
