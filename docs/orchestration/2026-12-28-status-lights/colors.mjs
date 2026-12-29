// How far apart are the four lights, for normal sight and for the two common kinds of color blindness?
// Simulation: Machado, Oliveira, Fernandes 2009, severity 1.0. Difference: CIEDE2000 (under about 10 is easy to confuse at 8 px).
const C = { working: '#437ffe', ready: '#24b27c', question: '#ffc93c', asleep: '#8d96b5' };
const dim = 0.35; const ground = '#10151c';
const lin = (v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
const rgb = (h) => [1, 3, 5].map((i) => lin(parseInt(h.slice(i, i + 2), 16) / 255));
const mix = (a, b, t) => '#' + [1, 3, 5].map((i) => Math.round(parseInt(a.slice(i, i + 2), 16) * t + parseInt(b.slice(i, i + 2), 16) * (1 - t)).toString(16).padStart(2, '0')).join('');
const M = {
  normal: [[1, 0, 0], [0, 1, 0], [0, 0, 1]],
  'no green (most common)': [[0.367322, 0.860646, -0.227968], [0.280085, 0.672501, 0.047413], [-0.01182, 0.04294, 0.968881]],
  'no red': [[0.152286, 1.052583, -0.204868], [0.114503, 0.786281, 0.099216], [-0.003882, -0.048116, 1.051998]],
};
const lab = (c, m) => {
  const [r, g, b] = m.map((row) => Math.min(1, Math.max(0, row[0] * c[0] + row[1] * c[1] + row[2] * c[2])));
  const f = (t) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  const x = f((0.4124 * r + 0.3576 * g + 0.1805 * b) / 0.95047), y = f(0.2126 * r + 0.7152 * g + 0.0722 * b), z = f((0.0193 * r + 0.1192 * g + 0.9505 * b) / 1.08883);
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
};
const de = ([L1, a1, b1], [L2, a2, b2]) => {
  const rad = Math.PI / 180, avgC = (Math.hypot(a1, b1) + Math.hypot(a2, b2)) / 2, G = 0.5 * (1 - Math.sqrt(avgC ** 7 / (avgC ** 7 + 25 ** 7)));
  const A1 = a1 * (1 + G), A2 = a2 * (1 + G), c1 = Math.hypot(A1, b1), c2 = Math.hypot(A2, b2);
  const h = (a, b) => (Math.atan2(b, a) / rad + 360) % 360, h1 = h(A1, b1), h2 = h(A2, b2);
  let dh = h2 - h1; if (dh > 180) dh -= 360; if (dh < -180) dh += 360;
  const dH = 2 * Math.sqrt(c1 * c2) * Math.sin((dh / 2) * rad), Lm = (L1 + L2) / 2, Cm = (c1 + c2) / 2;
  let Hm = (h1 + h2) / 2; if (Math.abs(h1 - h2) > 180) Hm += Hm < 180 ? 180 : -180;
  const T = 1 - 0.17 * Math.cos((Hm - 30) * rad) + 0.24 * Math.cos(2 * Hm * rad) + 0.32 * Math.cos((3 * Hm + 6) * rad) - 0.2 * Math.cos((4 * Hm - 63) * rad);
  const SL = 1 + (0.015 * (Lm - 50) ** 2) / Math.sqrt(20 + (Lm - 50) ** 2), SC = 1 + 0.045 * Cm, SH = 1 + 0.015 * Cm * T;
  const RT = -2 * Math.sqrt(Cm ** 7 / (Cm ** 7 + 25 ** 7)) * Math.sin(60 * Math.exp(-(((Hm - 275) / 25) ** 2)) * rad);
  return Math.sqrt(((L2 - L1) / SL) ** 2 + ((c2 - c1) / SC) ** 2 + (dH / SH) ** 2 + RT * ((c2 - c1) / SC) * (dH / SH));
};
const lum = (h) => { const [r, g, b] = rgb(h); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const contrast = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
const names = Object.keys(C); const out = {};
for (let i = 0; i < names.length; i++) for (let j = i + 1; j < names.length; j++) out[`${names[i]} / ${names[j]}`] = Object.fromEntries(Object.entries(M).map(([k, m]) => [k, +de(lab(rgb(C[names[i]]), m), lab(rgb(C[names[j]]), m)).toFixed(1)]));
console.table(out);
console.log('contrast on the dark ground (3 or more is the rule for a mark):', Object.fromEntries(names.map((n) => [n, +contrast(C[n], ground).toFixed(1)])));
for (const low of [0.35, 0.45, 0.5, 0.55]) { const c = mix(C.working, ground, low); console.log(`the pulse at its dimmest, ${low}: ${c}, contrast ${contrast(c, ground).toFixed(1)}; one step of 24: ${(de(lab(rgb(C.working), M.normal), lab(rgb(c), M.normal)) / 24).toFixed(2)} (about 1 is just visible side by side)`); }
