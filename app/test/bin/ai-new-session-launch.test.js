'use strict';

// What a NEW Claude session is started with when bin/ai is run by hand or by the
// Orch kickoff, neither of which names a session id: an id of its own (without
// one the pane links to no transcript, so nothing can tell that it is working),
// and the opt-in prompt suggestions, which a resume alone used to get. The real
// bin/ai runs against a stand-in daemon on an isolated socket.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { listenAddress } = require('../../src/daemon/paths.js');
const { realTmpDir } = require('../support/real-tmpdir.js');

const AI = path.resolve(__dirname, '../../../bin/ai');

async function fakeDaemon(dir) {
  const socketPath = path.join(dir, 'sessiond.sock');
  const spawns = [];
  const server = net.createServer((socket) => {
    let buffered = '';
    socket.on('data', (chunk) => {
      buffered += chunk;
      let at;
      while ((at = buffered.indexOf('\n')) >= 0) {
        const line = buffered.slice(0, at);
        buffered = buffered.slice(at + 1);
        if (!line.trim()) continue;
        const request = JSON.parse(line);
        let reply;
        if (request.verb === 'list') reply = { ok: true, result: { sessions: [] } };
        else if (request.verb === 'spawn') {
          spawns.push(request.params);
          reply = { ok: true, result: { id: 'fake-fresh-pane' } };
        } else reply = { ok: false, error: `unexpected verb ${request.verb}` };
        socket.write(`${JSON.stringify({ type: 'response', request_id: request.request_id, ...reply })}\n`);
      }
    });
    socket.on('error', () => {});
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(listenAddress(socketPath), resolve);
  });
  return { socketPath, spawns, close: () => new Promise((resolve) => server.close(resolve)) };
}

async function launch(t, args, preferences = {}) {
  const dir = fs.mkdtempSync(path.join(realTmpDir(), 'harbor-new-session-'));
  const daemon = await fakeDaemon(dir);
  t.after(async () => { await daemon.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const configFile = path.join(dir, 'config.json');
  fs.writeFileSync(configFile, JSON.stringify({ preferences }));
  const env = {
    ...process.env, HARBOR_CONFIG_FILE: configFile, HARBOR_NO_DAEMON_START: '1', HARBOR_NO_TRUST_PREACCEPT: '1', HARBOR_CLAUDE_BIN: 'claude',
    HARBOR_SESSIOND_SOCKET: daemon.socketPath, HARBOR_SESSIOND_REQUEST_TIMEOUT_MS: '5000',
  };
  delete env.CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION;
  const result = await new Promise((resolve) => {
    execFile(process.execPath, [AI, ...args], { cwd: dir, encoding: 'utf8', timeout: 30000, windowsHide: true, env }, (error, out, err) => resolve({ status: error ? (error.code ?? 1) : 0, out, err }));
  });
  assert.equal(result.status, 0, result.err);
  assert.equal(daemon.spawns.length, 1);
  return daemon.spawns[0];
}
const idOf = (argv) => argv[argv.indexOf('--session-id') + 1];

test('a Claude session started without an id is given one, in the argv and to the daemon', async (t) => {
  const spawned = await launch(t, ['--model', 'opus', 'fix the build']);
  assert.match(idOf(spawned.argv), /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.equal(spawned.agent_session, idOf(spawned.argv));
  assert.equal(spawned.argv.at(-1), 'fix the build', 'the prompt stays last');
  const named = await launch(t, ['--session-id', '0b5f6d1e-1111-4222-8333-944445555666']);
  assert.equal(named.argv.filter((arg) => arg === '--session-id').length, 1);
  assert.equal(named.agent_session, '0b5f6d1e-1111-4222-8333-944445555666');
});

test('prompt suggestions reach a new session when they are switched on, and only then', async (t) => {
  assert.equal((await launch(t, [])).env.CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION, undefined);
  assert.equal((await launch(t, [], { promptSuggestions: true })).env.CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION, '1');
});
