'use strict';

const { randomBytes } = require('node:crypto');
const { createRequire } = require('node:module');
const net = require('node:net');
const jobs = require('../../daemon/win-job.js');
const { address, returnPath } = require('../../shared/screen-mcp.cjs');

function sessionForProcess(pid, paneIds, policy = jobs.resolveJobPolicy()) {
  if (!policy.enabled || !Number.isInteger(pid) || pid <= 0) return null;
  let found = null;
  for (const id of new Set(paneIds)) {
    const job = jobs.openSessionJob(id, policy);
    if (!job) continue;
    try {
      if (jobs.queryJob(job).pids.includes(pid)) {
        if (found !== null) return null;
        found = id;
      }
    } finally { jobs.closeJob(job); }
  }
  return found;
}

// Node does not expose the server socket's Windows handle. Use a fresh
// return pipe to prove both halves of this exchange belong to the caller.
// No id, process, or grant supplied in tool arguments identifies a session.
function openReturnChannel() {
  const koffi = createRequire(require.resolve('../../daemon/win-job.js'))('koffi');
  const dll = koffi.load('kernel32.dll');
  const open = dll.func('CreateFileW', 'intptr_t', ['str16', 'uint32', 'uint32', 'void*', 'uint32', 'uint32', 'intptr_t']);
  const pid = dll.func('GetNamedPipeServerProcessId', 'int', ['intptr_t', 'void*']);
  const write = dll.func('WriteFile', 'int', ['intptr_t', 'void*', 'uint32', 'void*', 'void*']);
  const close = dll.func('CloseHandle', 'int', ['intptr_t']);
  return id => {
    if (!/^[a-f0-9]{40}$/.test(id)) return null;
    // SECURITY_SQOS_PRESENT | SECURITY_IDENTIFICATION
    const h = open(returnPath(id), 0x40000000, 0, null, 3, 0x110000, 0);
    if (h === -1n || h === -1) return null;
    try {
      const processId = Buffer.alloc(4);
      if (!pid(h, processId)) return null;
      const proof = randomBytes(24).toString('hex');
      const count = Buffer.alloc(4);
      if (!write(h, Buffer.from(proof), proof.length, count, null) || count.readUInt32LE() !== proof.length) return null;
      return { pid: processId.readUInt32LE(), proof };
    } finally { close(h); }
  };
}

function listen({ name, paneFor, invoke }) {
  const challenge = openReturnChannel();
  const peers = new Set();
  const server = net.createServer(socket => {
    peers.add(socket);
    socket.once('close', () => peers.delete(socket));
    socket.on('error', () => socket.destroy());
    socket.setEncoding('utf8');
    socket.setTimeout(5000, () => socket.destroy());
    let line = '', peer, done = false;
    const fail = () => socket.end('{"ok":false,"reason":"Use this tool from an active Harbor session."}\n');
    socket.on('data', async chunk => {
      if (done) return;
      line += chunk;
      if (line.length > (peer ? 65536 : 42)) return socket.destroy();
      if (!line.includes('\n')) return;
      if (line.indexOf('\n') !== line.length - 1) return socket.destroy();
      try {
        if (!peer) {
          peer = challenge(line.trimEnd());
          line = '';
          if (peer) return;
          done = true;
          return fail();
        }
        done = true;
        socket.setTimeout(45000);
        const { proof, tool, args } = JSON.parse(line);
        if (proof !== peer.proof) return fail();
        const paneId = await paneFor(peer.pid);
        if (!paneId || socket.destroyed) return fail();
        const reply = await invoke(paneId, tool, args);
        if (!socket.destroyed) socket.end(JSON.stringify(reply) + '\n');
      } catch { fail(); }
    });
  });
  return new Promise((resolve, reject) => {
    server.on('error', reject);
    server.listen(address(name), () => resolve({
      close() {
        for (const peer of peers) peer.destroy();
        server.close();
      },
    }));
  });
}
module.exports = { sessionForProcess, listen };
