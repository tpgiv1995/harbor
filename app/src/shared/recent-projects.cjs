'use strict';

// Indexed starts and successful launches only. A reply in an old conversation
// must not move its project ahead of the one just opened.
function recentProjects(rows, include = () => true) {
  const latest = new Map();
  for (const row of rows) {
    const at = row.at ?? Date.parse(row.meta?.start);
    if (!Number.isFinite(at) || !row.cwd || !include(row)) continue;
    const key = /^[a-z]:/i.test(row.cwd) ? row.cwd.replaceAll('/', '\\').toLowerCase() : row.cwd;
    if (!latest.has(key) || latest.get(key).at < at) latest.set(key, { cwd: row.cwd, at });
  }
  return [...latest.values()].sort((a, b) => b.at - a.at).slice(0, 6);
}

module.exports = { recentProjects };
