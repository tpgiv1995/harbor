'use strict';

const crypto = require('node:crypto');
const fsp = require('node:fs/promises');
const path = require('node:path');

// A PICTURE A MESSAGE NAMES BY ITS FILE (2026-12-25). Claude's records carry a
// picture's bytes; Codex's carry only the path of the file that was attached
// (a `local_image` part, or `local_images` in older logs). The parser hands the
// window a reference, exactly like Claude's, and reads nothing: the file is
// opened when the picture is drawn, by the same two routes that serve the image
// store (harbor-image:// and the phone's /transcript-images/).
//
// The path is text from a log, so it is held to what an attachment can be: a
// full path on this machine (only looking for a network path sends this
// machine's sign-in to whatever host the text chose), an ordinary file of a
// picture's size, and bytes that are a picture, whatever the name says.
const MAX_BYTES = 32 * 1024 * 1024;
const MAX_FILES = 2000;
const EXTENSIONS = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' };
const files = new Map(); // id -> path; insertion order is the LRU order

function pictureType(bytes) {
  const head = bytes.toString('latin1', 0, 12);
  if (head.startsWith('\x89PNG\r\n\x1a\n')) return 'image/png';
  if (head.startsWith('\xff\xd8\xff')) return 'image/jpeg';
  if (/^GIF8[79]a/.test(head)) return 'image/gif';
  if (head.startsWith('RIFF') && head.slice(8) === 'WEBP') return 'image/webp';
  return null;
}

function localImageRef(file) {
  const value = typeof file === 'string' ? file : '';
  const mediaType = EXTENSIONS[path.extname(value).toLowerCase()];
  if (!mediaType || /^[\\/]{2}/.test(value) || !path.isAbsolute(value)) return null;
  const id = crypto.createHash('sha1').update(`file:${value}`).digest('hex').slice(0, 32);
  files.delete(id);
  files.set(id, value);
  if (files.size > MAX_FILES) files.delete(files.keys().next().value);
  return { mediaType, id, size: 0, name: path.basename(value) };
}

// { mediaType, bytes }, or null when the file is gone or is not a picture. The id
// names a path, not its contents, so a reader never keeps the answer (`fresh`).
async function readLocalImage(id) {
  const file = files.get(String(id || ''));
  if (!file) return null;
  let handle;
  try {
    handle = await fsp.open(file, 'r');
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > MAX_BYTES) return null;
    const bytes = await handle.readFile();
    const mediaType = pictureType(bytes);
    return mediaType && { mediaType, bytes, fresh: true };
  } catch {
    return null;
  } finally {
    await handle?.close().catch(() => {});
  }
}

// Prefix snapshots can outlive this process's LRU. Only main's packed snapshot
// keeps the paths, never the image reference sent to a window.
const localImagePath = id => files.get(id);
function renewLocalImage(id, file) {
  return files.has(id) || Boolean(file && localImageRef(file)?.id === id);
}

module.exports = { localImageRef, readLocalImage, localImagePath, renewLocalImage };
