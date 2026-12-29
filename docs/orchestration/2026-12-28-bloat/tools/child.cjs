// One version's list on the live store, read only, with a cache folder of its own and made-up panes. Started by run.mjs.
const [,, root, label, cache, panesFile] = process.argv;
const fs = require('fs'), path = require('path'), os = require('os');
const { EventEmitter } = require('events');
const S = path.join(root, 'app', 'src');
const real = JSON.parse(fs.readFileSync(path.join(os.homedir(), '.harbor', 'config.json'), 'utf8'));
const { createHistoryProvider } = require(path.join(S, 'main/providers/history.js'));
const { createSidebarBridge } = require(path.join(S, 'main/sidebar-bridge.js'));
const shared = require(path.join(S, 'shared/project-label.cjs')).projectLabelForCwd;
const isNew = label.startsWith('new');
const panes = JSON.parse(fs.readFileSync(panesFile, 'utf8'));
const t0 = performance.now();
const errors = [];
const projectsDir = real.paths?.projectsDir || path.join(os.homedir(), '.claude', 'projects');
const f = (n) => path.join(cache, n);

const history = createHistoryProvider({
  projectsPath: projectsDir, cacheDir: cache, profiles: real.profiles, titlesFile: f('session-titles.json'),
  ...(isNew
    ? { program: 'phone', providers: { metadataFile: f('provider-session-metadata.json'), factsFile: f('provider-row-facts.json') } }
    : { indexReadOnly: true }),
});
history.on('log', (l) => errors.push('log: ' + String(l).slice(0, 300)));
history.on('watch-error', (e) => errors.push('watch: ' + e.message));

const subscription = new EventEmitter();
subscription.close = () => {};
const client = {
  bootstrap: async () => ({
    snapshot: { workspaces: [{ workspace_id: 'w1', label: 'x', cwd: 'C:\\dev' }], panes: panes.map((p) => ({ ...p.pane })) },
    subscription,
  }),
  processInfo: async (id) => ({ process_info: { foreground_processes: panes.find((p) => p.pane.pane_id === id)?.processes || [] } }),
  dormantSessions: async () => ({}),
  request: async () => { throw new Error('not here'); },
  close() {},
};
const bridge = createSidebarBridge({
  liveSessions: null,
  ownerOptions: { contextCacheDir: path.join(os.homedir(), '.cache', 'harbor', 'context') },
  projectLabelForCwd: (c) => shared(c),
  history, profiles: real.profiles,
  createControlClient: () => client,
  delegationLinksFile: f('delegation-links.json'),
  sessionNamesFile: f('session-names.json'),
  railPromotionsFile: f('rail-promotions.json'),
  delegationScanCacheFile: f('background-fold-2.json'),
  ...(isNew ? {} : { providerMetadataFile: f('provider-session-metadata.json'), providerFactsCacheFile: f('provider-row-facts.json') }),
});
bridge.emitter.on('error', (e) => errors.push(String(e?.stack || e).slice(0, 400)));

const say = (m) => process.send(m);
const mem = () => {
  const m = process.memoryUsage();
  return { rssMB: Math.round(m.rss / 1048576), heapMB: Math.round(m.heapUsed / 1048576), heapTotalMB: Math.round(m.heapTotal / 1048576) };
};
const complete = () => !isNew || (history.isComplete() && bridge.settled());

(async () => {
  await bridge.start();
  say({ ready: Math.round(performance.now() - t0), rows: bridge.getHistoryRows().length });
  if (!isNew) bridge.startBackgroundMigration?.();
  const wait = setInterval(() => {
    if (!complete()) return;
    clearInterval(wait);
    say({ complete: Math.round(performance.now() - t0), rows: bridge.getHistoryRows().length, ...mem() });
  }, 100);
})().catch((e) => say({ failed: String(e.stack) }));

async function dump(m) {
  const at = Date.now();
  const rows = bridge.getHistoryRows();
  const ids = rows.map((r) => r.id);
  const pick = ids.filter((_x, i) => i % 97 === 0).concat(ids.slice(0, 120)).concat(m.pick || []);
  const out = {
    at, rows, errors,
    readOnly: Object.fromEntries(ids.map((id) => [id, Boolean(bridge.isDelegated(id))])),
    panes: Object.fromEntries(panes.map((p) => [p.pane.pane_id, [Boolean(bridge.isDelegatedPane(p.pane.pane_id)), bridge.notificationState(p.pane.pane_id)]])),
    model: bridge.getState().model, groups: bridge.listDelegations(), codexLogs: bridge.codexLogs(),
    sub: {}, meta: {}, preview: {},
  };
  for (const q of m.words) {
    for (const older of [false, true]) out.sub[q + (older ? '+older' : '')] = bridge.listSubSessions({ query: q, older, limit: 200, now: m.now });
  }
  for (const id of pick) out.meta[id] = await bridge.getSessionMeta(id).catch((e) => 'ERR ' + e.message);
  for (const id of pick.filter((_x, i) => i % 5 === 0)) {
    out.preview[id] = await Promise.resolve(bridge.getSessionPreview(id)).catch((e) => 'ERR ' + e.message);
  }
  out.homes = await history.sessionHomes();
  const plain = (_k, v) => (v instanceof Map ? Object.fromEntries(v) : v instanceof Set ? [...v] : v);
  fs.writeFileSync(m.file, JSON.stringify(out, plain));
  say({ dumped: m.file, took: Date.now() - at });
}

process.on('message', async (m) => {
  try {
    if (m.do === 'stats') say({ stats: { cpu: process.cpuUsage(), at: performance.now(), ...mem() }, errors: errors.length });
    if (m.do === 'refresh') {
      const s = performance.now();
      await bridge.refreshHistory();
      await bridge.refreshDelegations();
      say({ refreshed: Math.round(performance.now() - s) });
    }
    if (m.do === 'hold') { bridge.holdRefreshes(); say({ held: true }); }
    if (m.do === 'periodic') { const s = performance.now(); const n = await bridge.refreshHistory(); say({ periodic: Math.round(performance.now() - s), names: n }); }
    if (m.do === 'release') { const s = performance.now(); const n = await bridge.releaseRefreshes(); say({ released: Math.round(performance.now() - s), names: n }); }
    if (m.do === 'dump') await dump(m);
    if (m.do === 'end') { await bridge.close(); await history.close?.(); process.exit(0); }
  } catch (e) { say({ failed: String(e.stack) }); }
});
