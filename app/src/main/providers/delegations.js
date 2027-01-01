'use strict';

const { Worker } = require('node:worker_threads');
const { isDeepStrictEqual } = require('node:util');
const path = require('node:path');
const fsp = require('node:fs/promises');
const { acquireStoreLock, saveUnderLock } = require('../store-lock.js');
const { createSingleFlight } = require('../single-flight.js');
const { headlessGemini } = require('../../shared/sub-sessions.cjs');
const { freshWorking } = require('../../shared/claude-turn-state.cjs');
const { sessionLiveOwned } = require('../../shared/session-run-state.cjs');
const RECENT_WINDOW_MS = 48 * 60 * 60 * 1000;
const FRESH_WINDOW_MS = 30_000; // The incident's launch-to-meta delay is 2.697s.
const RECENT_DONE_MS = 10 * 60 * 1000;
const QUIET_MS = 10 * 60 * 1000;
const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const SHARED_VALUE_FLAGS = new Set(['-c', '--config', '--home', '--effort', '--max-resets', '--sandbox', '-s', '--output-format', '-o', '--output-last-message']);
// Every value-taking option of `codex exec` and its resume, fork and review
// (0.177.3's --help; 0.180.0's source). A value read as the prompt mislabels the
// agent row.
const CODEX_VALUE_FLAGS = new Set([...SHARED_VALUE_FLAGS, '-p', '--profile', '-i', '--image', '--add-dir', '--output-schema',
  '--color', '--thread-source', '--local-provider', '--enable', '--disable', '-a', '--ask-for-approval', '-m', '--model',
  '-C', '--cd', '--cyber-access-program', '--remote', '--remote-auth-token-env', '--env', '--verbosity', '--reasoning-summary',
  '--service-tier', '--base', '--commit', '--title']);
// astra-run (C:\tools\astra-run) has its own grammar: no subcommands, --resume
// <id>, the lane adapter's --lane* pairs, and every other word is the prompt.
const ASTRA_VALUE_FLAGS = new Set(['--home', '--effort', '-o', '--output', '--max-resets', '--past-round-3']);
// astra-run's own default model, unless an ASTRA_MODEL= prefix names another.
const ASTRA_MODEL = 'gpt-6.3-astra';
// Only a missing file is an empty one. A read that failed is unknown, so it throws and the
// file stays; bytes that are no link map are kept beside it before a new map is started.
async function readDelegationLinks(file) {
  let text;
  try { text = await fsp.readFile(file, 'utf8'); } catch (error) {
    if (error?.code === 'ENOENT') return {};
    throw error;
  }
  let links;
  try { links = JSON.parse(text)?.links; } catch { /* not JSON */ }
  if (links && typeof links === 'object' && !Array.isArray(links)) return links;
  await fsp.rename(file, `${file}.corrupt-${Date.now()}`);
  return {};
}
async function mergeDelegationLinks(file, updates) {
  const lock = await acquireStoreLock(`${file}.lock`);
  if (!lock) throw new Error('Delegation links are busy; the next history event retries.');
  try {
    const links = await readDelegationLinks(file);
    for (const [id, parent] of Object.entries(updates)) {
      if (parent) links[id] = parent; else delete links[id];
    }
    await saveUnderLock(lock, file, JSON.stringify({ version: 1, links }));
    return links;
  } finally { await lock.release(); }
}
function canonicalCwd(value) {
  return String(value || '').replace(/^\/([a-z])\//i, '$1:/').replace(/\\/g, '/').replace(/\/{2,}/g, '/').replace(/\/+$/, '').toLowerCase();
}
// Shell words, not execution. Double quotes follow bash's limited escapes;
// single quotes preserve every character, including backslashes.
// Nested bash -c is unwrapped; text inside a prompt is never a command.
// The text of a document a script writes is not a command either: a bash heredoc
// is dropped, a PowerShell here-string (@'...'@) is one word.
function shellWords(source) {
  const text = String(source).replace(/<<-?[ \t]*(['"]?)(\w+)\1([^\n]*)\n(?:[\s\S]*?\n)?[ \t]*\2(?=\r?\n|$)/g, ' $3');
  const words = []; let word = ''; let quote = null; let started = false;
  const flush = () => { if (started) words.push(word); word = ''; started = false; };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quote) {
      if (ch === quote) quote = null;
      else if (quote === '"' && ch === '\\' && ['\\', '"', '$', '`', '\n'].includes(text[i + 1])) {
        const escaped = text[++i]; if (escaped !== '\n') word += escaped;
      }
      else word += ch;
      continue;
    }
    // `'\''` is how a single-quoted word carries an apostrophe (every Harbor
    // kickoff writes it). Only an escaped QUOTE is unescaped outside quotes:
    // a bare backslash stays literal so an unquoted Windows path survives.
    const here = ch === '@' && !started && /^@(['"])\r?\n([\s\S]*?)\r?\n\1@/.exec(text.slice(i));
    if (here) { word = here[2]; started = true; flush(); i += here[0].length - 1; }
    else if (ch === '\\' && (text[i + 1] === "'" || text[i + 1] === '"')) { word += text[++i]; started = true; }
    else if (ch === '"' || ch === "'") { quote = ch; started = true; }
    // A line ends a command, unless it is continued (\ in bash, ` in PowerShell).
    else if ((ch === '\\' || ch === '`') && /^\r?\n/.test(text.slice(i + 1, i + 3))) { flush(); i += text[i + 1] === '\r' ? 2 : 1; }
    else if (ch === '\n') { flush(); words.push(';'); }
    else if (/\s/.test(ch)) flush();
    else if (';|&<>'.includes(ch)) { flush(); words.push(ch); }
    else { word += ch; started = true; }
  }
  flush(); return words;
}
// What one command's arguments say: who was started, on which session, to do what.
function readArgs(exe, provider, args, cwd) {
  const out = { resumeId: null, resumed: false, forkOf: null, model: exe === 'astra-run' ? ASTRA_MODEL : null,
    prompt: '', cwd, ephemeral: false, worktree: false, json: false };
  const firstLine = (text) => text.split('\n').find((s) => s.trim())?.slice(0, 500) || '';
  const ends = (a) => [';', '|', '&', '<', '>'].includes(a);
  if (provider === 'gemini') {
    // -p takes the prompt itself. A recent conversation, a prefix, or a
    // matching workspace is not the identity of this run.
    for (let i = 0; i < args.length && !ends(args[i]); i++) {
      const [, key, inline] = /^([^=]+)(?:=(.*))?$/s.exec(args[i]) || [];
      const value = () => inline ?? args[++i] ?? '';
      if (['-p', '--print', '--prompt'].includes(key)) out.prompt = firstLine(value());
      else if (['--conversation', '-r'].includes(key)) {
        const id = value();
        out.resumed = true;
        if (UUID.test(id)) out.resumeId = id.toLowerCase();
      } else if (['--model', '-m'].includes(key)) out.model = value();
      else if (key === '--output-format') out.json = ['json', 'stream-json'].includes(value());
    }
    return out;
  }
  if (exe === 'astra-run') {
    const words = [];
    for (let j = 0; j < args.length; j++) {
      const a = args[j];
      if (ends(a)) { if ((a === '>' || a === '<') && /^\d$/.test(args[j - 1] || '')) words.pop(); break; }
      if (a === '--resume') { out.resumed = true; const id = args[++j] || ''; if (UUID.test(id)) out.resumeId = id; }
      else if (a === '--cd') out.cwd = args[++j];
      else if (a === '--model') out.model = args[++j];
      else if (ASTRA_VALUE_FLAGS.has(a) || a.startsWith('--lane')) j++;
      else if (!a.startsWith('-')) words.push(a);
    }
    out.prompt = firstLine(words.join(' '));
    return out;
  }
  // Codex's `-p` is --profile and takes a value; Claude's and Cursor's is
  // --print and does not. Value flags are therefore read per provider.
  const codex = provider === 'codex';
  const valueFlags = codex ? CODEX_VALUE_FLAGS : SHARED_VALUE_FLAGS;
  let positionals = 0; let sub = null; let awaitsId = false;
  for (let j = 0; j < args.length; j++) {
    const a = args[j];
    if (ends(a)) break;
    if (['--cd', '-C'].includes(a)) { out.cwd = args[++j]; continue; }
    if (a.startsWith('--cd=')) { out.cwd = a.slice(5); continue; }
    if (['--model', '-m'].includes(a)) { out.model = args[++j]; continue; }
    if (/^--model=/.test(a)) { out.model = a.slice(8); continue; }
    if (a === '--ephemeral') { out.ephemeral = true; continue; }
    if (a === '--worktree') { out.worktree = true; continue; }
    if (a === '--json') { out.json = true; continue; }
    // `codex exec -i <FILE>...` takes every following word until the next
    // option (clap multi-value, per --help); resume and fork `-i` take one.
    if (codex && ['-i', '--image'].includes(a) && !sub) {
      while (j + 1 < args.length && !args[j + 1].startsWith('-') && !ends(args[j + 1])) j++;
      continue;
    }
    if (valueFlags.has(a)) { j++; continue; }
    if (a.startsWith('-')) continue;
    if (!codex) { if (!['exec', 'e', 'resume', 'fork'].includes(a)) out.prompt = firstLine(a); continue; }
    positionals++;
    if (positionals === 1 && ['exec', 'e'].includes(a)) continue;
    // Options may sit between the subcommand and its session id.
    if (positionals === 2 && ['resume', 'fork'].includes(a)) { sub = a; awaitsId = true; out.resumed = a === 'resume'; continue; }
    if (awaitsId) {
      awaitsId = false;
      // `exec fork <id>` writes a NEW rollout whose session_meta names <id>
      // as forked_from_id; the fork source is exact, the child id is not.
      if (UUID.test(a)) { if (sub === 'resume') out.resumeId = a; else out.forkOf = a; continue; }
      if (!args.includes('--last')) continue; // a thread name
    }
    out.prompt = firstLine(a);
  }
  return out;
}
// agy 1.6.7 puts the id on the init event in stream-json, or the result
// object in json. Never mine a response, a nested helper, or a quoted log.
function geminiRunId(command, output) {
  if (!/\bagy\b/i.test(command) || !command.includes('--output-format')) return null;
  const ids = new Set();
  for (const line of String(output || '').split('\n')) {
    if (!line.includes('conversation_id')) continue;
    let data;
    try { data = JSON.parse(line); } catch { continue; }
    if (data?.conversation_id && (data.init || (data.status && 'response' in data))) ids.add(data.conversation_id);
  }
  return ids.size === 1 ? [...ids][0] : null;
}

// Every agent one command line starts, in order.
function dispatchesIn(task, parentCwd, depth) {
  const found = [];
  if (depth > 3 || !task.command) return found;
  const words = shellWords(task.command);
  let cwd = task.cwd || parentCwd; let start = true;
  let shellModel = ASTRA_MODEL; let prefixModel = null;
  for (let i = 0; i < words.length; i++) {
    const word = words[i];
    if ([';', '|', '&'].includes(word)) { start = true; prefixModel = null; continue; }
    if (!start) continue;
    if (/^ASTRA_MODEL=./.test(word)) {
      const named = word.slice('ASTRA_MODEL='.length);
      if (words[i - 1] === 'export') shellModel = named; else prefixModel = named;
    }
    if (/^[A-Za-z_][\w]*=/.test(word) || ['env', 'export', 'exec', 'call'].includes(word)) continue;
    const exe = word.replace(/\\/g, '/').split('/').pop().replace(/\.(exe|cmd|ps1|mjs|js)$/i, '').toLowerCase();
    if (exe === 'cd') { cwd = words[i + 1] === '/d' ? words[i + 2] : words[i + 1]; start = false; continue; }
    if (['bash', 'sh', 'zsh'].includes(exe) && /^-[a-z]*c$/.test(words[i + 1] || '')) {
      found.push(...dispatchesIn({ ...task, command: words[i + 2] }, cwd, depth + 1));
    }
    if (['node', 'nodejs'].includes(exe)) continue;
    start = false;
    const stop = words.findIndex((a, j) => j > i && [';', '|', '&'].includes(a));
    const args = words.slice(i + 1, stop < 0 ? undefined : stop);
    // Asking for help starts nothing.
    if (args.some((a) => a === '--help' || a === '-h' || a === '--version')) continue;
    // `exec` is codex's subcommand: its first word that is no flag or flag's value.
    const verb = args.find((a, j) => !a.startsWith('-') && !CODEX_VALUE_FLAGS.has(args[j - 1]));
    const provider = exe === 'astra-run' || exe === 'codex' && ['exec', 'e'].includes(verb) ? 'codex'
      : exe === 'agy' && args.some(a => /^(?:-p|--print|--prompt)(?:=|$)/.test(a)) ? 'gemini'
      : exe === 'claude' && args.some((a) => a === '-p' || a === '--print') ? 'claude'
        : exe === 'cursor-agent' && args.some((a) => a === '-p' || a === '--print') ? 'cursor' : null;
    if (!provider) continue;
    const { json, ...read } = readArgs(exe, provider, args, cwd);
    if (exe === 'astra-run' && read.model === ASTRA_MODEL) read.model = prefixModel || shellModel;
    found.push({ ...task, ...read, provider, cwd: read.cwd || parentCwd,
      ...(provider === 'gemini' ? { conversationId: json && UUID.test(task.conversationId || '') ? task.conversationId.toLowerCase() : null } : {}),
      threadId: provider === 'codex' && json && UUID.test(task.threadId || '') ? task.threadId : null });
  }
  return found;
}
// Each is its own dispatch. The first keeps the task's id; a captured thread id
// is one line of output, so it names only the first that asked for it.
function dispatchesFor(task, parentCwd) {
  let threadTaken = false;
  const items = dispatchesIn(task, parentCwd, 0);
  const multiple = items.filter(d => d.provider === 'gemini').length > 1;
  return items.map((dispatch, index) => {
    if (multiple && dispatch.provider === 'gemini') dispatch.conversationId = null;
    const threadId = threadTaken ? null : dispatch.threadId;
    threadTaken ||= Boolean(threadId);
    return index ? { ...dispatch, threadId, id: `${task.id}#${index + 1}`, taskId: task.id } : { ...dispatch, threadId };
  });
}
function dispatchFor(task, parentCwd) {
  return dispatchesFor(task, parentCwd)[0] || null;
}
// Ownership can change as candidate parents are removed. Only the grammar and
// root lookup are invariant across these passes. Never reuse a claim or child.
function createDispatchPass(providerRows) {
  const roots = providerRows.filter((r) => r.provider === 'codex' && r.lineage?.kind === 'exec' && !r.lineage.parentThreadId);
  const rootsByCwd = new Map();
  for (const row of roots) {
    const key = canonicalCwd(row.cwd);
    if (!rootsByCwd.has(key)) rootsByCwd.set(key, []);
    rootsByCwd.get(key).push(row);
  }
  const byId = new Map(providerRows.map((r) => [r.id, r]));
  const parsed = new Map();
  const commands = (task, cwd) => {
    const held = parsed.get(task);
    if (held && held.cwd === cwd) return held.items;
    const items = dispatchesFor(task, cwd);
    parsed.set(task, { cwd, items });
    return items;
  };
  return { rootsByCwd, byId, commands };
}
function linkDispatches(parents, providerRows, pass = createDispatchPass(providerRows)) {
  const { rootsByCwd, byId, commands } = pass;
  const claimed = new Map(); const dispatches = [];
  // Gemini's step time is not a shell process start. A neighbouring Codex run in
  // the same folder cannot stand in for a missing thread id.
  const geminiParents = new Set(parents.filter(row => row.provider === 'gemini').map(row => row.id));
  for (const parent of parents) for (const task of parent.background?.tasks || []) {
    for (const dispatch of commands(task, parent.cwd)) dispatches.push({ ...dispatch, parentId: parent.id });
  }
  dispatches.sort((a, b) => a.startedMs - b.startedMs || a.id.localeCompare(b.id));
  // Exact identities: a resumed id, or the thread id `codex exec --json`
  // printed into stdout the parent captured (thread.started).
  const exactId = (d) => {
    if (d.provider === 'codex') return d.resumeId || d.threadId || null;
    if (d.provider !== 'gemini' || (d.resumeId && d.conversationId && d.resumeId !== d.conversationId)) return null;
    if (!d.conversationId && (d.status !== 'completed' || d.exitCode)) return null;
    const id = d.resumeId || d.conversationId;
    const row = byId.get(id);
    return id && id !== d.parentId && headlessGemini(row) ? id : null;
  };
  const exactOwners = new Map();
  for (const d of dispatches) if (exactId(d)) {
    const id = exactId(d);
    if (!exactOwners.has(id)) exactOwners.set(id, d.parentId);
    else if (exactOwners.get(id) !== d.parentId) exactOwners.set(id, null);
  }
  for (const d of dispatches) {
    if (exactId(d)) {
      // Exact identity survives missing rollout files. Cross-parent ownership
      // conflicts remain unlinked, rather than creating two writers.
      if (exactOwners.get(exactId(d)) === d.parentId) {
        d.childId = exactId(d); claimed.set(d.childId, d.parentId);
      }
      continue;
    }
    if (d.provider !== 'codex' || geminiParents.has(d.parentId)) continue;
    // --ephemeral writes no rollout, so there is nothing to link and nothing
    // to wait for. --worktree runs the child in a managed worktree whose path
    // the dispatch does not name, so the cwd rule cannot prove ownership. A
    // resume writes to a session that already exists, so a newly started
    // worker is never it, even when the command did not spell the id.
    if (d.ephemeral || d.worktree || d.resumed) continue;
    const matches = (rootsByCwd.get(canonicalCwd(d.cwd)) || []).filter((r) => !claimed.has(r.id) && (!exactOwners.has(r.id) || exactOwners.get(r.id) === d.parentId)
      && (!d.forkOf || !('forkedFromId' in r.lineage) || r.lineage.forkedFromId === d.forkOf)
      && r.lineage.startedMs >= d.startedMs && r.lineage.startedMs - d.startedMs <= FRESH_WINDOW_MS
      && (!d.endedMs || r.lineage.startedMs <= d.endedMs))
      .sort((a, b) => a.lineage.startedMs - b.lineage.startedMs);
    // Sub-second neighboring launches cannot be distinguished honestly by this
    // evidence. Do not make enumeration order decide the owner.
    if (!matches.length || matches[1] && matches[1].lineage.startedMs - matches[0].lineage.startedMs <= 1000) continue;
    d.childId = matches[0].id; claimed.set(d.childId, d.parentId);
  }
  for (const d of dispatches) if (d.childId) d.child = byId.get(d.childId) || null;
  return { dispatches, delegatedBy: Object.fromEntries(claimed) };
}
// Who a session's own log names as the one that started it: Codex's lineage, Gemini's database.
const nativeParentOf = (row) => row.lineage?.parentThreadId || row.nativeParent || null;
function agentState(task, rollout, now = Date.now(), familySignalMs = 0) {
  const evidence = rollout?.signal;
  const childEnded = evidence?.endedMs >= (task?.startedMs || 0) && !evidence.working;
  if (['completed', 'failed', 'stopped', 'killed'].includes(task?.status)) {
    const own = task.status === 'completed' ? 'done' : task.status === 'killed' ? 'stopped' : task.status;
    // A launcher can exit 0 around a turn that failed or was stopped; the
    // child's own terminal event is the better witness of what happened.
    return own === 'done' && childEnded && ['failed', 'stopped'].includes(evidence.outcome) ? evidence.outcome : own;
  }
  if (childEnded) return evidence.outcome || 'done';
  const lastSignalMs = Math.max(task?.lastSignalMs || 0, evidence?.lastSignalMs || 0, rollout?.lastWriteMs || 0, familySignalMs);
  if (!lastSignalMs) return 'no signal';
  if (now - lastSignalMs >= QUIET_MS) return 'quiet';
  return 'running';
}
function buildDelegationGroups(parents, providerRows, now = Date.now(), links = linkDispatches(parents, providerRows)) {
  const { dispatches, delegatedBy } = links;
  const childrenByParent = new Map();
  for (const row of providerRows) {
    const id = nativeParentOf(row);
    if (id) { if (!childrenByParent.has(id)) childrenByParent.set(id, []); childrenByParent.get(id).push(row); }
  }
  const childrenFor = (id, seen = new Set()) => {
    if (seen.has(id)) return [];
    const next = new Set([...seen, id]);
    return (childrenByParent.get(id) || []).filter((r) => !next.has(r.id)).map((r) => {
      const children = childrenFor(r.id, next);
      const lastSignalMs = Math.max(r.signal?.lastSignalMs || 0, r.lastWriteMs || 0, ...children.map((c) => c.lastSignalMs));
      return { id: r.id, title: r.title, kind: r.lineage?.kind || null, model: r.signal?.model || r.model,
        state: agentState(null, r, now, lastSignalMs), lastSignalMs, children };
    });
  };
  const groups = [];
  for (const parent of parents) {
    const own = dispatches.filter((d) => d.parentId === parent.id);
    // A finished command with no linked rollout is background inventory, not
    // evidence that an agent started. Preserve its actual command outcome.
    const agentDispatches = own.filter((d) => d.child || d.status === 'running');
    const tasks = (parent.background?.tasks || []).filter((t) => !agentDispatches.some((d) => (d.taskId || d.id) === t.id));
    // A Codex parent's own subagents (session_meta lineage) are its delegated
    // agents, and so are a Gemini session's; a guardian only reviews its approvals.
    const subagents = ['codex', 'gemini'].includes(parent.provider) ? (childrenByParent.get(parent.id) || []).filter((r) => r.lineage?.kind !== 'guardian') : [];
    if (!own.length && !tasks.length && !subagents.length) continue;
    const agents = [];
    for (const d of agentDispatches) {
      const key = d.childId || d.id;
      let agent = agents.find((a) => a.id === key);
      if (!agent) {
        agent = { id: key, sessionId: d.childId || null, provider: d.provider, rounds: [], children: childrenFor(d.childId), linked: Boolean(d.child), };
        agents.push(agent);
      }
      const rolloutLastSignalMs = Math.max(d.child?.signal?.lastSignalMs || 0, d.child?.lastWriteMs || 0, ...agent.children.map((c) => c.lastSignalMs));
      const lastSignalMs = Math.max(d.lastSignalMs || 0, rolloutLastSignalMs);
      const state = agentState(d, d.child, now, lastSignalMs);
      agent.rounds.push({ id: d.id, description: d.description, startedMs: d.startedMs, endedMs: d.endedMs || (state === 'done' ? d.child?.signal?.endedMs : null), outcome: state, parentStatus: d.status });
      Object.assign(agent, { description: d.description, prompt: d.prompt && !d.prompt.includes('$(') ? d.prompt : d.child?.firstPrompt || '', model: d.child?.signal?.model || d.model,
        state, parentState: state, rolloutState: d.child ? agentState({ startedMs: d.startedMs }, d.child, now, rolloutLastSignalMs) : null,
        parentLastSignalMs: d.lastSignalMs || 0, rolloutLastSignalMs, lastSignalMs });
    }
    for (const r of subagents) {
      const children = childrenFor(r.id, new Set([parent.id]));
      const lastSignal = Math.max(r.signal?.lastSignalMs || 0, r.lastWriteMs || 0, ...children.map((c) => c.lastSignalMs));
      const state = agentState(null, r, now, lastSignal);
      agents.push({ id: r.id, sessionId: r.id, provider: parent.provider, kind: r.lineage?.kind || null, linked: true, children,
        description: r.title || r.lineage?.nickname || 'subagent', prompt: r.firstPrompt || '', model: r.signal?.model || r.model,
        rounds: [{ id: r.id, description: r.title, startedMs: r.lineage?.startedMs || r.signal?.startedMs || 0, endedMs: state === 'done' || state === 'failed' || state === 'stopped' ? r.signal?.endedMs || null : null, outcome: state, parentStatus: null }],
        state, parentState: state, rolloutState: state, parentLastSignalMs: 0, rolloutLastSignalMs: lastSignal, lastSignalMs: lastSignal });
    }
    const lastSignalMs = Math.max(parent.ownerEvidence?.lastWriteMs || 0, parent.background?.lastSignalMs || 0, ...agents.map((a) => a.lastSignalMs), ...tasks.map((t) => t.lastSignalMs || 0));
    groups.push({ parentId: parent.id, title: parent.title, project: parent.project,
      owner: { ...parent.ownerEvidence, isLive: Boolean(parent.isLive) }, working: parent.background?.working, awaitingFinal: parent.background?.awaitingFinal,
      lastInTurnMs: parent.background?.lastInTurnMs || 0,
      lastSignalMs, agents, tasks });
  }
  return { groups: ageDelegationGroups(groups, now), delegatedBy, dispatches };
}

// Only elapsed-time presentation changes on a quiet poll. Matching, shell
// parsing, and family construction already happened in the worker.
function ageDelegationGroups(groups, now = Date.now(), liveIds = null) {
  const live = liveIds == null ? null : new Set(liveIds);
  const activeState = (state) => ['running', 'quiet', 'no signal'].includes(state);
  const ageAgent = (agent, parentAlive) => {
    const reportedState = agent.reportedState || agent.state;
    let state = reportedState;
    // Ten minutes exceeds the measured family gaps (327s at most). A dead
    // parent cannot keep unknown or silent child work active indefinitely.
    // Preserve terminal events and source states so resumed ownership heals.
    if (activeState(state)) {
      if (!parentAlive && (!agent.lastSignalMs || now - agent.lastSignalMs >= RECENT_DONE_MS)) state = 'ended';
      else if (state === 'running' && now - agent.lastSignalMs >= QUIET_MS) state = 'quiet';
    }
    return { ...agent, reportedState, state, children: (agent.children || []).map(child => ageAgent(child, parentAlive)) };
  };
  return groups.map((group) => {
    // Keep evidence timestamps, not a frozen alive boolean. A no-write read
    // must expire outside ownership, and a closed pane must stop owning work.
    const parentAlive = sessionLiveOwned({ isLive: live ? live.has(group.parentId) : group.owner?.isLive }, null, group.owner, now);
    const tasks = group.tasks.map((task) => {
      const reportedStatus = task.reportedStatus || task.status;
      return { ...task, reportedStatus, status: !parentAlive && reportedStatus === 'running' ? 'ended with session' : reportedStatus };
    });
    const agents = group.agents.map((agent) => {
      const parentState = agent.parentState || agent.state;
      const state = parentAlive ? parentState : agent.linked ? agent.rolloutState : activeState(parentState) ? 'ended with session' : parentState;
      const aged = ageAgent({ ...agent, state, reportedState: state,
        lastSignalMs: parentAlive ? Math.max(agent.parentLastSignalMs || 0, agent.rolloutLastSignalMs || 0) : agent.linked ? agent.rolloutLastSignalMs : agent.parentLastSignalMs,
      }, parentAlive);
      return { ...aged, rounds: agent.rounds.map((round) => ({ ...round, reportedOutcome: round.reportedOutcome || round.outcome,
        outcome: !parentAlive && ['ended', 'ended with session'].includes(aged.state) && round.parentStatus === 'running' ? aged.state : round.reportedOutcome || round.outcome })) };
    });
    const working = parentAlive && freshWorking(group, now);
    const active = working || parentAlive && (group.awaitingFinal || agents.some((a) => a.rounds.some((r) => r.parentStatus === 'running')))
      || tasks.some((t) => t.blocking && t.status === 'running') || agents.some((a) => activeState(a.state));
    return { ...group, parentAlive, active, state: working ? 'working' : active ? 'background' : 'done',
      visible: active || now - group.lastSignalMs <= RECENT_DONE_MS, tasks, agents };
  }).sort((a, b) => Number(b.active) - Number(a.active) || b.lastSignalMs - a.lastSignalMs);
}

// The session header's agents chip is about the AGENTS (2026-10-07, after the
// header read "agents 0 running / 1"). It used to show for every group on
// record, so a session that delegated once read "agents 0 running / 1" for as
// long as the 48h window kept the group. It now shows while an agent is running
// and for RECENT_DONE_MS after the last agent signal, the overview's linger.
// Deliberately NOT the group's `visible`: a group is active whenever its parent
// is mid-turn, which would keep the chip on every busy session. Aged at read
// time, so it expires without a new write.
function delegationSummaries(groups, now = Date.now(), liveIds = null) {
  const summaries = new Map();
  for (const group of ageDelegationGroups(groups, now, liveIds)) {
    if (!group.agents.length) continue;
    const running = group.agents.filter((a) => ['running', 'quiet', 'no signal'].includes(a.state)).length;
    const lastAgentSignal = Math.max(0, ...group.agents.map((a) => a.lastSignalMs || 0));
    if (!running && now - lastAgentSignal > RECENT_DONE_MS) continue;
    summaries.set(group.parentId, { total: group.agents.length, running });
  }
  return summaries;
}

// One worker and one coalesced flight, triggered by the bridge's existing
// watchers. No new polling, no process-table reads, no per-row meta requests.
function createDelegationIndex(ownerOptions = {}, { cacheFile = null, WorkerClass = Worker } = {}) {
  const workerRow = row => ({ id: row.id, provider: row.provider, path: row.path, cwd: row.cwd, project: row.project, title: row.title,
    model: row.model, lineage: row.lineage, nativeParent: row.nativeParent, delegatedBy: row.delegatedBy, lastActive: row.lastActive, lastWriteMs: row.lastWriteMs,
    ...(row.provider === 'gemini' ? { headless: row.headless, railPromoted: row.railPromoted } : null),
    ...(['codex', 'gemini'].includes(row.provider) ? { firstPrompt: row.firstPrompt } : null) });
  let worker = null; let pending = null; let closed = false;
  let sentRows = null; let linkUpdates = {}; let sentIds = new Set();
  let rowsFor = null; let rowsById = new Map();
  const rowsOf = (rows) => {
    if (rowsFor !== rows) { rowsFor = rows; rowsById = new Map(rows.map((row) => [row.id, row])); }
    return rowsById;
  };
  const scan = createSingleFlight((rows, liveIds) => new Promise((resolve, reject) => {
    if (closed) return resolve({ parents: [], providers: [] });
    if (!worker) {
      worker = new WorkerClass(path.join(__dirname, 'delegations-worker.js'));
      sentRows = null;
      worker.unref();
      worker.on('message', (message) => { if ('saved' in message) return; const p = pending; pending = null; message.error ? p?.reject(new Error(message.error)) : p?.resolve(message); });
      worker.on('error', (error) => { pending?.reject(error); pending = null; worker = null; });
    }
    pending = { resolve, reject };
    // History changes on a history refresh, not on an agent going idle. Keep
    // its metadata in the worker and send only live ids and new exact links.
    // Only rows the worker can use cross (2026-11-06): it reads codex rows (any
    // age, a descendant links to its parent however old) and Claude rows that
    // are live or active inside RECENT_WINDOW_MS, and skips the rest on every
    // pass. Copying all ~14,000 rail rows on every refresh to scan a few hundred
    // was about 30 MB a minute of structured clones per process. A Claude row
    // that comes back to life writes its transcript, which refreshes history and
    // sends the rows again.
    // A row also becomes usable when its session goes live with the history
    // unchanged (a resume between refreshes), so a live id the worker was not
    // sent re-sends the rows (Astra review round 2).
    const now = Date.now(); const live = new Set(latestLiveIds);
    // Of Gemini's too: the open ones for what they left running (gemini-status-tee.cjs), the recent ones for their helpers.
    const usable = (row) => row.path && (row.provider === 'codex'
      || ((!row.provider || row.provider === 'claude' || row.provider === 'gemini') && (live.has(row.id) || !(Date.parse(row.lastActive) < now - RECENT_WINDOW_MS))));
    // Only a row the worker could receive counts: a live cursor or pathless row
    // is never sent, so it must not force a re-send on every scan (Astra
    // review round 3).
    if (sentRows === latestRows && latestLiveIds.some((id) => {
      if (sentIds.has(id)) return false;
      const row = rowsOf(latestRows).get(id);
      return Boolean(row && usable(row));
    })) sentRows = null;
    let rows;
    if (sentRows !== latestRows) {
      // What the worker reads, and nothing else: each refresh copies 22,000 of these across.
      // A linked Codex or Gemini helper supplies the prompt when the shell used a variable.
      rows = latestRows.filter(usable).map(workerRow);
      sentIds = new Set(rows.map((row) => row.id));
    }
    worker.postMessage({ rows, linkUpdates, liveIds: latestLiveIds, liveSince: latestSince, ownerOptions, cacheFile });
    sentRows = latestRows; linkUpdates = {};
  }));
  let latestRows = []; let latestLiveIds = []; let latestSince = {};
  // liveSince: session id -> when its pane began, for the Gemini ones.
  return { scan(rows, liveIds = [], liveSince = {}) { latestRows = rows; latestLiveIds = liveIds; latestSince = liveSince; return scan(); },
    // A targeted lookup replaces facts in place, without a new list.
    replacing(before, after) {
      if (sentRows && !isDeepStrictEqual(workerRow(before), workerRow(after))) sentRows = null;
    },
    updateLinks(updates) { Object.assign(linkUpdates, updates); },
    // What was read since the last save is written before the thread goes, so the next
    // start does not read it again. Bounded: a stuck worker never holds up a quit.
    close() {
      closed = true; pending?.resolve({ parents: [], providers: [] }); pending = null;
      const leaving = worker; worker = null;
      if (!leaving) return Promise.resolve();
      return new Promise((resolve) => {
        const timer = setTimeout(resolve, cacheFile ? 5000 : 0); timer.unref?.();
        leaving.on('message', (message) => { if ('saved' in message) resolve(); });
        leaving.on('exit', resolve);
        leaving.postMessage({ save: true });
      }).then(() => leaving.terminate());
    } };
}
module.exports = { geminiRunId, RECENT_WINDOW_MS, FRESH_WINDOW_MS, RECENT_DONE_MS, QUIET_MS, canonicalCwd, shellWords, dispatchFor, createDispatchPass, linkDispatches, agentState, nativeParentOf, buildDelegationGroups, ageDelegationGroups, delegationSummaries, createDelegationIndex, readDelegationLinks, mergeDelegationLinks };
