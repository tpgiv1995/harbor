'use strict';
function linesOf(text, failed = false, all = false) {
  const rows = text.replace(/\r?\n$/, '').split(/\r?\n/);
  const count = rows.length;
  const folded = count > 24;
  const length = folded && !all ? 8 : count;
  const start = failed ? count - length : 0;
  return { count, folded, start, lines: rows.slice(start, start + length) };
}
const fails = (line) => /^\s*(?:not ok\b|[✖×❯]|fail(?:ed)?\b|error\b|(?:#|ℹ)\s*fail [1-9]|[1-9]\d* failed\b)/i.test(line);
module.exports = { linesOf, fails };
