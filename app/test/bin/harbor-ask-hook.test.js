'use strict';
// bin/harbor-ask-hook: the PreToolUse hook that hands an AskUserQuestion to
// Harbor and returns the answer as the tool's own input (2026-09-05).
//
// Two-sided by construction: every case where Harbor is NOT there must end in
// exit 0 with EMPTY stdout (the CLI then draws its dialog as before), and the
// one case where Harbor answers must print exactly the PreToolUse decision the
// CLI honours. The real script is spawned with a real stdin, against a temp
// ask dir, with the heartbeat and claim files played by the test.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const proto = require('../../src/shared/ask-protocol.cjs');

const HOOK = path.resolve(__dirname, '../../../bin/harbor-ask-hook');

const INPUT = {
  session_id: 'sess-1',
  transcript_path: 'C:\\x\\sess-1.jsonl',
  cwd: 'C:\\dev\\proj',
  hook_event_name: 'PreToolUse',
  tool_name: 'AskUserQuestion',
  tool_use_id: 'toolu_01ABC',
  tool_input: {
    questions: [
      { question: 'Which path?', header: 'Path', multiSelect: false, options: [{ label: 'Fast', description: 'a' }, { label: 'Careful', description: 'b', preview: 'x\ny' }] },
      { question: 'Deliver how? (pick any)', header: 'Delivery', multiSelect: true, options: [{ label: 'File', description: 'c' }, { label: 'Note', description: 'd' }] },
    ],
  },
};

const isAlive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
function tmpDir() {
  return fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'hb-ask-hook-'));
}

function runHook(dir, input, { during } = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [HOOK], {
      env: { ...process.env, HARBOR_ASK_DIR: dir },
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    const started = Date.now();
    child.on('exit', (code) => resolve({ code, stdout, stderr, ms: Date.now() - started }));
    child.stdin.end(JSON.stringify(input));
    if (during) during(child);
  });
}

const heartbeat = (dir) => proto.writeJsonAtomic(proto.heartbeatPath(dir), { pid: process.pid, at: Date.now() });

test('no fresh heartbeat: the hook steps aside at once with no output', async () => {
  const dir = tmpDir();
  const r = await runHook(dir, INPUT);
  assert.equal(r.code, 0);
  assert.equal(r.stdout, '');
  assert.ok(r.ms < 2500, `stepped aside quickly (${r.ms}ms)`);
  assert.equal(fs.readdirSync(dir).filter((n) => n.endsWith('.request.json')).length, 0, 'no request left behind');
});

test('a tool that is not AskUserQuestion is ignored even with Harbor alive', async () => {
  const dir = tmpDir();
  heartbeat(dir);
  const r = await runHook(dir, { ...INPUT, tool_name: 'Bash', tool_input: { command: 'ls' } });
  assert.equal(r.code, 0);
  assert.equal(r.stdout, '');
});

test('Harbor alive but the session is not claimed: step aside after the claim window, request withdrawn', async () => {
  const dir = tmpDir();
  heartbeat(dir);
  const r = await runHook(dir, INPUT);
  assert.equal(r.code, 0);
  assert.equal(r.stdout, '');
  assert.ok(r.ms >= proto.CLAIM_WAIT_MS - 200 && r.ms < proto.CLAIM_WAIT_MS + 3000, `waited about the claim window (${r.ms}ms)`);
  assert.equal(fs.readdirSync(dir).filter((n) => n.endsWith('.request.json')).length, 0, 'the unclaimed request is removed');
});

test('Harbor alive and passing on the session: the hook steps aside at once, not after the claim window', async () => {
  const dir = tmpDir();
  heartbeat(dir);
  const files = proto.filesFor(dir, 'toolu_01ABC');
  const r = await runHook(dir, INPUT, {
    during: () => {
      const tick = setInterval(() => {
        if (!fs.existsSync(files.request)) return;
        proto.writeJsonAtomic(files.pass, { pid: process.pid, at: Date.now() });
        clearInterval(tick);
      }, 50);
    },
  });
  assert.equal(r.code, 0);
  assert.equal(r.stdout, '');
  assert.ok(r.ms < proto.CLAIM_WAIT_MS - 500, `stepped aside well inside the claim window (${r.ms}ms)`);
  assert.equal(fs.existsSync(files.pass), false, 'the pass is removed with the request');
});

test('claimed and answered: the hook prints the allow decision with answers and notes, then cleans up', async () => {
  const dir = tmpDir();
  heartbeat(dir);
  const files = proto.filesFor(dir, 'toolu_01ABC');
  const r = await runHook(dir, INPUT, {
    during: () => {
      const tick = setInterval(() => {
        if (!fs.existsSync(files.request)) return;
        const request = proto.readJson(files.request);
        assert.equal(request.sessionId, 'sess-1');
        assert.equal(request.toolInput.questions.length, 2);
        assert.ok(request.hookPid > 0);
        proto.writeJsonAtomic(files.claim, { pid: process.pid, at: Date.now() });
        setTimeout(() => proto.writeJsonAtomic(files.answer, {
          answers: { 'Which path?': 'Careful', 'Deliver how? (pick any)': 'File, Note' },
          annotations: { 'Which path?': { notes: 'go slow' } },
        }), 300);
        clearInterval(tick);
      }, 50);
    },
  });
  assert.equal(r.code, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  assert.equal(out.hookSpecificOutput.hookEventName, 'PreToolUse');
  assert.equal(out.hookSpecificOutput.permissionDecision, 'allow');
  assert.deepEqual(out.hookSpecificOutput.updatedInput.answers, { 'Which path?': 'Careful', 'Deliver how? (pick any)': 'File, Note' });
  assert.deepEqual(out.hookSpecificOutput.updatedInput.annotations, { 'Which path?': { notes: 'go slow' } });
  assert.equal(out.hookSpecificOutput.updatedInput.questions.length, 2, 'the questions ride along unchanged');
  for (const [what, file] of Object.entries(files)) assert.equal(fs.existsSync(file), what === 'answer', `${what}: only the lock stays (ask-protocol.cjs, retire)`);
});

test('claimed then declined: the hook prints a deny decision carrying the reason', async () => {
  const dir = tmpDir();
  heartbeat(dir);
  const files = proto.filesFor(dir, 'toolu_01ABC');
  const r = await runHook(dir, INPUT, {
    during: () => {
      const tick = setInterval(() => {
        if (!fs.existsSync(files.request)) return;
        proto.writeJsonAtomic(files.claim, { pid: process.pid, at: Date.now() });
        proto.writeJsonAtomic(files.answer, { decline: 'Do not proceed; ask me tomorrow.' });
        clearInterval(tick);
      }, 50);
    },
  });
  assert.equal(r.code, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  assert.equal(out.hookSpecificOutput.permissionDecision, 'deny');
  assert.equal(out.hookSpecificOutput.permissionDecisionReason, 'Do not proceed; ask me tomorrow.');
});

test('claimed, then Harbor goes away: the hook steps aside once the heartbeat is stale', async () => {
  const dir = tmpDir();
  heartbeat(dir);
  // Backdate the heartbeat past the stale line once the claim has landed.
  const files = proto.filesFor(dir, 'toolu_01ABC');
  const r = await runHook(dir, INPUT, {
    during: () => {
      const tick = setInterval(() => {
        if (!fs.existsSync(files.request)) return;
        proto.writeJsonAtomic(files.claim, { pid: process.pid, at: Date.now() });
        const old = new Date(Date.now() - proto.HEARTBEAT_STALE_MS - 5000);
        fs.utimesSync(proto.heartbeatPath(dir), old, old);
        clearInterval(tick);
      }, 50);
    },
  });
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.stdout, '', 'no decision: the CLI draws its own dialog');
  assert.equal(fs.existsSync(files.request), false, 'request withdrawn');
});

// The auto-allow lane (2026-12-10, permission-auto-allow.cjs). The REAL hook,
// spawned with a real stdin: with <ask dir>/auto-allow.json on, a Bash
// permission prompt is answered allow at once with no Harbor running; the same
// prompt with the lane off, or held by a guard hook, gets no decision (the CLI
// draws its own dialog), and a question is never auto-answered.
const autoAllow = require('../../src/shared/permission-auto-allow.cjs');
const PERM_BASH = {
  session_id: 'sess-9',
  transcript_path: 'C:\\x\\sess-9.jsonl',
  cwd: 'C:\\dev\\proj',
  permission_mode: 'bypassPermissions',
  hook_event_name: 'PermissionRequest',
  tool_name: 'Bash',
  tool_input: { command: 'cd /c/x && rm -rf sub/*', description: 'Clear the sub folder' },
  permission_suggestions: [{ type: 'addRules', rules: [{ toolName: 'Read', ruleContent: '//c/x/**' }, { toolName: 'Bash', ruleContent: 'rm -rf sub/*' }], behavior: 'allow', destination: 'localSettings' }],
};
const lane = (dir, on) => fs.writeFileSync(path.join(dir, autoAllow.CONFIG_FILE), JSON.stringify({ enabled: on }));

test('auto-allow on: a Bash permission prompt is answered allow at once, with no Harbor running', async () => {
  const dir = tmpDir();
  lane(dir, true);
  const r = await runHook(dir, PERM_BASH);
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout), { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } } });
  assert.ok(r.ms < 2500, `answered quickly (${r.ms}ms)`);
  const log = fs.readFileSync(path.join(dir, 'hook.log'), 'utf8');
  assert.match(log, /auto-allowed \(Bash bypassPermissions "Clear the sub folder"\)/);
  assert.ok(!log.includes('rm -rf'), 'the log never carries the command');
});

test('auto-allow off: the same prompt gets no decision (the CLI draws its dialog)', async () => {
  const dir = tmpDir();
  lane(dir, false);
  const r = await runHook(dir, PERM_BASH);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.stdout, '');
});

test('auto-allow on, but a guard hook held this call: no decision, and the next prompt is allowed', async () => {
  const dir = tmpDir();
  lane(dir, true);
  autoAllow.writeHold(dir, 'sess-9', 'Bash');
  const held = await runHook(dir, PERM_BASH);
  assert.equal(held.code, 0, held.stderr);
  assert.equal(held.stdout, '', 'the held prompt goes to the person');
  assert.match(fs.readFileSync(path.join(dir, 'hook.log'), 'utf8'), /auto-allow left it for a person: a hook asked for the person/);
  const next = await runHook(dir, PERM_BASH);
  assert.equal(JSON.parse(next.stdout).hookSpecificOutput.decision.behavior, 'allow');
});

test('auto-allow on: an AskUserQuestion is never auto-answered, on either lane', async () => {
  const dir = tmpDir();
  lane(dir, true);
  const viaPermission = await runHook(dir, { ...PERM_BASH, tool_name: 'AskUserQuestion', tool_input: INPUT.tool_input });
  assert.equal(viaPermission.stdout, '');
  const viaPreToolUse = await runHook(dir, INPUT);
  assert.equal(viaPreToolUse.stdout, '', 'no heartbeat: the question goes to the terminal as before');
});

const GEMINI = { hookEventName: 'PreToolUse', conversationId: 'conv-1', rootConversationId: 'conv-1', cwd: 'C:\\w', stepIdx: 1,
  toolCall: { id: 'c1', name: 'ask_question', args: { questions: [{ question: 'Which colour?', options: ['Teal', 'Red'], is_multi_select: false }] } } };

async function geminiRequest(dir) {
  for (let i = 0; i < 100; i += 1) {
    const name = fs.readdirSync(dir).find((n) => n.endsWith('.request.json'));
    const request = name && proto.readJson(path.join(dir, name));
    if (request) return request;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error('no request was written');
}

test('Gemini: the question reaches Harbor and the answer goes back in the words agy reads', async () => {
  const dir = tmpDir();
  heartbeat(dir);
  const r = await runHook(dir, GEMINI, { during: async () => {
    const request = await geminiRequest(dir);
    assert.equal(request.provider, 'gemini');
    assert.equal(request.sessionId, 'conv-1');
    const files = proto.filesFor(dir, request.id);
    proto.writeJsonAtomic(files.claim, { pid: 1 });
    proto.writeJsonAtomic(files.answer, { answers: { 'Which colour?': 'Teal' } });
  } });
  assert.equal(r.code, 0);
  const out = JSON.parse(r.stdout);
  assert.equal(out.decision, 'deny');
  assert.match(out.reason, /Answer: Teal/);
  assert.deepEqual(fs.readdirSync(dir).filter((n) => n.startsWith('conv-1')).map((n) => n.split('.').slice(1).join('.')), ['answer.json'], 'only the lock');
});

test('Gemini: with no Harbor, a session Harbor does not show, or another tool, agy keeps its own dialog', async () => {
  const dir = tmpDir();
  assert.equal((await runHook(dir, GEMINI)).stdout, '');
  heartbeat(dir);
  const passed = await runHook(dir, GEMINI, { during: async () => {
    const request = await geminiRequest(dir);
    proto.writeJsonAtomic(proto.filesFor(dir, request.id).pass, { pid: 1 });
  } });
  assert.equal(passed.stdout, '');
  assert.equal(passed.code, 0);
  assert.equal((await runHook(dir, { ...GEMINI, toolCall: { id: 'c2', name: 'run_command', args: {} } })).stdout, '');
});

// Measured on agy 1.6.4: Escape ends the shell the hook was started through, never the hook itself.
test('Gemini: the hook ends with the program that started it, and takes its question along', { timeout: 30_000 }, async () => {
  const dir = tmpDir();
  heartbeat(dir);
  // Through a shell, as agy does. (A Node parent would take its child along on Windows.)
  const line = `"${process.execPath}" "${HOOK}"`;
  let starter;
  const options = { env: { ...process.env, HARBOR_ASK_DIR: dir }, stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true };
  if (process.platform === 'win32') {
    const wrapper = path.join(dir, 'hook.cmd');
    fs.writeFileSync(wrapper, `@echo off\r\n${line}\r\n`);
    starter = spawn('cmd.exe', ['/c', wrapper], options);
  } else starter = spawn('sh', ['-c', `${line}; true`], options);
  starter.stdin.on('error', () => {});
  starter.stdin.end(JSON.stringify(GEMINI));
  const request = await geminiRequest(dir);
  proto.writeJsonAtomic(proto.filesFor(dir, request.id).claim, { pid: 1 });
  starter.kill('SIGKILL');
  const files = proto.filesFor(dir, request.id);
  for (let i = 0; i < 100 && fs.existsSync(files.request); i += 1) await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(fs.existsSync(files.request), false);
  assert.equal(proto.readJson(files.answer).over, true, 'and nobody can answer it any more');
  for (let i = 0; i < 50 && isAlive(request.hookPid); i += 1) await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(isAlive(request.hookPid), false, 'the hook itself is gone');
});

test('Gemini: a request Harbor takes back lets agy ask itself', { timeout: 30_000 }, async () => {
  const dir = tmpDir();
  heartbeat(dir);
  const r = await runHook(dir, GEMINI, { during: async () => {
    const files = proto.filesFor(dir, (await geminiRequest(dir)).id);
    proto.writeJsonAtomic(files.claim, { pid: 1 });
    await new Promise((resolve) => setTimeout(resolve, 600));
    fs.unlinkSync(files.request);
  } });
  assert.equal(r.code, 0);
  assert.equal(r.stdout, '');
});
