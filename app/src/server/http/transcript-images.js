'use strict';
const { imageStore } = require('../../main/providers/image-store.js');
const { readLocalImage } = require('../../main/providers/local-images.js');

// The phone's half of on-demand transcript images (2026-11-05): a block
// carries { mediaType, id, size } and the phone fetches /transcript-images/<id>
// only when it draws the image, instead of every image riding inline in a
// session's first snapshot (8.6 MB for one screenshot-heavy chat). Serves only
// an id this process has drawn: a content hash its store holds, or an attached
// file a message named (local-images.js).
function createTranscriptImageHandler({ store = imageStore } = {}) {
  return async function transcriptImages(req, res) {
    let url;
    try { url = new URL(req.url, 'http://harbor.local'); } catch { return false; }
    if (!url.pathname.startsWith('/transcript-images/')) return false;
    const id = url.pathname.slice('/transcript-images/'.length);
    const hit = store.get(id) || await readLocalImage(id);
    if (!hit) { res.writeHead(404); res.end('not found'); return true; }
    res.writeHead(200, {
      'content-type': hit.mediaType,
      'content-length': String(hit.bytes.length),
      'cache-control': hit.fresh ? 'no-store' : 'private, max-age=31536000, immutable',
    });
    res.end(hit.bytes);
    return true;
  };
}

module.exports = { createTranscriptImageHandler };
