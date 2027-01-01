'use strict';

// Asked of every session on every refresh, twice: the first letter settles nearly all of them.
const batchTitled = (text) => Boolean(text) && (String(text).charCodeAt(0) | 32) === 98 && /^BATCH TITLE:/i.test(String(text));
function headlessGemini(row) {
  return row?.provider === 'gemini' && row.headless === true && !row.nativeParent && !row.railPromoted;
}

function subSessionKind(row) {
  if (!row) return null;
  // A person pinned this machine-made session to the rail (2026-10-31, for an
  // agent thread they talk to directly). It is then an ordinary
  // conversation everywhere: listed, searchable, resumable, writable.
  if (row.railPromoted) return null;
  if (row.isChildTask || batchTitled(row.firstPrompt) || batchTitled(row.title)) return 'batch worker';
  if ((row.provider || 'claude') === 'claude' && row.entrypoint === 'sdk-cli') return 'headless Claude';
  // A print-mode `agy -p` run lands in the same store as a typed conversation with
  // the same records. Provider history marks it headless when none of the files only
  // the interactive TUI writes (annotations, history.jsonl, a summaries title) name it.
  if (headlessGemini(row) && !row.delegatedBy) return 'headless Gemini';
  if (row.provider === 'codex') {
    const lineage = row.lineage || {};
    const source = row.source?.subagent;
    if (lineage.kind === 'guardian' || source?.other === 'guardian' || source === 'other') return 'approval review';
    if (String(lineage.kind || '').startsWith('subagent') || source) return 'sub-agent';
    if (lineage.originator === 'codex_exec' || row.originator === 'codex_exec' || lineage.kind === 'exec') return 'exec run';
  }
  return row.delegatedBy ? 'sub-agent' : null;
}
function isSubSession(row) { return Boolean(subSessionKind(row)); }
// Whether a row is listed under its project when nobody is searching: Orch
// workers never are, and another agent's child only while it runs. A person's
// pin overrides both.
function listedByDefault(row) { return Boolean(row.railPromoted) || (!row.isChildTask && (!row.delegatedBy || Boolean(row.isLive))); }
function railSessionVisible(row) { return !isSubSession(row) || Boolean(row.isLive); }
function subSessionReadOnly(row) {
  if (!row) return false;
  // A log from a different operating system can be read from search.
  // Its working directory cannot be used to resume a session here.
  if (row.isWindowsEra || subSessionKind(row) === 'batch worker') return true;
  return Boolean((row.isSubSession || isSubSession(row)) && !(row.isLive && row.isLiveInteractive));
}
// A historical launch mode is not the mode of a resumed foreground process.
// Unknown argv is deliberately not evidence of an interactive TUI.
function interactiveAgentArgv(provider, argv) {
  if (!Array.isArray(argv) || !argv.length) return null;
  const binaryPattern = provider === 'claude' ? /(?:^|[/\\])claude(?:\.exe|\.cmd|\.js)?$|claude-code[/\\]cli\.js$/i
    : provider === 'codex' ? /(?:^|[/\\])codex(?:\.exe|\.cmd|\.js)?$/i
      : provider === 'gemini' ? /(?:^|[/\\])agy(?:\.exe|\.cmd)?$/i
        // On Windows it runs as node.exe with the index.js of one build.
        : provider === 'cursor' ? /(?:^|[/\\])cursor-agent(?:\.exe|\.cmd|\.ps1)?$|[/\\]cursor-agent[/\\]versions[/\\][^/\\]+[/\\]index\.js$/i : null;
  const binary = binaryPattern ? argv.findIndex((arg) => binaryPattern.test(arg)) : -1;
  if (binary < 0) return null;
  const args = argv.slice(binary + 1);
  if (provider === 'claude') return !args.some((arg) => arg === '-p' || arg === '--print' || arg.startsWith('--print='));
  if (provider === 'codex') return !args.some((arg) => arg === 'exec' || arg === 'e');
  // agy: -p, --print and its other name --prompt are a headless run; acp, models and update are not a TUI either.
  const headless = (names) => args.some((arg) => names.some((name) => arg === name || (name.startsWith('--') && arg.startsWith(`${name}=`))));
  if (provider === 'gemini') return !headless(['-p', '--print', '--prompt']) && !['acp', 'models', 'update'].includes(args[0]);
  if (provider === 'cursor') return !headless(['-p', '--print']) && !['acp', 'mcp', 'models', 'update', 'login', 'logout', 'status', 'about'].includes(args[0]);
  return null;
}

// A bounded, independently requested page. No prompt bodies or lineage trees
// cross the bridge here. Search deliberately belongs to Orch, not the rail.
function listSubSessions(rows, { query = '', older = false, offset = 0, limit = 100, now = Date.now() } = {}) {
  const needle = String(query).trim().toLowerCase();
  const byId = new Map(rows.map((row) => [row.id, row]));
  const eligible = rows.filter((row) => isSubSession(row)
    && (older || row.isLive || (row.lastActiveMs || Date.parse(row.lastActive) || 0) >= now - 7 * 86400000)
    && (!needle || `${row.title}\n${row.project}\n${row.firstPrompt || ''}`.toLowerCase().includes(needle)))
    .sort((a, b) => (b.lastActiveMs || Date.parse(b.lastActive) || 0) - (a.lastActiveMs || Date.parse(a.lastActive) || 0) || a.id.localeCompare(b.id));
  const start = Math.max(0, Math.floor(Number(offset) || 0));
  const count = Math.max(1, Math.min(200, Math.floor(Number(limit) || 100)));
  const groups = new Map();
  for (const row of eligible.slice(start, start + count)) {
    const parentId = row.delegatedBy || row.lineage?.parentThreadId || null;
    const parent = parentId && byId.get(parentId);
    const key = parentId ? `parent:${parentId}` : `project:${row.project || 'Unknown project'}`;
    if (!groups.has(key)) groups.set(key, { key, parentId, label: parent?.title || (parentId ? 'Parent session' : row.project || 'Unknown project'), linked: Boolean(parentId), sessions: [] });
    groups.get(key).sessions.push({ id: row.id, provider: row.provider || 'claude', kind: subSessionKind(row), title: row.title,
      project: row.project, lastActiveMs: row.lastActiveMs || Date.parse(row.lastActive) || 0,
      status: row.isLive ? (row.agentStatus || 'live') : (row.dormant ? 'sleeping' : 'no live pane'), isSubSession: true });
  }
  return { groups: [...groups.values()], total: eligible.length, offset: start, nextOffset: start + count < eligible.length ? start + count : null };
}

module.exports = { headlessGemini, subSessionKind, isSubSession, listedByDefault, railSessionVisible, subSessionReadOnly, interactiveAgentArgv, listSubSessions };
