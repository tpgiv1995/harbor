'use strict';

// A small flat drawing of the kind an image model answers with, for the icon tests:
// a navy square with a white window in it, and a disc in the asked color beside it.

const zlib = require('node:zlib');
const { HUES } = require('../../src/main/providers/icon-mark.js');

const CRC = Uint32Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
function chunk(name, data) {
  const body = Buffer.concat([Buffer.from(name, 'latin1'), data]);
  let crc = 0xffffffff;
  for (const byte of body) crc = CRC[(crc ^ byte) & 255] ^ (crc >>> 8);
  const out = Buffer.alloc(8 + body.length);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE((crc ^ 0xffffffff) >>> 0, 4 + body.length);
  return out;
}

/** `at(x, y)` answers [r, g, b] or [r, g, b, a]. */
function encodePng(width, height, at, { alpha = false, filter = 0 } = {}) {
  const channels = alpha ? 4 : 3;
  const rows = [];
  let before = Buffer.alloc(width * channels);
  for (let y = 0; y < height; y += 1) {
    const line = Buffer.from(Array.from({ length: width }, (_, x) => { const p = at(x, y); return alpha && p.length === 3 ? [...p, 255] : p; }).flat());
    const row = Buffer.alloc(1 + line.length);
    row[0] = filter;
    for (let i = 0; i < line.length; i += 1) {
      const a = i >= channels ? line[i - channels] : 0;
      const b = before[i];
      const c = i >= channels ? before[i - channels] : 0;
      const p = a + b - c;
      const paeth = [a, b, c].reduce((best, v) => (Math.abs(p - v) < Math.abs(p - best) ? v : best), a);
      row[1 + i] = line[i] - [0, a, b, (a + b) >> 1, paeth][filter];
    }
    rows.push(row);
    before = line;
  }
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head.set([8, alpha ? 6 : 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(Buffer.concat(rows))), chunk('IEND', Buffer.alloc(0))]);
}

const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));

function flatMark(hue, { alpha = false, size = 256 } = {}) {
  const color = rgb(HUES[hue].ask[1]);
  const navy = rgb('#123A66');
  const nothing = alpha ? [0, 0, 0, 0] : [255, 255, 255];
  const s = size / 256;
  return encodePng(size, size, (x, y) => {
    const [u, v] = [x / s, y / s];
    if (u >= 50 && u < 130 && v >= 80 && v < 160) return u >= 75 && u < 105 && v >= 105 && v < 135 ? [255, 255, 255] : navy;
    if ((u - 180) ** 2 + (v - 120) ** 2 < 32 ** 2) return color;
    return nothing;
  }, { alpha });
}

module.exports = { encodePng, flatMark };
