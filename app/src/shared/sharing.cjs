'use strict';

const choices = [
  { value: 'off', label: 'Show all' }, { value: 'others', label: 'Hide others' }, { value: 'all', label: 'Hide all' },
];
const nextMode = (mode) => ({ off: 'others', others: 'all', all: 'off' })[mode] || 'others';
const hidden = (mode, selected) => mode === 'all' || (mode === 'others' && !selected);
const banner = (mode) => mode === 'others' ? 'Other windows hidden · F8 twice to show' : mode === 'all' ? 'Contents hidden · F8 to show' : '';
const notice = (blocked) => blocked ? 'A session needs an answer' : 'A session finished';
const actions = [
  { id: 'hide', label: 'Hide contents', words: 'privacy screen sharing show all hide other windows', keys: 'F8', group: 'Sharing' },
  { id: 'protect', label: 'Leave Harbor out of screen shares', words: 'privacy protection screenshots', group: 'Sharing' },
  { id: 'prefs', label: 'Preferences', words: 'settings privacy', group: 'Sharing' },
];
function facts({ number, model, letter, waiting, working, lastActiveMs }) {
  return [number && 'Window ' + number, waiting ? 'Needs you' : working ? 'Working' : 'Idle',
    model, letter, lastActiveMs > 0 && new Date(lastActiveMs).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })].filter(Boolean).join(' · ');
}
function protect(windows, enabled) {
  for (const win of windows) if (!win.isDestroyed()) win.setContentProtection(enabled === true);
}
module.exports = { choices, nextMode, hidden, banner, notice, actions, facts, protect };
