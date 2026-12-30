'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { until } = require('../support/until.js');
const {
  createArtifactsProvider,
  createServeAllowlist,
  extractCandidates,
  barePaths,
  artifactKind,
  isExcluded,
} = require('../../src/main/providers/artifacts.js');

// THESE RUN ON EVERY PLATFORM, which is the whole point of them existing.
// The serve allowlist answering false for every artifact is what took the Files
// view down on Windows, and neither the old rule nor its old spec could be
// asked about a platform other than the host's — so the Linux gate, which is
// the only gate, could not have caught it even in principle. Driving the path
// flavour explicitly is the same correction project-label.cjs got on
// 2026-08-12; a `path.win32` case fails on a Linux runner against the old rule.
for (const [label, pathImpl, fixture] of [
  ['win32', path.win32, {
    report: 'C:\\dev\\out\\report.html',
    sibling: 'C:\\dev\\out\\chart.png',
    urlSpelling: 'C:/dev/out/report.html',
    outsider: 'C:\\Windows\\System32\\config\\SAM',
    traversal: 'C:\\dev\\out\\..\\..\\Windows\\System32\\config\\SAM',
  }],
  ['posix', path.posix, {
    report: '/home/you/out/report.html',
    sibling: '/home/you/out/chart.png',
    urlSpelling: '/home/you/out/report.html',
    outsider: '/etc/passwd',
    traversal: '/home/you/out/../../../etc/passwd',
  }],
]) {
  test(`serve allowlist: ${label} paths are allowed in every spelling of themselves`, () => {
    const allowlist = createServeAllowlist(pathImpl);
    allowlist.set([fixture.report]);

    // The indexed file, and the sibling assets an HTML artifact references.
    assert.equal(allowlist.allows(fixture.report), true, 'the indexed artifact');
    assert.equal(allowlist.allows(fixture.sibling), true, 'a sibling asset');
    // THE REGRESSION: a URL round trip hands the handler the '/' spelling, and
    // on win32 the old rule normalised that to backslashes and compared it
    // against a set holding something else, so this was false for everything.
    assert.equal(allowlist.allows(fixture.urlSpelling), true, 'the URL round-trip spelling');
  });

  test(`serve allowlist: ${label} refuses anything outside the indexed set`, () => {
    const allowlist = createServeAllowlist(pathImpl);
    allowlist.set([fixture.report]);
    assert.equal(allowlist.allows(fixture.outsider), false, 'an unrelated file');
    assert.equal(allowlist.allows(fixture.traversal), false, 'a traversal out of a served directory');
    assert.equal(allowlist.allows(''), false);
    assert.equal(allowlist.allows(null), false);
    assert.equal(allowlist.allows(`${fixture.report}\0.png`), false, 'a NUL-spliced path');
  });

  test(`serve allowlist: ${label} collapses the two spellings of one file`, () => {
    // The index keys on this, so a file named both ways in a transcript
    // produces ONE artifact rather than two cards on the same bytes.
    const allowlist = createServeAllowlist(pathImpl);
    assert.equal(allowlist.canonical(fixture.report), allowlist.canonical(fixture.urlSpelling));
  });
}

function line(obj) { return `${JSON.stringify(obj)}\n`; }

test('extractCandidates finds a Write file_path (JSON string, spaces allowed)', () => {
  const raw = JSON.stringify({
    type: 'assistant',
    message: { content: [{ type: 'tool_use', name: 'Write', input: { file_path: '/home/you/Sync/Claude/Outputs/Foo Bar/report.html', content: 'x' } }] },
  });
  assert.deepEqual(extractCandidates(raw), ['/home/you/Sync/Claude/Outputs/Foo Bar/report.html']);
});

test('extractCandidates finds bare and single-quoted paths in Bash commands', () => {
  const raw = JSON.stringify({
    message: { content: [{ type: 'tool_use', name: 'Bash', input: { command: "python3 render.py -o /tmp/out/chart.png && cp /tmp/out/chart.png '/home/you/dev/demo/final chart.png'" } }] },
  });
  const found = extractCandidates(raw);
  assert.ok(found.includes('/tmp/out/chart.png'));
  assert.ok(found.includes('/home/you/dev/demo/final chart.png'));
});

test('extractCandidates ignores base64 payloads and non-viewable extensions', () => {
  const b64 = 'aGVsbG8vd29ybGQ+cGF0aHMvZmFrZQ=='.repeat(20);
  const raw = JSON.stringify({ data: b64, other: '/home/you/dev/x/notes.txt' });
  assert.deepEqual(extractCandidates(raw), []);
});

// THE 18.5 S STALL (2026-10-21 audit). The bare shape was one regex over the
// raw line, and a '/'-rich run with no extension made it rescan the rest of the
// run from every later '/'. A 1.3 MB pasted screenshot's base64 record held
// harbor-server's event loop for 18.5 s and found nothing. Two sides: the new
// tokenizer answers exactly what that regex answered (the oracle below IS the
// old pattern), and it answers in linear time.
const OLD_BARE_PATH_RE = /(?:\/[^\/\0"'\\\s]+)+\.(?:html?|png|jpe?g|gif|webp|svg|pdf|mp4|webm)\b/gi;

test('the bare-path tokenizer finds exactly what the old single regex found', () => {
  let seed = 20261021;
  const rand = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
  const pieces = ['/', '/', '//', 'a', 'Bc', '9', '.', '.png', '.PNG', '.html', '.htm', '.htmlx', '.jpeg', 'x.pdf',
    '.mp4', '-', '_', ' ', '"', "'", '\\', ':', 'C:', '\0', '\n', 'file:///', 'https://', '+', '=', 'é'];
  for (let i = 0; i < 6000; i += 1) {
    let s = '';
    const n = Math.floor(rand() * 24);
    for (let j = 0; j < n; j += 1) s += pieces[Math.floor(rand() * pieces.length)];
    assert.deepEqual(barePaths(s), [...s.matchAll(OLD_BARE_PATH_RE)].map((m) => m[0]), JSON.stringify(s));
  }
});

test('a slash-rich base64 image record is scanned in linear time, and a path beside it is still found', () => {
  // The audit's shape: a '/' every 64 characters and never a '.'. 1 MiB took
  // the old regex about 11 s.
  const data = `${'A'.repeat(63)}/`.repeat(16 * 1024);
  const record = JSON.stringify({ type: 'user', message: { content: [
    { type: 'image', source: { type: 'base64', media_type: 'image/png', data } },
    { type: 'text', text: 'saved it to /home/you/dev/demo/out/report.png for you' },
  ] } });
  const started = performance.now();
  const found = extractCandidates(record);
  const elapsed = performance.now() - started;
  assert.deepEqual(found, ['/home/you/dev/demo/out/report.png']);
  assert.ok(elapsed < 1000, `1 MiB of slash-rich base64 took ${Math.round(elapsed)} ms`);
});

test('slash-rich text that is not base64 reaches the tokenizer and is linear too', () => {
  // '-' breaks every base64 run, so the blob filter leaves this alone and the
  // tokenizer itself must be linear. 256 KiB took the old regex about 5 s.
  const text = 'seg-ment/'.repeat(29_000);
  const raw = JSON.stringify({ type: 'tool_result', content: `${text} then C:/dev/x/final.pdf` });
  const started = performance.now();
  const found = extractCandidates(raw);
  const elapsed = performance.now() - started;
  assert.deepEqual(found, ['C:/dev/x/final.pdf']);
  assert.ok(elapsed < 1000, `256 KiB of extensionless segments took ${Math.round(elapsed)} ms`);
});

test('exclusion rules: build output, VCS, caches, config homes, scratchpads', () => {
  for (const bad of [
    '/home/you/dev/harbor/app/dist/index.html',
    '/home/you/dev/harbor/node_modules/x/logo.svg',
    '/home/you/dev/harbor/.git/img.png',
    '/home/you/.cache/harbor/clipboard-images/shot.png',
    '/home/you/.claude/projects/x/img.png',
    '/tmp/claude-1000/x/scratchpad/probe.png',
  ]) {
    assert.equal(isExcluded(bad), true, bad);
  }
  assert.equal(isExcluded('/home/you/dev/demo/report.html'), false);
});

test('extractCandidates finds a WINDOWS Write file_path, spaces and all', () => {
  // The primary signal this module is built on, in the spelling a Windows host
  // records it. POSIX-only extraction found none of these, which is why the
  // Files view on Windows was showing an accidental subset of the real work.
  const raw = JSON.stringify({
    type: 'assistant',
    message: { content: [{ type: 'tool_use', name: 'Write', input: { file_path: 'C:\\dev\\Census Files\\report.html', content: 'x' } }] },
  });
  assert.deepEqual(extractCandidates(raw), ['C:\\dev\\Census Files\\report.html']);
});

test('extractCandidates finds windows paths embedded in a Bash command, both separators', () => {
  const raw = JSON.stringify({
    message: { content: [{ type: 'tool_use', name: 'Bash', input: { command: 'magick C:\\dev\\a\\chart.png -resize 50% C:/dev/a/out.png' } }] },
  });
  const found = extractCandidates(raw);
  assert.ok(found.includes('C:\\dev\\a\\chart.png'), `backslash form missing: ${JSON.stringify(found)}`);
  assert.ok(found.includes('C:/dev/a/out.png'), `forward-slash form missing: ${JSON.stringify(found)}`);
  // The forward-slash windows path also matches the POSIX bare regex from its
  // first '/', and that fragment must not survive as a second candidate.
  assert.ok(!found.includes('/dev/a/out.png'), `posix fragment leaked: ${JSON.stringify(found)}`);
});

test('extractCandidates finds a SINGLE-QUOTED spaced windows path in a shell command', () => {
  // The missing twin of the POSIX quoted shape (live-caught 2026-08-30): a
  // PowerShell delivery like Copy-Item 'C:\dev\Surveys\Exit Interviews\x.pdf'
  // yielded ZERO candidates, so the whole project never appeared in the Files
  // view. The quotes bound the path, so spaces are allowed.
  const raw = JSON.stringify({
    message: { content: [{ type: 'tool_use', name: 'Bash', input: { command: "Copy-Item 'C:\\dev\\Surveys\\Exit Interviews\\Exit Interview Process Blueprint.pdf' 'C:\\dev\\out\\'" } }] },
  });
  assert.deepEqual(extractCandidates(raw), ['C:\\dev\\Surveys\\Exit Interviews\\Exit Interview Process Blueprint.pdf']);
});

test('extractCandidates finds the same quoted shape with forward slashes', () => {
  const raw = JSON.stringify({
    message: { content: [{ type: 'tool_use', name: 'Bash', input: { command: "open 'C:/dev/Surveys/Exit Interviews/paragap-compare.png'" } }] },
  });
  const found = extractCandidates(raw);
  assert.ok(found.includes('C:/dev/Surveys/Exit Interviews/paragap-compare.png'), `forward-slash quoted form missing: ${JSON.stringify(found)}`);
});

test('extractCandidates finds a DOUBLE-QUOTED spaced windows path embedded in a command', () => {
  // Inside a JSON transcript line the embedded double quotes arrive escaped
  // (\" ... \"), which the whole-string WIN_JSON shape deliberately cannot
  // match. The escaped-quote form has to be its own shape.
  const raw = JSON.stringify({
    message: { content: [{ type: 'tool_use', name: 'Bash', input: { command: 'Copy-Item "C:\\dev\\Exit Interviews\\Blueprint Final.pdf" C:\\dev\\out' } }] },
  });
  assert.deepEqual(extractCandidates(raw), ['C:\\dev\\Exit Interviews\\Blueprint Final.pdf']);
});

test('a single-quoted windows path with no viewable extension yields nothing', () => {
  const raw = JSON.stringify({
    message: { content: [{ type: 'tool_use', name: 'Bash', input: { command: "type 'C:\\dev\\Exit Interviews\\notes.txt'" } }] },
  });
  assert.deepEqual(extractCandidates(raw), []);
});

test('a windows session scratchpad is excluded, exactly like the posix one', () => {
  // Same rule, both spellings: a scratchpad holds throwaway probe renders.
  assert.equal(isExcluded('C:\\Users\\you\\AppData\\Local\\Temp\\claude\\C--dev-harbor\\9b33-2ba5\\scratchpad\\probe.png'), true);
  assert.equal(isExcluded('/tmp/claude-1000/x/scratchpad/probe.png'), true);
  // And the windows spelling of every other exclusion.
  assert.equal(isExcluded('C:\\dev\\harbor\\node_modules\\x\\logo.svg'), true);
  assert.equal(isExcluded('C:\\dev\\harbor\\app\\dist\\index.html'), true);
  assert.equal(isExcluded('C:\\Users\\you\\.claude\\projects\\x\\img.png'), true);
  // A real deliverable that merely lives on a drive is not excluded.
  assert.equal(isExcluded('C:\\dev\\demo\\report.html'), false);
});

test('artifactKind classifies extensions', () => {
  assert.equal(artifactKind('/a/b.html'), 'html');
  assert.equal(artifactKind('/a/b.PNG'), 'image');
  assert.equal(artifactKind('/a/b.pdf'), 'pdf');
  assert.equal(artifactKind('/a/b.mp4'), 'video');
  assert.equal(artifactKind('/a/b.txt'), null);
});

test('provider lists produced files, drops read-only mentions and dead paths, serves siblings', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'harbor-artifacts-'));
  const projectsRoot = path.join(tmp, 'projects');
  const projectDir = path.join(projectsRoot, '-home-you-dev-demo');
  fs.mkdirSync(projectDir, { recursive: true });
  const outDir = path.join(tmp, 'out');
  fs.mkdirSync(outDir, { recursive: true });

  const produced = path.join(outDir, 'report.html');
  fs.writeFileSync(produced, '<h1>report</h1>');
  const sibling = path.join(outDir, 'chart.png');
  fs.writeFileSync(sibling, 'png');
  const preExisting = path.join(outDir, 'old-photo.png');
  fs.writeFileSync(preExisting, 'old');
  const old = Date.now() / 1000 - 60 * 60 * 24 * 30;
  fs.utimesSync(preExisting, old, old);

  const sessionStart = new Date(Date.now() - 60 * 60 * 1000).toISOString();
  fs.writeFileSync(path.join(projectDir, 'sess-abc.jsonl'), [
    line({ type: 'user', timestamp: sessionStart, cwd: '/home/you/dev/demo', message: { content: 'make me a report' } }),
    line({ type: 'assistant', timestamp: sessionStart, message: { content: [{ type: 'tool_use', name: 'Write', input: { file_path: produced, content: 'x' } }] } }),
    line({ type: 'assistant', timestamp: sessionStart, message: { content: [{ type: 'tool_use', name: 'Read', input: { file_path: preExisting } }] } }),
    line({ type: 'assistant', timestamp: sessionStart, message: { content: [{ type: 'tool_use', name: 'Bash', input: { command: `ls ${path.join(outDir, 'missing.png')}` } }] } }),
  ].join(''));

  const provider = createArtifactsProvider({
    roots: [projectsRoot],
    cacheFile: path.join(tmp, 'cache.json'),
    getSessionLabel: (id) => { assert.equal(id, 'sess-abc'); return { title: 'Synthetic headless report', project: 'Sample project' }; },
  });
  const { ok, artifacts } = await provider.list();
  assert.equal(ok, true);
  assert.deepEqual(artifacts.map((a) => a.path), [produced]);
  assert.equal(artifacts[0].kind, 'html');
  assert.equal(artifacts[0].sessionId, 'sess-abc');
  assert.equal(artifacts[0].cwd, '/home/you/dev/demo');
  assert.equal(artifacts[0].sessionTitle, 'Synthetic headless report', 'Files retain source labels without a rail row');
  assert.equal(artifacts[0].sessionProject, 'Sample project');

  // Serve allowlist: the artifact, its sibling assets, nothing else.
  assert.equal(provider.isServable(produced), true);
  assert.equal(provider.isServable(sibling), true);
  assert.equal(provider.isServable('/etc/passwd'), false);
  assert.equal(provider.isServable(`${outDir}/../../etc/passwd`), false);

  // THE INVARIANT THE FILES VIEW RESTS ON: anything the provider lists, it
  // will also serve. Both halves were true on Linux and the second was false
  // for EVERY artifact on Windows (the index held the raw '/dev/x.png'
  // spelling; isServable compared a path.normalize'd '\dev\x.png'), so the
  // scheme 403'd every image, iframe and PDF and artifacts:thumb refused
  // before generating a single preview. State the contract, not one side.
  for (const artifact of artifacts) {
    assert.equal(provider.isServable(artifact.path), true, `listed but not servable: ${artifact.path}`);
    assert.equal(path.isAbsolute(artifact.path), true, `not absolute: ${artifact.path}`);
    assert.equal(artifact.path, path.resolve(artifact.path), `not canonical: ${artifact.path}`);
  }
  // Any equivalent spelling of an indexed path is servable, because both sides
  // canonicalize. A URL round-trip hands the handler the '/' spelling.
  assert.equal(provider.isServable(produced.replace(/\\/g, '/')), true);

  // Second list reuses the cache (transcript unchanged) and still verifies
  // existence fresh: deleting the artifact drops it.
  fs.rmSync(produced);
  const again = await provider.list();
  assert.deepEqual(again.artifacts, []);
});

test('a session that only READ an old image never claims it as output', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'harbor-artifacts-'));
  const projectsRoot = path.join(tmp, 'projects');
  const projectDir = path.join(projectsRoot, '-home-x');
  fs.mkdirSync(projectDir, { recursive: true });
  const oldImage = path.join(tmp, 'legacy.png');
  fs.writeFileSync(oldImage, 'x');
  const old = Date.now() / 1000 - 60 * 60 * 24 * 365;
  fs.utimesSync(oldImage, old, old);
  fs.writeFileSync(path.join(projectDir, 'sess-read.jsonl'), line({
    timestamp: new Date().toISOString(),
    cwd: '/home/x',
    message: { content: [{ type: 'tool_use', name: 'Read', input: { file_path: oldImage } }] },
  }));
  const provider = createArtifactsProvider({ roots: [projectsRoot], cacheFile: path.join(tmp, 'c.json') });
  const { artifacts } = await provider.list();
  assert.deepEqual(artifacts, []);
});

test('a warm disk cache serves instantly, with existence still fresh, and the parse refresh lands later', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'harbor-artifacts-'));
  const projectsRoot = path.join(tmp, 'projects');
  const projectDir = path.join(projectsRoot, '-home-x');
  fs.mkdirSync(projectDir, { recursive: true });
  const produced = path.join(tmp, 'made.html');
  fs.writeFileSync(produced, '<h1>x</h1>');
  const sessionStart = new Date(Date.now() - 60 * 60 * 1000).toISOString();
  const transcript = path.join(projectDir, 'sess-warm.jsonl');
  fs.writeFileSync(transcript, line({
    type: 'assistant', timestamp: sessionStart, cwd: '/home/x',
    message: { content: [{ type: 'tool_use', name: 'Write', input: { file_path: produced, content: 'x' } }] },
  }));
  const cacheFile = path.join(tmp, 'cache.json');

  const first = createArtifactsProvider({ roots: [projectsRoot], cacheFile });
  const seeded = await first.list();
  assert.deepEqual(seeded.artifacts.map((a) => a.path), [produced]);

  // Second provider over the SAME cache file, with the transcript DELETED: a
  // blocking re-parse would find nothing, so the artifact appearing on the
  // FIRST call proves the disk cache was served without waiting on a parse.
  fs.rmSync(transcript);
  let clock = Date.now();
  const second = createArtifactsProvider({ roots: [projectsRoot], cacheFile, now: () => clock });
  const served = await second.list();
  assert.deepEqual(served.artifacts.map((a) => a.path), [produced]);

  // Existence is verified fresh even on the stale path: delete the artifact
  // itself and the very next call drops it, no parse required.
  fs.rmSync(produced);
  const gone = await second.list();
  assert.deepEqual(gone.artifacts, []);

  // And the background refresh converges: past the staleness window, the
  // deleted transcript leaves the candidate set on the next collection, so a
  // recreated artifact file must NOT come back (its only mention is gone).
  fs.writeFileSync(produced, '<h1>back</h1>');
  clock += 61_000;
  const deadline = Date.now() + 5_000;
  let after = await second.list();
  while (after.artifacts.length && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    after = await second.list();
  }
  assert.deepEqual(after.artifacts, []);
});

// ONE STAT PER FILE THAT CAN HAVE CHANGED (2026-11-06). Every list() used to
// stat every candidate in the window one at a time (30,674 paths and 7.1 s on
// one machine, every 5 s while the Files view is open). These count the
// stats a list() makes and pin each reason a path is still checked.
function countStats() {
  const fsp = require('node:fs/promises');
  const original = fsp.stat;
  const seen = [];
  fsp.stat = (target, ...rest) => { seen.push(String(target)); return original.call(fsp, target, ...rest); };
  return { seen, restore: () => { fsp.stat = original; } };
}

function manyArtifactsFixture(count) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'harbor-artifacts-stat-'));
  const projectsRoot = path.join(tmp, 'projects');
  const projectDir = path.join(projectsRoot, '-home-x');
  fs.mkdirSync(projectDir, { recursive: true });
  const outDir = path.join(tmp, 'out');
  fs.mkdirSync(outDir, { recursive: true });
  const sessionStart = new Date(Date.now() - 60 * 60 * 1000).toISOString();
  const files = [];
  const lines = [];
  for (let i = 0; i < count; i += 1) {
    const file = path.join(outDir, `page-${i}.html`);
    fs.writeFileSync(file, `<h1>${i}</h1>`);
    files.push(file);
    lines.push(line({ type: 'assistant', timestamp: sessionStart, cwd: '/home/x', message: { content: [{ type: 'tool_use', name: 'Write', input: { file_path: file, content: 'x' } }] } }));
  }
  const transcript = path.join(projectDir, 'sess-many.jsonl');
  fs.writeFileSync(transcript, lines.join(''));
  return { tmp, projectsRoot, outDir, files, transcript, sessionStart };
}

test('an unchanged list re-checks only the cards on screen, not every file ever mentioned', async (t) => {
  const fx = manyArtifactsFixture(30);
  let clock = Date.now();
  const provider = createArtifactsProvider({ roots: [fx.projectsRoot], cacheFile: path.join(fx.tmp, 'c.json'), now: () => clock });
  const first = await provider.list();
  assert.equal(first.artifacts.length, 30, 'control: every page is listed');
  const stats = countStats();
  t.after(stats.restore);
  await provider.list();
  const artifactStats = stats.seen.filter((p) => p.startsWith(fx.outDir));
  assert.equal(artifactStats.length, 30, 'the 30 listed cards are re-checked (a deleted one still drops at once)');
  stats.seen.length = 0;
  // A file mentioned but missing is not listed, and is not re-checked while
  // nothing that mentions it changes.
  fs.rmSync(fx.files[0]);
  await provider.list();
  const afterDelete = await provider.list();
  assert.equal(afterDelete.artifacts.length, 29, 'the deleted card dropped');
  stats.seen.length = 0;
  await provider.list();
  assert.equal(stats.seen.filter((p) => p === fx.files[0]).length, 0, 'a missing, unlisted path is not stat\'d again while its transcript is unchanged');
});

test('a file created after its mention appears once the session that mentioned it writes again', async () => {
  const fx = manyArtifactsFixture(1);
  const later = path.join(fx.outDir, 'chart-made-later.png');
  // The command that will create it is logged before the file exists.
  fs.appendFileSync(fx.transcript, line({ type: 'assistant', timestamp: fx.sessionStart, cwd: '/home/x', message: { content: [{ type: 'tool_use', name: 'Bash', input: { command: `python make.py --out ${later}` } }] } }));
  let clock = Date.now();
  const provider = createArtifactsProvider({ roots: [fx.projectsRoot], cacheFile: path.join(fx.tmp, 'c.json'), now: () => clock, staleMs: 0 });
  const before = await provider.list();
  assert.equal(before.artifacts.some((a) => a.path === later), false, 'control: not there yet');
  fs.writeFileSync(later, 'png');
  // The session keeps going: its transcript changes, the next collection sees
  // it, and the path is checked again.
  fs.appendFileSync(fx.transcript, line({ type: 'assistant', timestamp: fx.sessionStart, cwd: '/home/x', message: { content: [{ type: 'text', text: 'done' }] } }));
  const future = Date.now() / 1000 + 5;
  fs.utimesSync(fx.transcript, future, future);
  clock += 1000;
  const deadline = Date.now() + 5000;
  let after = await provider.list();
  while (!after.artifacts.some((a) => a.path === later) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 50));
    after = await provider.list();
  }
  assert.equal(after.artifacts.some((a) => a.path === later), true, 'the late file is found');
});

test('a file edited outside any session is caught by the full sweep, and only by it', async () => {
  const fx = manyArtifactsFixture(1);
  // A file the session only READ, older than the session: mentioned, stat'd,
  // never listed, so no per-call check covers it.
  const readOnly = path.join(fx.outDir, 'reference.html');
  fs.writeFileSync(readOnly, '<h1>old</h1>');
  const old = Date.now() / 1000 - 30 * 86400;
  fs.utimesSync(readOnly, old, old);
  fs.appendFileSync(fx.transcript, line({ type: 'assistant', timestamp: fx.sessionStart, cwd: '/home/x', message: { content: [{ type: 'tool_use', name: 'Read', input: { file_path: readOnly } }] } }));
  let clock = Date.now();
  const provider = createArtifactsProvider({
    roots: [fx.projectsRoot], cacheFile: path.join(fx.tmp, 'c.json'), now: () => clock, fullSweepMs: 60_000,
  });
  const listedNow = (result) => result.artifacts.some((a) => a.path === readOnly);
  assert.equal(listedNow(await provider.list()), false, 'control: a read-only mention is not listed');
  // Edited in another program: newer than the session now, so it counts.
  fs.writeFileSync(readOnly, '<h1>edited outside</h1>');
  await provider.list();
  assert.equal(listedNow(await provider.list()), false, 'before the sweep is due nothing re-checks it (the cost this saves)');
  clock += 61_000;
  await provider.list(); // kicks the background sweep
  const deadline = Date.now() + 5000;
  let after = await provider.list();
  while (!listedNow(after) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 50));
    after = await provider.list();
  }
  assert.equal(listedNow(after), true, 'the sweep found the edit');
});

test('an unchanged collection does not rewrite the cache file', async () => {
  const fx = manyArtifactsFixture(2);
  const cacheFile = path.join(fx.tmp, 'c.json');
  let clock = Date.now();
  const provider = createArtifactsProvider({ roots: [fx.projectsRoot], cacheFile, now: () => clock, staleMs: 0 });
  await provider.list();
  const written = fs.statSync(cacheFile).mtimeMs;
  const old = Date.now() / 1000 - 3600;
  fs.utimesSync(cacheFile, old, old);
  clock += 1000;
  await provider.list();
  await new Promise((resolve) => setTimeout(resolve, 200));
  await provider.list();
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.ok(Math.abs(fs.statSync(cacheFile).mtimeMs - old * 1000) < 2000, 'nothing changed, so nothing was written');
  assert.ok(written > 0);
  // Control: a changed transcript does write it.
  fs.appendFileSync(fx.transcript, line({ type: 'assistant', timestamp: fx.sessionStart, cwd: '/home/x', message: { content: [{ type: 'text', text: 'more' }] } }));
  clock += 1000;
  await provider.list();
  const deadline = Date.now() + 5000;
  while (Math.abs(fs.statSync(cacheFile).mtimeMs - old * 1000) < 2000 && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 50));
    await provider.list();
  }
  assert.ok(fs.statSync(cacheFile).mtimeMs - old * 1000 > 2000, 'a real change is still written');
});

test('session requests apply the 500-card limit after filtering and leave Files intact', async (t) => {
  const fx = manyArtifactsFixture(501);
  t.after(() => fs.rmSync(fx.tmp, { recursive: true, force: true }));
  const rows = fs.readFileSync(fx.transcript, 'utf8').trim().split('\n');
  fs.unlinkSync(fx.transcript);
  for (let i = 0; i < 3; i++) {
    fs.writeFileSync(path.join(path.dirname(fx.transcript), 'recent-' + i + '.jsonl'), rows.slice(i * 167, (i + 1) * 167).join('\n') + '\n');
  }
  const old = path.join(fx.tmp, 'older', 'summary.html');
  fs.mkdirSync(path.dirname(old));
  fs.writeFileSync(old, 'older');
  const at = new Date(Date.now() - 10 * 60 * 1000);
  fs.utimesSync(old, at, at);
  fs.writeFileSync(path.join(path.dirname(fx.transcript), 'sess-older.jsonl'), line({
    type: 'assistant', timestamp: fx.sessionStart, cwd: fx.tmp,
    message: { content: [{ type: 'tool_use', name: 'Write', input: { file_path: old } }] },
  }));
  const provider = createArtifactsProvider({ roots: [fx.projectsRoot], cacheFile: path.join(fx.tmp, 'cache.json') });
  const [files, panel] = await Promise.all([provider.list(), provider.list({ sessionId: 'sess-older' })]);
  assert.equal(files.artifacts.length, 500);
  assert(!files.artifacts.some((item) => item.path === old));
  assert.equal(panel.artifacts.length, 1);
  assert.equal(panel.artifacts[0].path, old);
  assert(provider.isServable(old));
  assert.deepEqual((await provider.list()).artifacts, files.artifacts);
  assert(provider.isServable(old), 'a Files refresh keeps the panel thumbnail available');
  fs.unlinkSync(old);
  assert.deepEqual((await provider.list({ sessionId: 'sess-older' })).artifacts, []);
  assert(!provider.isServable(old));
  assert.equal((await provider.list({ sessionId: 'recent-1' })).artifacts.length, 167);
});

// A session that names many files, all of them there.
function longSession(t, names, { id = 'sess-long' } = {}) {
  const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'harbor-artifacts-long-')));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const projectsRoot = path.join(tmp, 'projects'), work = path.join(tmp, 'work'), logs = path.join(projectsRoot, 'p');
  fs.mkdirSync(logs, { recursive: true }); fs.mkdirSync(path.join(work, 'art'), { recursive: true });
  const at = new Date(Date.now() - 3600_000).toISOString();
  const say = (file) => line({ type: 'assistant', timestamp: at, cwd: work, message: { content: [{ type: 'tool_use', name: 'Write', input: { file_path: file } }] } });
  const files = names.map((name) => path.join(work, 'art', name));
  for (const file of files) fs.writeFileSync(file, 'x');
  const transcript = path.join(logs, `${id}.jsonl`);
  fs.writeFileSync(transcript, files.map(say).join(''));
  return { tmp, projectsRoot, work, logs, files, transcript, say, cacheFile: path.join(tmp, 'cache.json') };
}
const named = (result) => result.artifacts.map((item) => path.basename(item.path)).sort();

test('a session that names more than 200 files keeps the ones it names last (2026-12-30)', async (t) => {
  const fx = longSession(t, Array.from({ length: 260 }, (_, i) => `p${i}.html`));
  const provider = createArtifactsProvider({ roots: [fx.projectsRoot], cacheFile: fx.cacheFile });
  assert.equal((await provider.list({ sessionId: 'sess-long' })).artifacts.length, 260);
  const files = named(await provider.list());
  assert.ok(files.includes('p259.html') && files.includes('p0.html'), 'and so does the Files view');
});

test('a log the old limit cut short is read again whole, for its session at once and for Files a share at a time', async (t) => {
  const fx = longSession(t, Array.from({ length: 230 }, (_, i) => `p${i}.html`));
  const stat = fs.statSync(fx.transcript);
  const old = { version: 3, files: { [fx.transcript]: { size: stat.size, mtimeMs: stat.mtimeMs, parsedBytes: stat.size, cwd: fx.work, startMs: Date.now() - 3600_000, candidates: fx.files.slice(0, 200) } } };
  fs.writeFileSync(fx.cacheFile, JSON.stringify(old));
  const make = (more) => createArtifactsProvider({ roots: [fx.projectsRoot], cacheFile: fx.cacheFile, staleMs: 0, ...more });
  assert.equal((await make().list({ sessionId: 'sess-long' })).artifacts.length, 230, 'the panel asked for it');
  const provider = make();
  assert.equal((await provider.list()).artifacts.length, 200, 'control: what the old index held');
  await until(async () => (await provider.list()).artifacts.length === 230, 'the later files to come into Files');
});

test('the side panel sees a file the moment its session names it, and keeps it when another session names it too', async (t) => {
  const fx = longSession(t, ['first.html']);
  const provider = createArtifactsProvider({ roots: [fx.projectsRoot], cacheFile: fx.cacheFile, staleMs: 3600_000 });
  await provider.list();
  assert.deepEqual(named(await provider.list({ sessionId: 'sess-long' })), ['first.html']);
  const next = path.join(fx.work, 'art', 'second.html');
  fs.writeFileSync(next, 'x'); fs.appendFileSync(fx.transcript, fx.say(next));
  assert.deepEqual(named(await provider.list({ sessionId: 'sess-long' })), ['first.html', 'second.html'], 'without waiting for the next collection');
  const other = path.join(fx.logs, 'sess-other.jsonl'), later = Date.now() / 1000 + 60;
  fs.writeFileSync(other, fx.say(next)); fs.utimesSync(other, later, later);
  assert.deepEqual(named(await createArtifactsProvider({ roots: [fx.projectsRoot], cacheFile: path.join(fx.tmp, 'two.json') }).list({ sessionId: 'sess-long' })), ['first.html', 'second.html']);
});

test('pictures a script made beside the files of a session are listed for it, and nothing else is', async (t) => {
  const fx = longSession(t, ['sheet.png']);
  const put = (file, ageMs = 0) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, 'x'); const at = (Date.now() - ageMs) / 1000; fs.utimesSync(file, at, at); return file; };
  const art = path.join(fx.work, 'art');
  for (const name of ['logo-4096.png', 'v8/ring-4096.png', 'v8/ring.pdf']) put(path.join(art, name));
  put(path.join(art, 'before.png'), 7200_000); // made before the session began
  for (const name of ['art/v8/deep/two-down.png', 'art/.small/copy.png', 'art/source.html', 'elsewhere/not-mine.png']) put(path.join(fx.work, name));
  fs.writeFileSync(path.join(fx.logs, 'sess-other.jsonl'), fx.say(put(path.join(art, 'theirs.png'))));
  const outside = put(path.join(fx.tmp, 'shared', 'mine.png')); put(path.join(fx.tmp, 'shared', 'somebody-elses.png'));
  fs.appendFileSync(fx.transcript, fx.say(outside));
  const provider = createArtifactsProvider({ roots: [fx.projectsRoot], cacheFile: fx.cacheFile });
  assert.deepEqual(named(await provider.list()), ['mine.png', 'sheet.png', 'theirs.png'], 'the Files view lists what a log names, as before');
  const panel = await provider.list({ sessionId: 'sess-long' });
  assert.deepEqual(named(panel), ['logo-4096.png', 'mine.png', 'ring-4096.png', 'ring.pdf', 'sheet.png']);
  for (const item of panel.artifacts) assert.ok(provider.isServable(item.path), item.path);
});
