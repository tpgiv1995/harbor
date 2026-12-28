'use strict';

// What a Codex command record ran, as its author wrote it. Codex records the
// argv it spawned (`powershell.exe -Command <script>`, `bash -lc <script>`); the
// script is that last argument. Any other argv is quoted back into one line, a
// program's own -c (codex's config flag) included.
const SHELL = /^(?:powershell|pwsh|bash|sh|zsh|dash)(?:\.exe)?$/i;
const base = (value) => String(value).split(/[\\/]/).pop();
const word = (value) => (/[\s'"\\$;&|<>]/.test(value) ? `'${value.replaceAll("'", "'\\''")}'` : value);

function codexCommandText(command) {
  if (typeof command === 'string') return command;
  if (!Array.isArray(command) || !command.length) return '';
  const shell = base(command[0]) === 'env' ? 1 : 0;
  const at = SHELL.test(base(command[shell] ?? '')) ? command.findIndex((arg) => /^-(?:Command|l?c)$/i.test(String(arg))) : -1;
  return at >= 0 && at + 1 < command.length ? String(command[at + 1]) : command.map((arg) => word(String(arg))).join(' ');
}

module.exports = { codexCommandText };
