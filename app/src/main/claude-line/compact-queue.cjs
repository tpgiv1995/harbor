'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { isTextlessEnqueue } = require('../providers/sent-words.js');

// During compaction Claude records the keystroke, but delays prompt.submit
// until the summary is ready. Observe only new bytes in that session's own
// log, starting just before Enter. The record is one of three proofs: the
// mod separately requires the matching box to empty and the keeper's ack.
function watchEnqueue(file, sessionId, found) {
  if (typeof file !== 'string' || path.basename(file) !== sessionId + '.jsonl') return;
  let watcher, offset, reading = false, again = false, closed = false, tail = '';
  const since = Date.now();
  const close = () => { closed = true; watcher?.close(); };
  const scan = async () => {
    if (closed) return;
    if (reading) { again = true; return; }
    reading = true;
    try {
      do {
        again = false;
        const { size } = await fs.promises.stat(file);
        if (closed || size <= offset) continue;
        const stream = fs.createReadStream(file, { start: offset, end: size - 1, encoding: 'utf8' });
        for await (const chunk of stream) {
          if (closed) return;
          const lines = (tail + chunk).split('\n');
          tail = lines.pop();
          for (const line of lines) {
            if (!line.includes('queue-operation')) continue;
            let row;
            try { row = JSON.parse(line); } catch { continue; }
            if (isTextlessEnqueue(row) && row.sessionId === sessionId && Date.parse(row.timestamp) >= since) {
              close();
              found();
              return;
            }
          }
        }
        offset = size;
      } while (!closed && again);
    } catch { close(); } // the normal submit hook still runs
    finally { reading = false; }
  };
  try {
    offset = fs.statSync(file).size;
    watcher = fs.watch(file, { persistent: false }, scan);
    watcher.on('error', close);
    return close;
  } catch { close(); }
}

module.exports = { watchEnqueue };
