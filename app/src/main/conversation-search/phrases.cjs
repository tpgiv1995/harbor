'use strict';

// With millions of occurrences of a short word, even proving a phrase
// absent can take hundreds of ms. Keep overlapping pairs for short
// words. "a b c" becomes one FTS phrase "a0b b0c". A break marker
// prevents the two ends of a gap from joining. No second copy of the
// messages. All other searches still use the full word index.
const TOKENIZER = "unicode61 remove_diacritics 2 categories 'L* N* Co So'";
const short = /^[a-z]{1,7}$/;
function pairs(words) {
  let body = '', last = '', gap = false;
  for (const token of words) {
    const word = short.test(token) ? token : '';
    if (last && word) {
      if (gap && body) body += 'x ';
      body += last + '0' + word + ' ';
      gap = false;
    } else gap = true;
    last = word;
  }
  return body;
}

function phraseQuery(text) {
  const match = /^"([A-Za-z]+(?:\s+[A-Za-z]+)+)"$/.exec(text.trim());
  if (!match) return null;
  const words = match[1].toLowerCase().split(/\s+/);
  return words.every(w => short.test(w)) ? '"' + pairs(words).trimEnd() + '"' : null;
}

// For Unicode, let the installed SQLite decide the word boundaries
// and accents exactly as it does for the main index. One in-memory
// record, owned only by the writer. ASCII uses the same cheap split.
function createPairs() {
  let db, clear, put, ordered;
  return {
    of(body) {
      if (!/[^\x00-\x7f]/.test(body)) return pairs(body.toLowerCase().match(/[a-z0-9]+/g) || []);
      if (!db) {
        const { DatabaseSync } = require('node:sqlite');
        db = new DatabaseSync(':memory:');
        db.exec("PRAGMA temp_store=MEMORY; CREATE VIRTUAL TABLE line USING fts5(body,content='',tokenize=\"" +
          TOKENIZER + "\"); CREATE VIRTUAL TABLE tokens USING fts5vocab('line','instance');");
        put = db.prepare('INSERT INTO line(rowid,body) VALUES(1,?)');
        clear = db.prepare("INSERT INTO line(line) VALUES('delete-all')");
        ordered = db.prepare("SELECT group_concat(term,' ' ORDER BY offset) AS result FROM tokens");
      }
      clear.run();
      put.run(body);
      return pairs(ordered.get().result?.split(' ') || []);
    },
    close: () => db?.close(),
  };
}

module.exports = { createPairs, phraseQuery, TOKENIZER };
