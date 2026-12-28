'use strict';

function available(name, commands) {
  const command = String(name || '').trim().replace(/^\//, '');
  if (!/^[\w][\w.:~-]*$/.test(command)) return '';
  return commands?.some(c => c.name === '/' + command) ? '/' + command : '';
}

function folderKey(folder) {
  const path = folder.replace(/[\\/]+$/, '');
  return 'harbor-first:' + (/^[a-z]:/i.test(path) ? path.replaceAll('\\', '/').toLowerCase() : path);
}

function enabled(folder, storage = globalThis.localStorage) {
  try { return Boolean(folder && storage.getItem(folderKey(folder)) === '1'); }
  catch { return false; }
}

async function lookup(api, name, folder, provider, account) {
  if (!name || !folder) return '';
  try {
    const result = await api.capabilities.get({ provider, profileId: account, cwd: folder });
    return result.ok ? available(name, result.capabilities.commands) : '';
  } catch { return ''; }
}

function outgoing(command, text) {
  if (!command || /^\s*\//.test(text)) return text;
  return text ? command + ' ' + text : command;
}

function move(pending, from, to) {
  if (from === to || !pending.has(from)) return;
  pending.set(to, pending.get(from));
  pending.delete(from);
}
module.exports = { enabled, available, folderKey, lookup, outgoing, move };
