'use strict';

// The opt-in preferences as the renderer sees them: read once at boot from
// setup:state, changed by the app menu's Preferences and the wizard, applied to the document, and readable by any component that needs
// one (the copy-paste resume command carries the same permission flags a
// launch does). CommonJS only, imported straight from JSX like the other
// renderer-side pure modules.

const { normalizePreferences } = require('../shared/preferences.cjs');

let current = normalizePreferences(null);
const listeners = new Set();

function appPreferences() {
  return current;
}
// For a component that has to follow a change: useSyncExternalStore(subscribePreferences, ...).
function subscribePreferences(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

// The theme is a root attribute, so its stylesheet (reading-theme.css) is
// inert until it is set and the Slate palette is untouched by default.
function applyPreferences(raw, root = globalThis.document?.documentElement) {
  current = normalizePreferences(raw);
  if (root?.dataset) {
    if (current.hideContents === 'off') delete root.dataset.hide;
    else root.dataset.hide = current.hideContents;
    if (current.theme === 'default') delete root.dataset.harborTheme;
    else root.dataset.harborTheme = current.theme;
  }
  for (const listener of listeners) listener();
  return current;
}

// The theme of the last run, applied before main has answered so a chosen theme
// never flashes the default palette.
const THEME_KEY = 'harbor-theme';
// Where storage is blocked, looking at `localStorage` throws by itself, so the
// lookup sits inside the try: this runs before the first paint.
function rememberedTheme(store = () => globalThis.localStorage) {
  try { return store().getItem(THEME_KEY); } catch { return null; }
}
function rememberTheme(theme, store = () => globalThis.localStorage) {
  try { store().setItem(THEME_KEY, theme); } catch { /* the next start flashes, nothing more */ }
}

function rememberedMode(store = () => globalThis.localStorage) {
  try { return normalizePreferences({ hideContents: store().getItem('harbor-hide') }).hideContents; }
  catch { return 'off'; }
}
function rememberMode(mode, store = () => globalThis.localStorage) {
  try { store().setItem('harbor-hide', mode); } catch { /* use the saved config */ }
}

// F8 and Preferences share one writer. Hide immediately, reveal only on
// confirmation. An older broadcast must not undo a newer click.
function preferenceWriter(save) {
  let chain = Promise.resolve();
  let pending = 0;
  let desired = current;
  let changed = false;
  let broadcast;
  function receive(prefs, initial = false) {
    if (initial && changed) return;
    if (pending) {
      // Main broadcasts each save before replying. Another window can
      // already have changed the setting when this window gets its reply.
      broadcast = prefs;
      if (prefs.hideContents === 'all' || (prefs.hideContents === 'others' && current.hideContents === 'off')) {
        applyPreferences({ ...current, hideContents: prefs.hideContents });
      }
      return;
    }
    changed = true;
    desired = applyPreferences(prefs);
    rememberTheme(desired.theme);
    rememberMode(desired.hideContents);
  }
  function update(change) {
    changed = true;
    pending += 1;
    desired = { ...desired, ...change };
    if (change.hideContents === 'all' || (change.hideContents === 'others' && current.hideContents === 'off')) {
      applyPreferences({ ...current, hideContents: change.hideContents });
    }
    chain = chain.then(async () => {
      let result;
      broadcast = null;
      try { result = await save(change); }
      catch (error) { result = { ok: false, reason: error.message }; }
      pending -= 1;
      if (result?.ok) {
        if (!pending) receive(broadcast || result.preferences);
      } else if (change.hideContents || change.contentProtection) {
        applyPreferences({ ...current, hideContents: 'all' });
      }
      if (!pending) desired = current;
      return result;
    });
    return chain;
  }
  return { receive, update, requested: () => desired };
}

module.exports = { rememberedMode, rememberMode, preferenceWriter, appPreferences, subscribePreferences, applyPreferences, rememberedTheme, rememberTheme };
