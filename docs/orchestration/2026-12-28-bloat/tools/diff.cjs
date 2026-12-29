// Every row and every answer of both dumps. A row whose file was written to around the dump is counted apart.
// Usage: node diff.cjs <out dir>
const fs = require('fs'), path = require('path');
const D = process.argv[2];
const A = JSON.parse(fs.readFileSync(path.join(D, 'old.json'), 'utf8')), B = JSON.parse(fs.readFileSync(path.join(D, 'new.json'), 'utf8'));
const canon = (v) => (Array.isArray(v) ? v.map(canon) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().filter((k) => v[k] !== undefined).map((k) => [k, canon(v[k])])) : v);
const same = (x, y) => JSON.stringify(canon(x)) === JSON.stringify(canon(y));
const since = Math.min(A.at, B.at) - 120_000;
const written = new Map();
const moving = (row) => {
  if (!row?.path) return false;
  if (!written.has(row.path)) { let t = Infinity; try { t = fs.statSync(row.path).mtimeMs; } catch { /* gone: moving */ } written.set(row.path, t > since); }
  return written.get(row.path);
};
const a = new Map(A.rows.map((r) => [r.id, r])), b = new Map(B.rows.map((r) => [r.id, r]));
const short = (v) => { const s = JSON.stringify(v); return s === undefined ? 'none' : s.length > 130 ? s.slice(0, 130) + '...' : s; };
const report = (name, list, total) => { console.log(`${name}: ${total} compared, ${list.length} differ`); for (const x of list.slice(0, 5)) console.log('   ', x); };

console.log(`rows: old ${a.size}, new ${b.size}; dumps ${Math.abs(A.at - B.at)} ms apart; errors old ${A.errors.length}, new ${B.errors.length}`);
for (const [w, l] of [['old', A.errors], ['new', B.errors]]) for (const e of l.slice(0, 3)) console.log('   ', w, e.slice(0, 220));
const only = (x, y) => [...x.values()].filter((r) => !y.has(r.id));
report('only in old', only(a, b).map((r) => `${r.id} ${r.provider || 'claude'} ${moving(r) ? 'being written' : 'STILL'} ${r.path}`), a.size);
report('only in new', only(b, a).map((r) => `${r.id} ${r.provider || 'claude'} ${moving(r) ? 'being written' : 'STILL'} ${r.path}`), b.size);

const fields = {}; let still = 0, movingRows = 0;
for (const [id, x] of a) {
  const y = b.get(id); if (!y) continue;
  const p = { ...x, meta: x.meta && { ...x.meta } }, q = { ...y, meta: y.meta && { ...y.meta } };
  if (p.meta) delete p.meta.firstPrompt; // the long copy stays in the database, on purpose
  if (same(p, q)) continue;
  if (moving(x)) { movingRows += 1; continue; }
  still += 1;
  for (const k of new Set([...Object.keys(p), ...Object.keys(q)])) if (!same(p[k], q[k])) {
    if (k === 'meta') { for (const m of new Set([...Object.keys(p.meta || {}), ...Object.keys(q.meta || {})])) if (!same(p.meta?.[m], q.meta?.[m])) (fields['meta.' + m] ||= []).push([x, p.meta?.[m], q.meta?.[m]]); }
    else (fields[k] ||= []).push([x, p[k], q[k]]);
  }
}
console.log(`rows of files nobody writes to: ${still} differ; of files being written: ${movingRows} differ`);
for (const [k, l] of Object.entries(fields).sort((x, y) => y[1].length - x[1].length)) {
  const by = {}; for (const [r] of l) by[r.provider || 'claude'] = (by[r.provider || 'claude'] || 0) + 1;
  console.log(`  field ${k}: ${l.length} ${JSON.stringify(by)}`);
  for (const [r, o, n] of l.slice(0, 3)) console.log(`     ${r.id.slice(0, 13)} old ${short(o)} | new ${short(n)}`);
}
const orderA = A.rows.filter((r) => b.has(r.id) && !moving(r)).map((r) => r.id), orderB = B.rows.filter((r) => a.has(r.id) && !moving(a.get(r.id))).map((r) => r.id);
let at = orderA.findIndex((x, i) => x !== orderB[i]), off = orderA.filter((x, i) => x !== orderB[i]).length;
console.log(`order of the list: ${off ? off + ' places differ, first at ' + at + ' ' + orderA[at] + ' / ' + orderB[at] + ' ' + a.get(orderA[at]).lastActive + ' / ' + a.get(orderB[at]).lastActive : 'the same'}`);

report('may be written to', Object.keys(A.readOnly).filter((id) => id in B.readOnly && A.readOnly[id] !== B.readOnly[id]).map((id) => `${id} ${a.get(id).provider || 'claude'} read only: old ${A.readOnly[id]} new ${B.readOnly[id]} ${moving(a.get(id)) ? '(being written)' : ''} ${b.get(id).unread ? 'unread' : ''} ${a.get(id).entrypoint}`), Object.keys(A.readOnly).length);
report('panes', Object.keys(A.panes).filter((k) => !same(A.panes[k], B.panes[k])).map((k) => `${k} old ${short(A.panes[k])} new ${short(B.panes[k])}`), Object.keys(A.panes).length);

const pa = A.model.projects, pb = B.model.projects;
console.log(`rail: old ${pa.length} projects, new ${pb.length}; project order ${same(pa.map((p) => p.id ?? p.key ?? p.name ?? p.label), pb.map((p) => p.id ?? p.key ?? p.name ?? p.label)) ? 'the same' : 'DIFFERS'}`);
const rail = (ps) => new Map(ps.flatMap((p) => p.sessions.map((s, i) => [s.id, { ...s, _project: p.name ?? p.label ?? p.key, _place: i, meta: undefined }])));
const ra = rail(pa), rb = rail(pb), railDiff = {};
for (const [id, x] of ra) { const y = rb.get(id); if (!y) { (railDiff['not there'] ||= []).push(id); continue; } if (moving(a.get(id))) continue; for (const k of new Set([...Object.keys(x), ...Object.keys(y)])) if (!same(x[k], y[k])) (railDiff[k] ||= []).push(`${id.slice(0, 13)} old ${short(x[k])} | new ${short(y[k])}`); }
console.log(`rail rows: old ${ra.size}, new ${rb.size}, fields that differ:`, Object.keys(railDiff).length ? '' : 'none'); for (const [k, l] of Object.entries(railDiff)) { console.log(`  ${k}: ${l.length}`); for (const s of l.slice(0, 3)) console.log('     ', s); }

const g = (l) => new Map((l || []).map((x) => [x.parentId || x.id || x.key, x])); const ga = g(A.groups), gb = g(B.groups);
report('groups of helpers', [...new Set([...ga.keys(), ...gb.keys()])].filter((k) => !same(ga.get(k), gb.get(k))).map((k) => `${k} ${ga.has(k) ? '' : 'only new'}${gb.has(k) ? '' : 'only old'} ${moving(a.get(k)) ? '(parent being written)' : ''} ${ga.has(k) && gb.has(k) ? Object.keys(ga.get(k)).filter((f) => !same(ga.get(k)[f], gb.get(k)[f])).map((f) => f + ' ' + short(ga.get(k)[f]) + ' | ' + short(gb.get(k)[f])).join('; ').slice(0, 420) : ''}`), ga.size);
report('searches', Object.keys(A.sub).filter((k) => !same(A.sub[k], B.sub[k])).map((k) => { const x = A.sub[k], y = B.sub[k]; const ia = x.groups.flatMap((q) => q.sessions), ib = new Map(y.groups.flatMap((q) => q.sessions).map((s) => [s.id, s])); const d = ia.filter((s) => !same(s, ib.get(s.id)) && !moving(a.get(s.id))); return `"${k}" total ${x.total}/${y.total}, resting sessions that differ ${d.length} ${short(d[0])} ${short(d[0] && ib.get(d[0].id))}`; }), Object.keys(A.sub).length);
const metaDiff = Object.keys(A.meta).filter((id) => id in B.meta && !moving(a.get(id))).filter((id) => { const x = { ...A.meta[id] }, y = { ...B.meta[id] }; if (typeof A.meta[id] === 'string' || typeof B.meta[id] === 'string') return A.meta[id] !== B.meta[id]; delete x.firstPrompt; delete y.firstPrompt; return !same(x, y); });
report('facts asked by id', metaDiff.map((id) => `${id} old ${short(A.meta[id])} new ${short(B.meta[id])}`), Object.keys(A.meta).length);
report('previews', Object.keys(A.preview).filter((id) => id in B.preview && !moving(a.get(id)) && !same(A.preview[id], B.preview[id])).map((id) => { const x = String(typeof A.preview[id] === 'string' ? A.preview[id] : JSON.stringify(A.preview[id])), y = String(typeof B.preview[id] === 'string' ? B.preview[id] : JSON.stringify(B.preview[id])); let i = 0; while (i < x.length && x[i] === y[i]) i += 1; return `${id} from character ${i}: old "${x.slice(Math.max(0, i - 20), i + 70)}" new "${y.slice(Math.max(0, i - 20), i + 70)}"`; }), Object.keys(A.preview).length);
const ha = A.homes || {}, hb = B.homes || {}; report('plan of a session', [...new Set([...Object.keys(ha), ...Object.keys(hb)])].filter((k) => !same(ha[k], hb[k])).map((k) => `${k} old ${short(ha[k])} new ${short(hb[k])} ${a.has(k) ? '' : '(no such row)'}`), Object.keys(ha).length);
const la = new Map((A.codexLogs || []).map((x) => [x.file, x])), lb = new Map((B.codexLogs || []).map((x) => [x.file, x])); report('Codex logs', [...new Set([...la.keys(), ...lb.keys()])].filter((k) => !same(la.get(k), lb.get(k)) && !moving({ path: k })).map((k) => `${path.basename(k)} old ${short(la.get(k))} new ${short(lb.get(k))}`), la.size);
