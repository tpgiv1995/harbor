'use strict';

// LINES TO THE LEAD ARE ONE SHORT LINE (longline-1, OO 982; lead-115's ruling
// 04:54Z Dec 7 2026). Lanes' long lines to the Carrier Bridge lead were most of a
// lead's growth (about 100 lines an hour of 2,000 to 8,000 characters, measured
// three times). So `harbor-msg send` REFUSES a message of more than 1,000
// characters (after trimming) when --to is the session C:\tools\cb-lane\panes.json
// names "Orchestrator", exactly (never "Orchestrator-old"). It prints
//   refused: lines to the lead are ONE line under 1,000 characters; write the
//   detail to a file and send one line: state, sha, path
// exits 1 and sends nothing (no truncation, no queueing). Every other target is
// unchanged. ROUND 2 (RULE #2, Vox 05:18:58Z): a refused line is never dropped: the full text is saved to
// <long-lines dir>\\<UTC stamp>-<from>.txt (newest 500 kept, pruned by the tool), the lead gets ONE line
// "LONG LINE from <from> (<n> chars) saved: <path>", the sender still exits 1, and a pointer that cannot be
// delivered is a failure the caller sees. The test panes.json and long-lines dir are passed by ARGUMENT (--panes, --long-dir), never by
// environment. The recipient is an in-test stub pipe (as in bin-help-noop.test.js).

const { afterEach, test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { spawn } = require('node:child_process');

const { execPath: guiNodeExec } = require('../support/gui-node.js');
const { realTmpDir } = require('../support/real-tmpdir.js');

const BIN = path.resolve(__dirname, '../../../bin');
const REFUSAL = 'refused: lines to the lead are ONE line under 1,000 characters; write the detail to a file and send one line: state, sha, path';

const cleanups = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()();
});

function cleanEnv(extra) {
  const env = { ...process.env, ...extra };
  for (const key of ['CLAUDE_CODE_SESSION_ID', 'CLAUDE_CODE_MESSAGING_SOCKET', 'CLAUDE_CODE_MESSAGING_TOKEN', 'CODEX_THREAD_ID']) delete env[key];
  return env;
}

function run(args, env, timeoutMs = 30000) {
  return new Promise((resolve) => {
    const child = spawn(guiNodeExec, [path.join(BIN, 'harbor-msg'), ...args], { env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    const timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch {} }, timeoutMs);
    child.on('close', (status, signal) => { clearTimeout(timer); resolve({ status, signal, stdout, stderr }); });
  });
}

// One world: a stub inbox per session id (each its own pipe), a panes.json naming
// the lead and an old lead, the live-looking environment pointed at throwaways.
async function world({ quietLead = false } = {}) {
  const root = fs.mkdtempSync(path.join(realTmpDir(), 'hbr-msg-lead-'));
  cleanups.push(async () => fs.rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }));
  const inboxDir = path.join(root, 'inboxes');
  fs.mkdirSync(inboxDir);
  const seen = { frames: [], connections: 0 };
  const sockets = new Set();
  const servers = [];
  async function seat({ quiet = false } = {}) {
    const id = crypto.randomUUID();
    const pipeName = `cc-msg-${crypto.randomBytes(16).toString('hex')}`;
    const transcript = path.join(root, `transcript-${id}.jsonl`);
    fs.writeFileSync(transcript, '');
    fs.writeFileSync(path.join(inboxDir, `${id}.json`), JSON.stringify({
      sessionId: id, socket: pipeName, token: crypto.randomBytes(16).toString('hex'),
      transcriptPath: transcript, cwd: root, home: null, pid: null, at: new Date().toISOString(),
    }));
    const server = net.createServer((conn) => {
      seen.connections += 1;
      sockets.add(conn);
      conn.on('close', () => sockets.delete(conn));
      conn.on('error', () => {});
      let buffered = '';
      conn.on('data', (chunk) => {
        buffered += chunk;
        let newline;
        while ((newline = buffered.indexOf('\n')) >= 0) {
          const line = buffered.slice(0, newline);
          buffered = buffered.slice(newline + 1);
          let record;
          try { record = JSON.parse(line); } catch { continue; }
          if (record.type !== 'user') continue;
          seen.frames.push({ id, record });
          if (quiet) continue;   // a seat that takes the line but never shows it in its transcript: delivery cannot be confirmed
          fs.appendFileSync(transcript, `${JSON.stringify({ type: 'queue-operation', operation: 'enqueue', content: record.message.content })}\n`);
        }
      });
    });
    await new Promise((resolve) => server.listen(`\\\\.\\pipe\\LOCAL\\${pipeName}`, resolve));
    servers.push(server);
    return id;
  }
  const lead = await seat({ quiet: quietLead });
  const old = await seat();
  const other = await seat();
  cleanups.push(async () => {
    for (const conn of sockets) conn.destroy();
    for (const server of servers) await new Promise((resolve) => server.close(resolve));
  });
  const panes = path.join(root, 'panes.json');
  fs.writeFileSync(panes, JSON.stringify({ panes: {
    [old]: 'Orchestrator-old (lead-114, handed over to lead-115; send it nothing)',
    [lead]: 'Orchestrator (lead-115, patchy Harbor pane)',
    [other]: 'Router',
  } }));
  const env = cleanEnv({
    HARBOR_INBOX_DIR: inboxDir,
    HARBOR_USER_DATA_DIR: path.join(root, 'userdata'),
    HARBOR_SERVER_WS: 'ws://127.0.0.1:9/ws',
  });
  const longDir = path.join(root, 'long-lines');
  const send = (to, text, extra = []) => run(['send', '--to', to, '--from', 'tester', '--text', text, '--panes', panes, '--long-dir', longDir, ...extra], env);
  const sendFile = (to, text) => {
    const file = path.join(root, `m-${crypto.randomBytes(4).toString('hex')}.txt`);
    fs.writeFileSync(file, text);
    return run(['send', '--to', to, '--from', 'tester', '--file', file, '--panes', panes, '--long-dir', longDir], env);
  };
  const saved = () => (fs.existsSync(longDir) ? fs.readdirSync(longDir).filter((n) => n.endsWith('.txt')).sort() : []);
  return { root, lead, old, other, seen, send, sendFile, longDir, saved, panes, env };
}

const long = (n) => 'x'.repeat(n);
const verdict = (result) => JSON.parse(result.stdout.trim().split('\n').pop());

test('1,001 characters to the lead (--text) is refused, exit 1, nothing long delivered; the text is saved whole and the lead gets ONE pointer line', { timeout: 60000 }, async () => {
  const w = await world();
  const result = await w.send(w.lead, long(1001));
  assert.equal(result.signal, null, result.stderr);
  assert.equal(result.status, 1, `${result.stderr}\n${result.stdout}`);
  const v = verdict(result);
  assert.equal(v.ok, false);
  assert.ok(v.why.startsWith(REFUSAL), v.why);
  assert.ok(result.stderr.includes(REFUSAL), `stderr: ${result.stderr}`);
  const files = w.saved();
  assert.equal(files.length, 1, `saved: ${files}`);
  assert.match(files[0], /^\d{8}T\d{6}\d*Z-tester\.txt$/);
  const file = path.join(w.longDir, files[0]);
  assert.equal(fs.readFileSync(file, 'utf8'), long(1001), 'the saved text is whole');
  assert.equal(w.seen.frames.length, 1, 'exactly one line reached the lead');
  assert.equal(w.seen.frames[0].id, w.lead);
  const body = w.seen.frames[0].record.message.content;
  assert.ok(!body.includes('xxxxxxxxxx'), 'the long text itself reached the lead');
  assert.ok(body.includes(`\nLONG LINE from tester (1001 chars) saved: ${file}\n`), body);
  assert.ok(v.why.includes(file) && /one line next time/i.test(v.why) && /pointer/.test(v.why), v.why);
});

test('1,001 characters to the lead (--file) is refused too, saved by the trimmed count, pointer delivered', { timeout: 60000 }, async () => {
  const w = await world();
  const result = await w.sendFile(w.lead, `${long(1001)}\n\n`);
  assert.equal(result.status, 1, `${result.stderr}\n${result.stdout}`);
  assert.ok(verdict(result).why.startsWith(REFUSAL));
  assert.equal(w.saved().length, 1);
  assert.equal(w.seen.frames.length, 1);
  assert.match(w.seen.frames[0].record.message.content, /\nLONG LINE from tester \(1001 chars\) saved: /);
});

test('a pointer that cannot be delivered is a failure the caller sees: ok false, exit 1, says NOT delivered, the text is still saved', { timeout: 60000 }, async () => {
  const w = await world();
  fs.rmSync(path.join(w.env.HARBOR_INBOX_DIR, `${w.lead}.json`));   // the lead's inbox is gone and typing points at a dead port
  const result = await w.send(w.lead, long(1500));
  assert.equal(result.status, 1, `${result.stderr}\n${result.stdout}`);
  const v = verdict(result);
  assert.equal(v.ok, false);
  assert.ok(v.why.startsWith(REFUSAL), v.why);
  assert.match(v.why, /NOT delivered/);
  assert.ok(!/the lead got the pointer/i.test(v.why), v.why);
  assert.equal(w.saved().length, 1);
  assert.equal(w.seen.frames.length, 0);
});

test('the tool prunes itself: after the 506th long line only the newest 500 files remain', { timeout: 60000 }, async () => {
  const w = await world();
  fs.mkdirSync(w.longDir, { recursive: true });
  for (let i = 0; i < 505; i += 1) fs.writeFileSync(path.join(w.longDir, `20260101T0000${String(i).padStart(4, '0')}Z-old.txt`), `old ${i}`);
  const result = await w.send(w.lead, long(1100));
  assert.equal(result.status, 1, `${result.stderr}\n${result.stdout}`);
  const files = w.saved();
  assert.equal(files.length, 500);
  assert.ok(files.some((n) => n.endsWith('-tester.txt')), 'the new file was kept');
  assert.ok(!files.includes('20260101T00000000Z-old.txt'), 'the oldest was pruned');
  assert.ok(files.includes('20260101T00000504Z-old.txt'));
});

test('the count is the trimmed text: 1,000 characters with surrounding whitespace is delivered', { timeout: 60000 }, async () => {
  const w = await world();
  const result = await w.sendFile(w.lead, `\n  ${long(1000)}  \n\n`);
  assert.equal(result.status, 0, `${result.stderr}\n${result.stdout}`);
  assert.equal(verdict(result).ok, true, result.stdout);
  assert.equal(w.seen.frames.length, 1);
  assert.equal(w.saved().length, 0);
});

test('999 characters to the lead is delivered whole (no truncation)', { timeout: 60000 }, async () => {
  const w = await world();
  const result = await w.send(w.lead, long(999));
  assert.equal(result.status, 0, `${result.stderr}\n${result.stdout}`);
  assert.equal(verdict(result).delivered, true, result.stdout);
  assert.equal(w.seen.frames.length, 1);
  assert.equal(w.seen.frames[0].id, w.lead);
  assert.ok(w.seen.frames[0].record.message.content.includes(`\n${long(999)}`));
  assert.equal(w.saved().length, 0);
});

test('5,000 characters to a session that is not the lead is delivered whole', { timeout: 60000 }, async () => {
  const w = await world();
  const result = await w.send(w.other, long(5000));
  assert.equal(result.status, 0, `${result.stderr}\n${result.stdout}`);
  assert.equal(verdict(result).delivered, true, result.stdout);
  assert.equal(w.seen.frames.length, 1);
  assert.ok(w.seen.frames[0].record.message.content.includes(`\n${long(5000)}`));
  assert.equal(w.saved().length, 0);
});

test('Orchestrator-old is not the lead: 1,500 characters to it is not refused for length', { timeout: 60000 }, async () => {
  const w = await world();
  const result = await w.send(w.old, long(1500));
  assert.equal(result.status, 0, `${result.stderr}\n${result.stdout}`);
  assert.ok(!result.stdout.includes('lines to the lead'), result.stdout);
  assert.equal(w.seen.frames.length, 1);
  assert.equal(w.saved().length, 0);
});

test('a pointer whose delivery cannot be confirmed says "pointer sent, receipt NOT confirmed", never that the lead was sent it; still ok false, exit 1, text saved', { timeout: 90000 }, async () => {
  const w = await world({ quietLead: true });
  const result = await w.send(w.lead, long(1500));
  assert.equal(result.status, 1, `${result.stderr}\n${result.stdout}`);
  const v = verdict(result);
  assert.equal(v.ok, false);
  assert.equal(v.pointer, 'unconfirmed');
  assert.ok(v.why.startsWith(REFUSAL), v.why);
  assert.ok(v.why.includes('pointer sent, receipt NOT confirmed'), v.why);
  assert.ok(!/went to the lead|lead was sent a pointer/i.test(v.why), v.why);
  assert.equal(w.saved().length, 1);
  assert.equal(w.seen.frames.length, 1, 'the pointer line did reach the stub pipe once');
});
