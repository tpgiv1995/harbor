'use strict';

const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const { randomUUID } = require('node:crypto');
const { stripInvisible } = require('../../shared/invisible-chars.cjs');
const { readRecords, writeRecord } = require('../../daemon/ndjson.js');
const { recordPath, endpoint, UUID } = require('./paths.cjs');

const error = (code, message) => Object.assign(new Error(message), { code });
const changed = () => error('TARGET_CHANGED', 'This window has moved to another conversation. Your message was not sent.');
const unknown = () => error('INPUT_UNCONFIRMED', 'Claude lost its connection before confirming. Check the conversation before sending again.');
const REFUSALS = {
  busy: 'Claude is still taking the preceding message. Your draft is kept.',
  draft: 'Claude has another draft in its terminal. Check it before sending this one.',
  question: 'Claude is waiting for an answer. Answer it in the window before sending.',
  stopped: 'Claude stopped before taking this message. Your draft is kept.',
  picture: 'Claude did not attach the picture. Check the terminal before trying again.',
  hook: 'Claude declined this message. Check the terminal for the reason.',
};

async function readRecord(file) {
  try {
    const record = JSON.parse(await fs.promises.readFile(file, 'utf8'));
    if (UUID.test(record.channel) && UUID.test(record.key) && UUID.test(record.sessionId)) return record;
  } catch { /* no mod in this process, or not ready yet */ }
  return null;
}

// A newly resumed pane can be listed before its plugin loads. Subscribe
// before the second read so the new file cannot land between the two.
async function find(file, wait) {
  const first = await readRecord(file);
  if (first || !wait) return first;
  return new Promise(resolve => {
    let watcher, timer;
    const finish = value => { clearTimeout(timer); watcher?.close(); resolve(value); };
    const check = () => readRecord(file).then(value => { if (value) finish(value); });
    try {
      watcher = fs.watch(path.dirname(file), (_ev, name) => {
        if (!name || String(name) === path.basename(file)) check();
      });
      watcher.on('error', () => finish(null));
      timer = setTimeout(() => finish(null), wait);
      check();
    } catch { finish(null); }
  });
}

function createClaudeLine({ env = process.env, enabled = () => true, connect = address => net.connect(address),
  startupMs = 8000, handshakeMs = 1200, responseMs = 45000 } = {}) {
  // A Stop and the next message can come from different clients.
  // Share its time beside the process record, before writing Escape.
  const stop = async (pid, pending = true) => {
    if (!Number.isSafeInteger(pid) || pid < 2) return;
    const file = recordPath(env, pid);
    if (!pending) return fs.promises.unlink(file + '.stop').catch(() => {});
    if (await readRecord(file)) await fs.promises.writeFile(file + '.stop', '', { mode: 0o600 }).catch(() => {});
  };
  const send = async ({ pane, sessionId, text, images = [], write, verify, pending, afterStop = 0, requestId = randomUUID() }) => {
    if (!Number.isSafeInteger(pane?.pid) || pane.pid < 2 || !await enabled()) return null;
    const provisional = sessionId === 'pane:' + pane.pane_id;
    const named = provisional ? pane.agent_session?.value : sessionId;
    if (!UUID.test(named)) return null;
    const launching = pane.argv?.includes('--plugin-dir') && Date.now() - Date.parse(pane.created_at) < 45000;
    const record = await find(recordPath(env, pane.pid), launching ? startupMs : 0);
    if (!record || record.pid !== pane.pid) return null;
    const address = endpoint(env, record.channel);
    let entered = false, nextImage = 0, wroteEnter = false;

    const exchange = receipt => new Promise((resolve, reject) => {
      const socket = connect(address);
      let finished = false, writing = false, timer, welcomed = false;
      const finish = (value, err) => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        socket.destroy();
        if (err) reject(err); else resolve(value);
      };
      const lost = () => finish(entered ? { type: 'lost' } : null);
      const arm = ms => { clearTimeout(timer); timer = setTimeout(lost, ms); };
      arm(handshakeMs);
      socket.setEncoding('utf8');
      socket.on('error', lost);
      socket.on('close', lost);
      socket.on('connect', () => writeRecord(socket, { type: 'hello', key: record.key }));
      async function handle(row) {
        if (finished) return;
        if (!welcomed) {
          if (row.type !== 'hello' || row.pid !== pane.pid) return lost();
          welcomed = true;
          if (!receipt && row.sessionId !== named) return finish(null, changed());
          if (!receipt && row.status === 'waiting') return finish(null); // existing dialog and answer path
          if (!receipt && row.status === 'busy') {
            const mark = await fs.promises.stat(recordPath(env, pane.pid) + '.stop').catch(() => null);
            if (mark) afterStop = Math.max(afterStop, Math.ceil(mark.mtimeMs));
          }
          if (!receipt) await verify?.();
          if (finished || socket.destroyed) return;
          arm(responseMs);
          // From this line onward a lost response may follow a successful
          // submission. A new connection can ask only for the receipt.
          const box = stripInvisible(text.replace(/\r\n/g, '\n')).normalize('NFC');
          entered = true;
          writeRecord(socket, receipt ? { type: 'receipt', id: requestId } :
            { type: 'send', id: requestId, sessionId: named, text, ...(box !== text ? { box } : {}), pictures: images.length,
              afterStop: afterStop > 0 && row.status === 'busy' && row.changedAt <= afterStop && Date.now() - afterStop < 5000 });
          return;
        }
        if (row.id !== requestId) return;
        if (row.type === 'pending') { pending?.(row.status); return; }
        if (row.type === 'key') {
          if (writing || wroteEnter || receipt || !write) return finish(null, unknown());
          let step;
          if (row.kind === 'picture' && nextImage === row.index && nextImage < images.length) {
            step = { kind: 'picture', path: images[nextImage++] };
          } else if (row.kind === 'enter' && nextImage === images.length) {
            wroteEnter = true;
            step = { kind: 'enter', ...(row.chips ? { chips: row.chips } : {}) };
          } else return finish(null, unknown());
          writing = true;
          try {
            await verify?.();
            if (finished) return;
            await write(step);
            if (!finished) writeRecord(socket, { id: requestId, type: 'written', kind: row.kind });
          } catch (cause) {
            writeRecord(socket, { id: requestId, type: 'cancel' });
            throw cause;
          } finally { writing = false; }
          return;
        }
        if (row.type === 'delivered') return finish({ type: 'delivered', id: requestId });
        if (row.type === 'fallback' && !nextImage && !wroteEnter) return finish(null);
        if (row.type === 'changed') return finish(null, changed());
        if (row.type === 'refused') return finish(null, error('CLAUDE_REFUSED', REFUSALS[row.reason] || REFUSALS.hook));
        finish(null, unknown());
      }
      readRecords(socket, row => handle(row).catch(err => finish(null, err)), lost);
    });
    const result = await exchange(false);
    if (result?.type !== 'lost') return result;
    const receipt = await exchange(true);
    if (!receipt || receipt.type === 'lost') throw unknown();
    return receipt;
  };
  return { send, stop };
}

module.exports = { createClaudeLine };
