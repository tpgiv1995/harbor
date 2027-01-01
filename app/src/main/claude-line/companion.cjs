'use strict';

// Claude owns this child and its pipes. A restarted desktop, the phone server,
// and the original session all meet here. Only the session's own mod can
// report acceptance. A socket closing is never evidence that nothing arrived.
const fs = require('node:fs/promises');
const path = require('node:path');
const net = require('node:net');
const { once } = require('node:events');
const { randomUUID } = require('node:crypto');
const { readRecords, writeRecord } = require('../../daemon/ndjson.js');
const { directory, endpoint, recordPath, UUID } = require('./paths.cjs');

const FINAL = new Set(['delivered', 'fallback', 'refused', 'uncertain', 'changed']);
const STATES = new Set(['busy', 'waiting', 'idle', 'shell']);

async function openCompanion({ env, pid = process.ppid, send }) {
  const file = recordPath(env, pid);
  const channel = randomUUID(), key = randomUUID();
  const address = endpoint(env, channel);
  const clients = new Set(), receipts = new Map();
  let publishing = Promise.resolve(), closing = false, sessionId = null, current = null;
  let state, generation = 0, stopWatch;
  async function publish(record, which) {
    if (generation !== which) return;
    const next = file + '.' + channel;
    try {
      await fs.writeFile(next, JSON.stringify(record), { mode: 0o600 });
      await fs.rename(next, file);
    } catch (error) {
      await fs.unlink(next).catch(() => {});
      throw error;
    }
  }
  function update(row) {
    if (!STATES.has(row.status) || !UUID.test(row.sessionId)) return;
    if (state?.status === 'busy' && row.status !== 'busy') fs.unlink(file + '.stop').catch(() => {});
    sessionId = row.sessionId;
    state = { status: row.status === 'shell' ? 'idle' : row.status, waitingFor: row.waitingFor || null, changedAt: Date.now() };
    const record = { pid, sessionId, ...state, channel, key, owner: process.pid, entrypoint: 'harbor', updatedAt: Date.now() };
    const which = ++generation;
    publishing = publishing.catch(() => {}).then(() => publish(record, which));
    publishing.catch(() => {}); // the terminal remains available
  }
  const broadcast = data => {
    for (const socket of clients) if (socket.request === data.id) writeRecord(socket, data);
  };
  function receive(row) {
    if (closing || !row) return;
    if (row.type === 'ready' || row.type === 'state') { update(row); return; }
    if (!current || row.id !== current) return;
    if (row.type === 'key' && row.kind === 'enter' && row.queueFile) {
      stopWatch = require('./compact-queue.cjs').watchEnqueue(row.queueFile, sessionId, () => {
        if (current === row.id) send({ type: 'enqueued', id: current });
      });
      row = { type: 'key', kind: 'enter', id: current, chips: row.chips };
    }
    if (FINAL.has(row.type)) {
      stopWatch?.();
      stopWatch = null;
      // Only request ids and outcomes, never the words.
      const result = { type: row.type, id: row.id, reason: row.reason };
      receipts.set(row.id, result);
      if (receipts.size > 128) receipts.delete(receipts.keys().next().value);
      current = null;
      broadcast(result);
    } else if (row.type === 'key' || row.type === 'pending') broadcast(row);
  }

  function serve(socket) {
    socket.setEncoding('utf8');
    clients.add(socket);
    socket.on('error', () => socket.destroy());
    socket.on('close', () => clients.delete(socket));
    socket.setTimeout(5000, () => socket.destroy());
    readRecords(socket, row => {
      if (!socket.allowed) {
        if (row?.type !== 'hello' || row.key !== key || closing) return socket.destroy();
        socket.allowed = true;
        socket.setTimeout(0);
        writeRecord(socket, { type: 'hello', pid, sessionId, ...state });
        return;
      }
      if (!row || !UUID.test(row.id)) return socket.destroy();
      if ((row.type === 'written' || row.type === 'cancel') && socket.request === current && current === row.id) {
        send(row);
        return;
      }
      if (socket.request || !['send', 'receipt'].includes(row.type)) return socket.destroy();
      socket.request = row.id;
      if (receipts.has(row.id)) return writeRecord(socket, receipts.get(row.id));
      if (current === row.id) return; // the original is still running
      if (row.type === 'receipt') return writeRecord(socket, { type: 'uncertain', id: row.id });
      if (!sessionId || row.sessionId !== sessionId) return writeRecord(socket, { type: 'changed', id: row.id });
      if (current) return writeRecord(socket, { type: 'refused', id: row.id, reason: 'busy' });
      current = row.id;
      send(row);
    }, () => socket.destroy());
  }

  await fs.mkdir(directory(env), { recursive: true, mode: 0o700 });
  if (process.platform !== 'win32') await fs.mkdir(path.dirname(address), { recursive: true, mode: 0o700 });
  const server = net.createServer(serve);
  server.listen(address);
  await once(server, 'listening');
  const disconnect = () => { for (const socket of clients) socket.destroy(); };
  async function close() {
    if (closing) return;
    closing = true;
    stopWatch?.();
    const stopped = once(server, 'close');
    server.close();
    disconnect();
    await Promise.allSettled([stopped, publishing]);
    try {
      const before = JSON.parse(await fs.readFile(file, 'utf8'));
      if (before.channel === channel) {
        await fs.unlink(file + '.stop').catch(() => {});
        await fs.unlink(file);
      }
    } catch { /* no record was published */ }
  }
  return { receive, published: () => publishing, disconnect, close };
}

async function main() {
  const env = { HARBOR_SESSIOND_DIR: process.env.HARBOR_LINE_STORE };
  if (!env.HARBOR_SESSIOND_DIR) return;
  const child = await openCompanion({ env, send: row => writeRecord(process.stdout, row) });
  const end = () => { process.stdin.destroy(); child.close().catch(() => {}); };
  process.stdin.setEncoding('utf8');
  process.stdin.once('end', end).once('error', end);
  process.stdout.once('error', end);
  readRecords(process.stdin, child.receive, end);
}

if (require.main === module) main().catch(() => { process.exitCode = 1; });
module.exports = { openCompanion };
