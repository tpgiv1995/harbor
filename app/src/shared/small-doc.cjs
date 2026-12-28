'use strict';

// A SMALL FILE THAT CANNOT BE MADE AGAIN (names, titles, links): how it is read before a
// change. Three answers, never mixed up, because each was once taken for "empty" and the
// next save wrote that over everything the file held:
//   not there   -> null, the change starts an empty one;
//   damaged     -> set aside under its own name, then null;
//   unreadable  -> an error, and the change does not happen.
// `replace` puts the changed one in place, whole or not at all.

const fsp = require('node:fs/promises');
const { replace } = require('./panel-store.cjs');

const plain = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

async function readForChange(file, valid = plain) {
  let text;
  try { text = await fsp.readFile(file, 'utf8'); } catch (error) {
    if (error?.code === 'ENOENT') return null;
    throw error;
  }
  try {
    const doc = JSON.parse(text);
    if (valid(doc)) return doc;
  } catch { /* damaged */ }
  await fsp.rename(file, `${file}.${Date.now()}.damaged`);
  return null;
}

module.exports = { plain, readForChange, replace };
