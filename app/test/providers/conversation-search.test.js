'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const { randomUUID } = require('node:crypto');
const { realTmpDir } = require('../support/real-tmpdir.js');
const { zstdCompressSync } = require('node:zlib');
const { openIndex, readSearch } = require('../../src/main/conversation-search/store.cjs');
const { updateLog } = require('../../src/main/conversation-search/update.cjs');

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(realTmpDir(), 'harbor-find-'));
  const file = path.join(dir, 'index.db');
  const index = openIndex(file);
  const reader = readSearch(file);
  t.after(() => { reader.close(); index.close(); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); });
  function source(provider, entries, packed = false) {
    packed &&= Boolean(zstdCompressSync);
    const id = randomUUID(), log = path.join(dir, id + '.jsonl' + (packed ? '.zst' : ''));
    const text = entries.map(r => JSON.stringify(r) + '\n').join('');
    fs.writeFileSync(log, packed ? zstdCompressSync(Buffer.from(text)) : text);
    return { provider, sessionId: id, path: log };
  }
  const update = (log, options) => updateLog(index, log, options);
  const search = (q, more) => reader.search(q, more);
  return { dir, index, reader, source, update, search };
}
const time = '2026-09-26T10:20:30.456Z';
const said = text => ({ type: 'text', text });
const prompt = text => ({ type: 'user', timestamp: time, message: { role: 'user', content: text } });
const answer = (...parts) => ({ type: 'assistant', timestamp: time, message: { role: 'assistant', content: parts } });

test('only words in the thread are searchable, including uncut messages from all providers', async t => {
  const { source, update, search } = fixture(t);
  const logs = [
    source('claude', [
      { type: 'api-request', data: 'privateprobe' },
      { ...prompt('privateprobe'), isMeta: true },
      { ...prompt('privateprobe'), isCompactSummary: true },
      prompt([{ type: 'tool_result', content: 'privateprobe' }]),
      { type: 'queue-operation', operation: 'enqueue', content: 'repeated' },
      { ...prompt('repeated [sent from phone]'), promptSource: 'system', origin: { kind: 'plugin', name: 'harbor-input', asUser: true } },
      answer({ type: 'tool_use', input: 'privateprobe' }, { type: 'thinking', thinking: 'privateprobe' }, said('word '.repeat(8000) + 'The lighthouse is blue.'), said('Another sentence.')),
    ]),
    source('codex', [
      { type: 'response_item', payload: { type: 'message', content: [said('privateprobe')] } },
      { type: 'event_msg', payload: { type: 'user_message', message: 'locate the jetty' }, timestamp: time },
      { type: 'event_msg', payload: { type: 'item_completed', item: { type: 'AgentMessage', content: [said('The lighthouse is green.')] } }, timestamp: time },
    ], true),
    source('cursor', [
      { role: 'user', message: { content: [said('<user_query>look for boats</user_query>')] } },
      { role: 'assistant', timestamp: time, message: { content: [said('The lighthouse is red.'), { type: 'tool_result', content: 'privateprobe' }] } },
    ]),
    source('gemini', [
      { type: 'USER_INPUT', content: '<USER_REQUEST>check the sea</USER_REQUEST><ADDITIONAL_METADATA>privateprobe</ADDITIONAL_METADATA>', step_index: 3, created_at: time },
      { type: 'PLANNER_RESPONSE', content: 'The lighthouse is white.', thinking: 'privateprobe', created_at: time },
      { type: 'GENERIC', content: 'privateprobe', created_at: time },
    ]),
  ];
  for (const log of logs) await update(log);
  const hits = search('lighth').rows;
  assert.deepEqual(hits.map(r => r.provider).sort(), ['claude', 'codex', 'cursor', 'gemini']);
  for (const hit of hits) {
    assert.equal(hit.speaker, 'assistant');
    assert.equal(hit.at, Date.parse(time));
    assert.ok(hit.snippet.includes('lighthouse'));
    assert.equal(hit.sessionId, logs.find(l => l.provider === hit.provider).sessionId);
    assert.ok(hit.end > hit.start);
  }
  assert.equal(search('repeated').rows.length, 1);
  assert.equal(search('privateprobe').rows.length, 0);
  assert.equal(search('phone').rows.length, 0);
  for (const word of ['repeated', 'jetty', 'boats', 'sea']) assert.equal(search(word).rows[0].speaker, 'user');
  assert.equal(search('another sent').rows[0].part, 1);
  assert.equal(search('"lighthouse is green"').rows.length, 1);
  assert.equal(search('*** "" [ : (').rows.length, 0);
  assert.equal((await update(logs[1])).bytes, 0);
});

test('append resumes at the last complete record and truncation replaces stale words', async t => {
  const { source, update, search } = fixture(t);
  const log = source('claude', [prompt('early')]);
  const first = await update(log);
  assert.ok(first.bytes > 0);
  assert.equal((await update(log)).bytes, 0);
  const line = Buffer.from(JSON.stringify(answer(said('túnnel 💡')))+'\n');
  fs.appendFileSync(log.path, line.subarray(0, -6));
  await update(log);
  assert.equal(search('tunnel').rows.length, 0);
  fs.appendFileSync(log.path, line.subarray(-6));
  assert.equal((await update(log)).bytes, line.length);
  assert.equal(search('tunnel').rows[0].start, first.bytes);
  assert.equal(search('early').rows.length, 1);
  fs.writeFileSync(log.path, JSON.stringify(prompt('start again'))+'\n');
  await update(log);
  assert.equal(search('early').rows.length, 0);
  assert.equal(search('again').rows.length, 1);
});

test('a rewind retires the abandoned Gemini answers, even across an append', async t => {
  const { source, update, search } = fixture(t);
  const question = (content, step_index) => ({ type: 'USER_INPUT', content, step_index, created_at: time });
  const log = source('gemini', [question('first', 1), question('second', 3), { type: 'PLANNER_RESPONSE', content: 'discarded', step_index: 4 }]);
  await update(log);
  assert.equal(search('discarded').rows.length, 1);
  fs.appendFileSync(log.path, JSON.stringify(question('revised', 3))+'\n');
  await update(log);
  assert.equal(search('first').rows.length, 1);
  assert.equal(search('revised').rows.length, 1);
  assert.equal(search('discarded').rows.length + search('second').rows.length, 0);
});

test('keyset pages cover identical messages at the same time, and removal clears their postings', async t => {
  const { index, source, search, update } = fixture(t);
  const log = source('claude', Array.from({ length: 70 }, () => prompt('another trip')));
  await update(log);
  const results = [];
  let page;
  do {
    page = search('trip', { before: page?.next });
    results.push(...page.rows);
  } while (page.next);
  assert.equal(results.length, 70);
  assert.equal(new Set(results.map(r => r.start)).size, 70);
  index.remove(log.sessionId);
  assert.equal(search('trip').rows.length, 0);
  index.check();
});

test('a null inside a message does not cut off the text used to check a jump', async t => {
  const { reader, source, search, update } = fixture(t);
  const body = 'Pass the lighthouse.\0Turn before the breakwater.';
  const log = source('codex', [
    { type: 'event_msg', payload: { type: 'user_message', message: body }, timestamp: time },
  ], true);
  await update(log);
  const hit = search('breakwater').rows[0];
  assert.equal(reader.locate(hit.id, hit.sessionId, hit.match).body, body);
  assert.equal(reader.locate(hit.id, 'another conversation', hit.match), undefined);
  assert.match(hit.snippet, /breakwater/);
});

test('Claude queued human words occur once, with a native session reply in its own voice', async t => {
  const { source, update, search } = fixture(t);
  const log = source('claude', [
    { type: 'queue-operation', operation: 'enqueue', content: 'middle of the bridge', timestamp: time },
    { ...prompt('middle of the bridge'), promptSource: 'queued', origin: { kind: 'human' } },
    { type: 'queue-operation', operation: 'enqueue', timestamp: time,
      content: '<cross-session-message from-name="Runner">The bridge is finished.</cross-session-message>' },
    { ...prompt('The bridge is finished.'), origin: { kind: 'peer' }, isMeta: true },
    { type: 'queue-operation', operation: 'enqueue', content: '<task-notification>bridge</task-notification>' },
    { ...prompt('bridge'), promptSource: 'system' },
    { ...prompt('bridge'), promptSource: 'sdk' },
  ]);
  await update(log);
  assert.deepEqual(search('bridge').rows.map(h => h.speaker), ['worker', 'peer', 'user']);
  assert.equal(search('cross-session').rows.length, 0);
});

test('a repetitive answer produces a short excerpt around the actual phrase', async t => {
  const { source, search, update } = fixture(t);
  const body = 'By the shore. '.repeat(8000) + 'The shore light faces the sea. ' + 'x'.repeat(260000);
  await update(source('claude', [answer(said(body))]));
  const hit = search('"shore light"').rows[0];
  assert.match(hit.snippet, /The shore light faces the sea\./);
  assert.ok(hit.snippet.length < 300, 'only an excerpt travels on the wire');
  assert.equal(search('shore').rows.length, 1);
});

test('a tool result with accompanying text and shell output are not answers or questions', async t => {
  const { source, search, update } = fixture(t);
  await update(source('claude', [
    prompt('<bash-stdout>cattail</bash-stdout>'),
    prompt([said('<bash-stderr>cattail</bash-stderr>')]),
    prompt([{ type: 'tool_result', content: 'a receipt' }, said('cattail')]),
    { ...prompt([{ type: 'tool_result', content: 'a receipt' }, said('cattail')]), promptSource: 'queued', origin: { kind: 'human' } },
    prompt('I wrote <bash-stdout> as an example.'),
  ]));
  assert.equal(search('cattail').rows.length, 0);
  assert.equal(search('example').rows.length, 1);
});

test('joined words match adjacent tokens, including a prefix on the last one', async t => {
  const { source, search, update } = fixture(t);
  await update(source('claude', [
    prompt('I can’t find store.cjs or deep-water.'),
    prompt('I can find the store near cjs in deep cold water.'),
    prompt('I cancel t find the store in cjs.'),
  ]));
  for (const term of ["can't find", 'can’t fi', 'store.cj', 'deep-wa']) {
    const hits = search(term).rows;
    assert.equal(hits.length, 1, term);
    assert.match(hits[0].snippet, /can’t find/);
  }
  assert.equal(search('deep water').rows.length, 2);
});

test('a search result can walk both ways through messages in record order, inside this session only', async t => {
  const { source, search, update, reader } = fixture(t);
  const log = source('claude', [prompt('first'), answer(said('second'), said('third')), prompt('fourth')]);
  await update(log);
  await update(source('claude', [prompt('outside')]));
  const read = ref => reader.locate(ref.id, log.sessionId, ref.match);
  const hit = read(search('third').rows[0]);
  assert.equal(read(hit.previous).body, 'second');
  assert.equal(read(hit.next).body, 'fourth');
  assert.equal(read(read(hit.previous).previous).previous, null);
  assert.equal(read(hit.next).next, null);
});

test('Cursor keeps its real message time and falls back to Saved for missing or ambiguous clocks', async t => {
  const { source, update, dir, search } = fixture(t);
  const id = randomUUID();
  const home = path.join(dir, '.cursor');
  const dest = path.join(home, 'projects', 'fixture', 'agent-transcripts', id);
  const folder = path.join(home, 'chats', 'a'.repeat(32), id);
  for (const name of [dest, folder]) fs.mkdirSync(name, { recursive: true });
  const entry = (role, message) => ({ role, message: { content: [said(message)] } });
  const row = source('cursor', [entry('user', '<user_query>coral</user_query>'), entry('assistant', 'beach'),
    entry('assistant', 'breeze'), entry('assistant', 'coast'), { ...entry('assistant', 'rope'), timestamp: time }]);
  const log = { sessionId: id, path: path.join(dest, id + '.jsonl'), provider: 'cursor' };
  fs.renameSync(row.path, log.path);
  const clocks = new (require('node:sqlite').DatabaseSync)(path.join(folder, 'store.db'));
  t.after(() => { if (clocks.isOpen) clocks.close(); });
  clocks.exec('CREATE TABLE blobs (data BLOB)');
  const save = data => clocks.prepare('INSERT INTO blobs VALUES(?)').run(Uint8Array.from(data));
  const varint = n => n < 128 ? [n] : [n % 128 + 128, ...varint(Math.floor(n / 128))];
  const bytes = (k, b) => [...varint(k * 8 + 2), ...varint(b.length), ...b];
  const text = s => bytes(1, Buffer.from(s));
  const start = Date.parse(time);
  const reply = (s, n) => bytes(1, [...text(s), 16, ...varint(start + n)]);
  save([...text('coral'), ...bytes(2, Buffer.from('id')), ...varint(25 * 8), ...varint(start)]);
  save(reply('beach', 1000));
  save(reply('coast', 2000));
  save(reply('coast', 3000));
  save(reply('rope', 4000));
  save([10, 170, 128]);
  save(bytes(2, [...text('breeze'), 16, ...varint(start)]));
  clocks.close();
  await update(log);
  assert.equal(search('coral').rows[0].at, start);
  assert.equal(search('beach').rows[0].at, start + 1000);
  assert.equal(search('rope').rows[0].at, start);
  for (const word of ['breeze', 'coast']) {
    const [item] = search(word).rows;
    assert.equal(item.at, null);
    assert.ok(item.fileTime);
  }
});

test('current and legacy sender messages, worker requests, and user prompts remain distinguishable', async t => {
  const { source, search, update } = fixture(t);
  const typed = '[from: Lookout]\nCheck pier eight for sails.';
  const logs = [
    source('codex', [
      { type: 'event_msg', payload: { type: 'item_completed', item: { type: 'UserMessage', content: [said(typed)] } }, timestamp: time },
      { type: 'event_msg', payload: { type: 'user_message', message: typed }, timestamp: time },
    ]),
    source('cursor', [{ role: 'user', message: { content: [said('<user_query>' + typed + '</user_query>')] } }]),
    source('claude', [
      { ...prompt(typed), promptSource: 'sdk' },
      { ...prompt('Check the life jackets.'), promptSource: 'sdk' },
      { ...prompt('Private output.'), promptSource: 'sdk', isMeta: true },
      { ...prompt([said('Private output.'), { type: 'tool_result', content: 'Private output.' }]), promptSource: 'sdk' },
      { ...prompt('Private output.'), promptSource: 'system' },
      prompt('It is safe to leave port.'),
    ]),
    source('gemini', [{ type: 'USER_INPUT', content: '<USER_REQUEST>' + typed + '</USER_REQUEST>', step_index: 3, created_at: time }]),
  ];
  for (const log of logs) await update(log);
  const peers = search('pier eight').rows;
  assert.equal(peers.length, 5);
  assert.ok(peers.every(p => p.speaker === 'peer' && p.sender === 'Lookout' && !p.snippet.includes('[from:')));
  assert.equal(search('life jackets').rows[0].speaker, 'worker');
  assert.equal(search('safe to leave').rows[0].speaker, 'user');
  assert.equal(search('private output').rows.length, 0);
});

test('a message between sessions is found once, whether its queue entry had the words or not', async t => {
  const { source, search, update } = fixture(t);
  const wrapped = body => '<cross-session-message from-name="Lookout">\n' + body + '\n</cross-session-message>';
  const entry = body => ({ type: 'queue-operation', operation: 'enqueue', ...(body ? { content: wrapped(body) } : {}), timestamp: time });
  const read = body => ({ type: 'attachment', isMeta: true, timestamp: time, attachment: { type: 'queued_command', prompt: wrapped(body), origin: { kind: 'peer', name: 'Lookout' } } });
  const opened = body => ({ ...prompt('Another Claude session sent a message:\n' + wrapped(body)), isMeta: true, origin: { kind: 'peer', name: 'Lookout' } });
  await update(source('claude', [entry(), read('Anchor at dawn.'), entry(), opened('Raise the lantern.')]));
  await update(source('claude', [entry('Mind the reef.'), read('Mind the reef.'), entry('Lower the boat.'), opened('Lower the boat.')]));
  for (const words of ['anchor dawn', 'raise lantern', 'mind reef', 'lower boat']) {
    const rows = search(words).rows;
    assert.deepEqual(rows.map(r => [r.speaker, r.sender]), [['peer', 'Lookout']], words);
  }
});

test('a selected queued delivery has one bubble, and a distinct repeat still has its own', async t => {
  const { createTranscriptProvider } = require('../../src/main/providers/transcript.js');
  const { source, search, update, reader } = fixture(t);
  for (const attach of [false, true]) {
    const text = attach ? 'Turn to starboard' : 'Look to port';
    const log = source('claude', [
      prompt(text), answer(said('Is that final?')),
      { type: 'queue-operation', operation: 'enqueue', content: text, timestamp: time },
      { type: 'queue-operation', operation: attach ? 'remove' : 'dequeue', content: text, timestamp: time },
      attach ? { type: 'attachment', attachment: { type: 'queued_command', prompt: text }, timestamp: time } :
        { ...prompt(text), promptSource: 'queued', origin: { kind: 'human' } },
      answer(said('All set.')),
    ]);
    await update(log);
    const hits = search(text).rows;
    assert.equal(hits.length, 2);
    const provider = createTranscriptProvider({
      getSessionMeta: async () => ({ path: log.path, provider: 'claude' }),
      messageLocation: (session, hit) => reader.locate(hit.id, session, hit.match),
    });
    try {
      let blocks;
      provider.emitter.on('update', update => { if (update.replace) blocks = update.replace; });
      assert.ok((await provider.open(log.sessionId)).ok);
      const context = await provider.messages({ sessionId: log.sessionId, hit: hits[0] });
      assert.ok(context.ok);
      assert.equal(context.blocks.filter(b => b.text === text).length, 2);
      assert.ok(context.sourceKey);
      const queued = blocks.find(b => b.queued && b.text === text);
      assert.equal(context.sourceKey, queued.key);
    } finally { provider.closeAll(); }
  }
});

test('a reply between a queued prompt and its receipt does not show it twice or as waiting', async t => {
  const { createTranscriptProvider } = require('../../src/main/providers/transcript.js');
  const { source, search, update, reader } = fixture(t);
  const text = 'Take a second crossing.';
  const log = source('claude', [
    prompt('Look at the tide.'),
    { type: 'queue-operation', operation: 'enqueue', content: text, timestamp: time },
    answer(said('Clear for departure.')),
    { type: 'queue-operation', operation: 'dequeue', timestamp: time },
    { ...prompt(text), promptSource: 'queued', origin: { kind: 'human' } },
    answer(said('On our way.')),
    { type: 'queue-operation', operation: 'enqueue', timestamp: time,
      content: '<cross-session-message from-name="Lookout">Clear for boarding.</cross-session-message>' },
    { type: 'queue-operation', operation: 'dequeue', timestamp: time },
  ]);
  await update(log);
  const provider = createTranscriptProvider({ getSessionMeta: async () => ({ path: log.path }),
    messageLocation: (session, hit) => reader.locate(hit.id, session, hit.match) });
  try {
    await provider.open(log.sessionId);
    for (const q of ['departure', 'second crossing', 'clear for boarding']) {
      const [hit] = search(q).rows;
      const page = await provider.messages({ sessionId: log.sessionId, hit });
      assert.equal(page.ok, true);
      assert.equal(page.blocks.filter(b => b.text === text).length, 1);
      assert.equal(page.blocks.filter(b => b.peerFrom === 'Lookout').length, 1);
      assert.equal(page.blocks.some(b => b.queueState === 'waiting'), false);
    }
  } finally { provider.closeAll(); }
});

test('a clipped surrogate in a question cannot invalidate the correct matching turn', async t => {
  const { createTranscriptProvider } = require('../../src/main/providers/transcript.js');
  const { source, search, update, reader } = fixture(t);
  const log = source('claude', [prompt('Board the ferry \uD83D')]);
  await update(log);
  const provider = createTranscriptProvider({ getSessionMeta: async () => ({ path: log.path }),
    messageLocation: (session, hit) => reader.locate(hit.id, session, hit.match) });
  try {
    await provider.open(log.sessionId);
    const [hit] = search('ferry').rows;
    const page = await provider.messages({ sessionId: log.sessionId, hit });
    assert.equal(page.ok, true);
    assert.equal(page.blocks.find(b => b.key === 'selected-message').text, 'Board the ferry \uD83D');
  } finally { provider.closeAll(); }
});

test('reading a sender separately for search preserves the saved first prompt and session title', async t => {
  const { createProviderHistory } = require('../../src/main/providers/provider-history.js');
  const { randomUUID } = require('node:crypto');
  const { dir } = fixture(t);
  const roots = { codexRoot: path.join(dir, 'rollouts'), cursorRoot: path.join(dir, 'projects') };
  const codex = randomUUID(), cursor = randomUUID();
  const typed = '[from: Watch]\nBring the red pennant.';
  const first = '[from: Watch] Bring the red pennant.';
  const log = (file, lines) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, lines.map(line => JSON.stringify(line) + '\n').join(''));
  };
  log(path.join(roots.codexRoot, '2026/09/26', 'rollout-2026-09-26T10-20-30-' + codex + '.jsonl'), [
    { type: 'session_meta', timestamp: time, payload: { session_id: codex, cwd: dir } },
    { type: 'event_msg', timestamp: time, payload: { type: 'item_completed', item: { type: 'UserMessage', content: [said(typed)] } } },
  ]);
  log(path.join(roots.cursorRoot, 'dock', 'agent-transcripts', cursor, cursor + '.jsonl'), [
    { role: 'user', message: { content: [said('<user_query>' + typed + '</user_query>')] } },
  ]);
  const history = createProviderHistory(roots);
  const sessions = await history.listSessions();
  for (const id of [codex, cursor]) {
    const row = sessions.find(item => item.id === id);
    assert.ok(row);
    assert.equal(row.firstPrompt, first);
    assert.equal(row.title, first);
  }
});


test('short word pairs preserve the exact phrase across separators and reject gaps', async t => {
  const { source, update, search, index } = fixture(t);
  const { phraseQuery } = require('../../src/main/conversation-search/phrases.cjs');
  const log = source('claude', [
    prompt('The quick brown fox.'),
    prompt('Thé, Quick-BROWN fox.'),
    prompt('the quick quick brown fox'),
    prompt('the quick 42 quick brown fox'),
    prompt('the quick quick barrier quick brown fox'),
    prompt('the quick 🐚 brown fox'),
    prompt('the quick quick water QUICK QUICK BROWN fox'),
    prompt('the quick brown\u0000fox'),
    prompt('word word word'),
    prompt('word word'),
    prompt('A longer lighthouse beam.'),
    prompt('A long passage about light.'),
  ]);
  await update(log);
  assert.ok(phraseQuery('"The quick brown fox"'));
  for (const term of ['"lighthouse beam"', '"quick" fox', 'quick brown', '"quick"', '""', '"brown 2"', 'Résumé', 'a.b']) {
    assert.equal(phraseQuery(term), null);
  }
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(path.join(path.dirname(log.path), 'index.db'), { readOnly: true });
  const normal = db.prepare('SELECT rowid FROM speech WHERE speech MATCH ? ORDER BY rowid DESC');
  for (const query of ['"the quick brown fox"', '"quick brown"', '"word word"', '"word word word"',
    '"the quick quick brown"', '"the quick quick quick brown fox"', '"the quick the quick"', '"quick quick"']) {
    assert.deepEqual(search(query).rows.map(h => h.id), normal.all(query).map(r => r.rowid), query);
  }
  db.close();
  assert.equal(search('"the quick brown fox"').rows.length, 3);
  assert.equal(search('"word word word"').rows.length, 1);
  assert.equal(search('"lighthouse beam"').rows.length, 1);
  fs.writeFileSync(log.path, JSON.stringify(prompt('A new day.')) + '\n');
  await update(log);
  assert.equal(search('"the quick brown fox"').rows.length, 0);
  assert.equal(search('"new day"').rows.length, 1);
  index.check();
});
