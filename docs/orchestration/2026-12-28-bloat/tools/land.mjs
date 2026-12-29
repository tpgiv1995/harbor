// Puts a branch that stands directly on the live checkout's head into that checkout, and keeps the owner's unsaved edits.
// Usage: node land.mjs <branch>            rehearsal: writes nothing
//        node land.mjs <branch> --apply
// All files are worked out first. The branch pointer moves last, and only if it still is where it was.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync, spawnSync } from 'node:child_process';

const LIVE = 'C:/dev/harbor', REF = 'refs/heads/board-agent-write';
const tip = process.argv[2], APPLY = process.argv.includes('--apply');
const git = (...a) => execFileSync('git', ['-C', LIVE, ...a], { windowsHide: true, encoding: 'utf8', maxBuffer: 1e9 }).trimEnd();
const raw = (...a) => execFileSync('git', ['-C', LIVE, ...a], { windowsHide: true, maxBuffer: 1e9 });
const stop = (m) => { console.log('STOP: ' + m); process.exit(1); };

const OLD = git('rev-parse', 'HEAD'), NEW = git('rev-parse', tip);
if (git('symbolic-ref', 'HEAD') !== REF) stop('the live checkout is on another branch');
if (git('merge-base', OLD, NEW) !== OLD) stop('the branch does not stand on the live head');
if (git('diff', '--cached', '--name-only')) stop('somebody has staged work');
const files = git('diff', '--name-status', '--no-renames', OLD, NEW).split('\n').filter(Boolean).map((l) => l.split('\t'));
const dirty = new Set(git('diff', '--name-only').split('\n').filter(Boolean));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'land-'));
const plan = [];
for (const [state, f] of files) {
  const at = path.join(LIVE, f);
  if (state === 'A' && fs.existsSync(at)) stop('a file of that name lies there already: ' + f);
  if (!dirty.has(f)) { plan.push({ f, state, kind: 'taken' }); continue; }
  if (state === 'D') stop('the branch deletes a file with unsaved edits: ' + f);
  const t = (n, b) => { const p = path.join(tmp, n); fs.writeFileSync(p, b); return p; };
  const mine = fs.readFileSync(at);
  if (mine.includes('\r\n')) stop('Windows line endings in ' + f);
  const base = raw('show', `${OLD}:${f}`), theirs = raw('show', `${NEW}:${f}`);
  const r = spawnSync('git', ['merge-file', '-p', t('mine', mine), t('base', base), t('theirs', theirs)], { windowsHide: true, maxBuffer: 1e9 });
  if (r.status !== 0) stop(`${f}: ${r.status} places need a person`);
  // The owner's lines before and after must be the same lines.
  const own = (a, b) => spawnSync('git', ['diff', '--no-index', '-U0', '--', t('a', a), t('b', b)], { windowsHide: true, encoding: 'utf8' }).stdout.split('\n').filter((l) => /^[+-](?![+-]{2} )/.test(l)).join('\n');
  const before = own(base, mine), after = own(theirs, r.stdout);
  if (before !== after) stop('the unsaved edits in ' + f + ' would change');
  plan.push({ f, state, kind: 'merged', text: r.stdout, own: before.split('\n').length });
}
console.log(`${APPLY ? 'landing' : 'rehearsal'}: ${OLD.slice(0, 8)} -> ${NEW.slice(0, 8)}, ${plan.length} files, ${plan.filter((p) => p.kind === 'merged').map((p) => `${p.f} merged (${p.own} unsaved lines kept)`).join('; ') || 'none merged'}`);
if (!APPLY) process.exit(0);

const back = `C:/dev/.harbor-scratch/bloat/land-backup-${Date.now()}`;
for (const { f } of plan) if (fs.existsSync(path.join(LIVE, f))) { fs.mkdirSync(path.dirname(path.join(back, f)), { recursive: true }); fs.copyFileSync(path.join(LIVE, f), path.join(back, f)); }
fs.writeFileSync(path.join(back, 'unsaved.patch'), raw('diff', '--binary'));
fs.copyFileSync(path.join(LIVE, '.git', 'index'), path.join(back, 'git-index'));
const wasDirty = git('diff', '--stat');
const take = plan.filter((p) => p.kind === 'taken' && p.state !== 'D').map((p) => p.f);
if (take.length) git('checkout', NEW, '--', ...take);
for (const p of plan) {
  if (p.kind === 'merged') { const [mode, , blob] = git('ls-tree', NEW, '--', p.f).split(/\s+/); git('update-index', '--cacheinfo', `${mode},${blob},${p.f}`); fs.writeFileSync(path.join(LIVE, p.f), p.text); }
  if (p.state === 'D') git('rm', '-q', '--', p.f);
}
git('update-ref', REF, NEW, OLD);
const left = git('diff', '--cached', '--name-only');
console.log('head', git('rev-parse', '--short', 'HEAD'), '| staged leftovers:', left || 'none', '| unsaved edits as before:', git('diff', '--stat') === wasDirty, '| backup', back);
