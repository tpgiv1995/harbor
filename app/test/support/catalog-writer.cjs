'use strict';
// Saves pass after pass until it is killed; each pass writes one number into ten rows.
const { openCatalog } = require('../../src/main/providers/catalog-store.js');
const [file, rows, from] = [process.argv[2], Number(process.argv[3]), Number(process.argv[4])];
const store = openCatalog({ file, log: () => {} });
process.stdout.write(`${store.kind}\n`);
for (let pass = from; ; pass += 1) {
  const put = [];
  for (let i = 0; i < rows; i += 1) put.push({ provider: 'claude', path: `p${i}`, sessionId: `s${i}`, size: pass, mtime: pass, lastMs: pass, title: 'x'.repeat(500), first: String(pass), recent: [] });
  store.save({ put, meta: { pass } });
}
