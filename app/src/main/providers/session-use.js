'use strict';

// WHAT EACH SESSION USES OF THE COMPUTER (2027-01-01). One session's two test batches held 44% of the processor and
// 7 GB while the others crawled, and Task Manager showed only thirteen lines called Python. This adds up every
// program for the session it works for, and names the scripts that use the most. hidden-programs.js runs it in its
// thread, on the process table it reads anyway.
//
// Whose is a program? Under a session's keeper (src/daemon/keeper.js names the pane in its command) it belongs to that
// pane. What an agent started for a helper, and what Git Bash cut loose from its parents, is known by the session id
// it inherited. An agent right under a keeper never goes by what IT inherited: when Harbor itself was started from a
// session, every agent in it carries that session's id.

const path = require('node:path');

const AGENT = /^(claude|codex|agy)\.exe$/i;
const KEEPER = /keeper\.js.*[\\/]sessions[\\/]([\w-]{8,80})/;
const RUNTIME = /^(node|python[\w.]*|py|bun|deno|tsx)\.exe$/i;
const COMMON = /^(index|main|cli|server|app|run|start|worker)\.\w+$/i; // says little without its folder
const NAMES = {
  claude: 'Claude', codex: 'Codex', agy: 'Gemini', electron: 'Harbor', harbor: 'Harbor', chrome: 'Chrome', msedge: 'Edge', explorer: 'File Explorer',
  msmpeng: 'Microsoft Defender', svchost: 'Windows services', 'memory compression': 'Compressed memory', system: 'Windows itself', dwm: 'Windows desktop',
  taskmgr: 'Task Manager', searchindexer: 'Windows Search', 'ms-teams': 'Teams', olk: 'Outlook', outlook: 'Outlook', winword: 'Word', excel: 'Excel',
};
const KEEP = 6; // names sent for each session; the card shows fewer

const keyOf = (row) => `${row.pid}:${row.created}`;
const words = (command) => [...String(command || '').matchAll(/"([^"]*)"|(\S+)/g)].map((m) => m[1] ?? m[2]);

// A name somebody can recognize, and never an argument: one can hold a key.
function labelOf(name, command) {
  const bare = name.replace(/\.exe$/i, '');
  if (!RUNTIME.test(name)) return NAMES[bare.toLowerCase()] || bare;
  const list = words(command).slice(1);
  for (let i = 0; i < list.length; i += 1) {
    const word = list[i];
    if (word === '-m' && /^[\w.]+$/.test(list[i + 1] || '')) return list[i + 1];
    if (word.startsWith('-') || !/\.(?:[cm]?[jt]sx?|py)$/i.test(word)) continue;
    const tool = word.match(/^.*(?:node_modules|site-packages)[\\/]((?:@[^\\/]+[\\/])?[^\\/]+)/i);
    if (tool) return tool[1].replace('\\', '/');
    const parts = word.split(/[\\/]/).filter(Boolean);
    return COMMON.test(parts.at(-1)) && parts.length > 1 && !/^[a-z]:$/i.test(parts.at(-2)) ? `${parts.at(-2)}/${parts.at(-1)}` : parts.at(-1);
  }
  return /^py/i.test(bare) ? 'Python' : bare === 'node' ? 'Node' : bare;
}

// `idsOf(row, parents)` names the sessions a program inherited, nearest first. `listed` are the programs of browsers,
// which have lines of their own; `apart` those of them that are nobody's and are counted there. `known` outlives a
// look: a helper's own id is only seen on the commands it runs, and who started it only while it runs. `only`
// limits a test copy of Harbor to what its harness started: the agents and keepers above that are the real ones.
function sessionUse({ table, commandLine, idsOf, folderOf = () => null, listed = new Set(), apart = new Set(), known = { selves: new Map(), starters: new Map() }, only = () => true, before = null, span = 0, threads = 1 }) {
  const facts = new Map();
  function factsOf(row) {
    const key = row.pid;
    if (facts.has(key)) return facts.get(key);
    const parent = table.get(row.ppid);
    const above = parent && parent.pid !== row.pid && parent.created <= row.created ? factsOf(parent) : null;
    const ours = only(row);
    const pane = (ours && /^(electron|harbor|node)/i.test(row.name) && commandLine(row.pid).match(KEEPER)?.[1]) || above?.pane || null;
    const agent = ours && AGENT.test(row.name);
    const depth = (pane ? above?.pane ? above.depth : 0 : above?.depth || 0) + (agent ? 1 : 0);
    const made = { row, above, pane, agent, depth, ids: [] };
    facts.set(key, made);
    made.ids = !ours || (pane && depth <= 1) ? [] : idsOf(row, parentsOf(made));
    return made;
  }
  function parentsOf(made) {
    const list = [];
    for (let at = made.above; at && list.length < 12; at = at.above) list.push(at.row);
    return list;
  }
  // Python in a project's own environment is two programs: a launcher, and the real one with the same words.
  const launchers = new Set();
  const args = (row) => words(commandLine(row.pid)).slice(1).join(' ');
  for (const row of table.values()) {
    const parent = RUNTIME.test(row.name) && table.get(row.ppid);
    if (parent && parent.pid !== row.pid && parent.created <= row.created && RUNTIME.test(parent.name) && args(row) && args(row) === args(parent)) launchers.add(parent.pid);
  }
  const load = (row) => {
    const was = before?.get(keyOf(row));
    return Math.max(0, row.cpuUsec - (was ?? 0));
  };
  // A helper (an agent not right under a keeper) carries the id of whoever started it, and so does everything it
  // starts for itself; its commands carry its own.
  const nearest = (made) => { let at = made.agent ? made : made.above; while (at && !at.agent) at = at.above; return at || null; };
  const isHelper = (agent) => Boolean(agent) && !(agent.pane && agent.depth <= 1);
  for (const row of table.values()) {
    if (row.pid === 0) continue;
    const made = factsOf(row);
    const agent = made.agent ? null : nearest(made);
    if (!made.ids.length || !isHelper(agent) || made.ids[0] === agent.ids[0]) continue;
    known.selves.set(keyOf(agent.row), made.ids[0]);
    const by = agent.ids[0] || (agent.pane && `pane:${agent.pane}`);
    if (by) known.starters.set(made.ids[0], by);
  }
  function ownerOf(made) {
    const agent = nearest(made);
    const self = isHelper(agent) ? known.selves.get(keyOf(agent.row)) : null;
    if (self && (!made.ids.length || made.ids[0] === agent.ids[0])) return self;
    return made.ids[0] || (made.pane ? `pane:${made.pane}` : null);
  }
  const owners = new Map();
  const rest = { usec: 0, bytes: 0, programs: new Map() };
  const count = (group, made, line) => {
    const usec = load(made.row);
    group.usec += usec;
    group.bytes += made.row.privateSet;
    if (!line) return;
    const label = labelOf(made.row.name, RUNTIME.test(made.row.name) ? commandLine(made.row.pid) : '');
    const program = group.programs.get(label) || { usec: 0, bytes: 0, count: 0 };
    program.usec += usec;
    program.bytes += made.row.privateSet;
    if (!launchers.has(made.row.pid)) program.count += 1;
    group.programs.set(label, program);
  };
  let all = 0;
  for (const row of table.values()) {
    if (row.pid === 0) continue;
    all += load(row);
    if (apart.has(row.pid)) continue;
    const made = factsOf(row);
    const key = ownerOf(made);
    if (!key) { count(rest, made, !listed.has(row.pid)); continue; }
    if (!owners.has(key)) owners.set(key, { key, ids: key.startsWith('pane:') ? [] : [key], pane: null, folder: null, usec: 0, bytes: 0, programs: new Map() });
    const group = owners.get(key);
    group.pane ||= made.pane;
    if (!group.agent) { group.folder = folderOf(row) || group.folder; group.agent = made.agent && Boolean(group.folder); }
    count(group, made, !listed.has(row.pid));
  }
  const share = (usec) => (span > 0 ? Math.round((usec / 10 / span / threads) * 10) / 10 : null);
  const mb = (bytes) => Math.round(bytes / 1024 ** 2);
  const tell = (group) => ({
    cpuPct: share(group.usec), memoryMB: mb(group.bytes),
    programs: [...group.programs].map(([name, p]) => ({ name, count: p.count, cpuPct: share(p.usec), memoryMB: mb(p.bytes) }))
      .sort((a, b) => (b.cpuPct || 0) - (a.cpuPct || 0) || b.memoryMB - a.memoryMB)
      .filter((p, i, list) => i < KEEP || p.memoryMB >= list[KEEP - 1].memoryMB * 2).slice(0, KEEP * 2),
  });
  const sessions = [...owners.values()].map((group) => {
    const ids = [...group.ids];
    let pane = group.pane;
    for (let by = known.starters.get(group.key), i = 0; by && i < 4; by = known.starters.get(by), i += 1) {
      if (by.startsWith('pane:')) { pane ||= by.slice(5); break; }
      if (!ids.includes(by)) ids.push(by);
    }
    return { sessions: ids, pane, folder: group.folder && path.win32.basename(group.folder.replace(/[\\/]+$/, '')), ...tell(group) };
  });
  return { sessions, rest: tell(rest), cpuPct: share(all) };
}

module.exports = { labelOf, sessionUse };
