'use strict';

// A reader in either application can discover damage. Windows needs
// both readers to close before the owner can move the old database.
// Keep one tiny signal beside the index. A late report about a file
// already set aside cannot invalidate its replacement.
const fs = require('node:fs');
const { faultOf } = require('../providers/catalog-store.js');

function generation(file) {
  const s = fs.statSync(file, { bigint: true, throwIfNoEntry: false });
  return s && [s.dev, s.ino, s.birthtimeNs].join('-');
}
function marked(file, id = generation(file)) {
  try { return !!id && fs.readFileSync(file + '.repair', 'utf8') === id; }
  catch { return false; }
}
function signal(file, err, id = generation(file)) {
  if (!id || err?.catalog || faultOf(err) !== 'damaged') return false;
  if (generation(file) !== id) return false;
  fs.writeFileSync(file + '.repair', id, { mode: 0o600 });
  return true;
}
function observe(file, notify) {
  const id = generation(file);
  const name = file + '.repair';
  if (!id) return null;
  if (!fs.existsSync(name)) fs.closeSync(fs.openSync(name, 'a', 0o600));
  const check = () => { if (marked(file, id)) notify(); };
  const watcher = fs.watch(name, { persistent: false }, check);
  watcher.on('error', () => watcher.close());
  if (marked(file, id)) { watcher.close(); return null; }
  return { id, close: () => watcher.close() };
}

// A busy reader can hold Windows' last handle longer than a rename's
// retries. Touch the existing marker *after* closing its SQLite connection.
// Never rewrite the id. Other readers must still see the original signal.
function released(file, id) {
  if (!id || !marked(file, id)) return;
  const now = new Date();
  try { fs.utimesSync(file + '.repair', now, now); } catch { /* a new owner can have replaced it */ }
}

function duringRepair(file, resume) {
  const watch = fs.watch(file + '.repair', { persistent: false }, resume);
  watch.on('error', () => watch.close());
  return watch;
}

module.exports = { marked, signal, observe, released, duringRepair };
