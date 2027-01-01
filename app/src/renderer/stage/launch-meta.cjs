'use strict';

// What a window knows about its own session before the session says anything.
//
// A new session writes no transcript until its first message, so for the whole
// of that window the model chip has nothing to read: the header is null, and
// the rail row (which is about identity, not configuration) carries no model
// either. The chip therefore fell back to the bare provider label, so new
// sessions showed no model at all.
//
// Harbor knows, though. It launched the CLI itself, with `--model` and
// `--effort` on the argv, and the launch event carries both. The rules here are
// what keeps that knowledge alive long enough to be useful.

/**
 * Fold a `session:launched` payload into whatever is already known.
 *
 * The launch flow's own events carry model/effort; the daemon's pane-to-session
 * pairing event (the OTHER way a provisional window learns its real id) carries
 * neither, and it can arrive first. Replacing the record wholesale dropped the
 * launch config on the floor exactly when the window still had no transcript to
 * show it from, so a null NEVER overwrites a known value.
 */
function mergeLaunchMeta(previous, next) {
  const merged = { ...(previous || {}) };
  for (const [key, value] of Object.entries(next || {})) {
    if (value != null) merged[key] = value;
  }
  return merged;
}

/**
 * Record a `session:launched` event against the window it is about.
 *
 * An event can rename a window (`replacesKey`), so it carries the old key's facts
 * forward. It can also name a window that is ALREADY recorded: pairing a pane
 * announces the same id twice, once for the `pane:` key and once for the `live:`
 * one (main/providers/provider-link-events.js), and nobody holds facts under the
 * second. Reading only the replaced key made that second event wipe the plan, the
 * model and the effort off every new Codex window a few seconds after it opened,
 * and the header then drew the default Claude plan's letter over a session on
 * another plan (2027-01-01). What the window knows itself outranks the old key.
 */
function recordLaunch(facts, info) {
  const carried = info.replacesKey ? facts.get(info.replacesKey) : null;
  const merged = mergeLaunchMeta(mergeLaunchMeta(carried, facts.get(info.sessionId)), info);
  facts.set(info.sessionId, merged);
  return merged;
}

/**
 * The row for a window the sidebar model does not describe yet.
 *
 * `live` is the rail's own row for the same pane, when there is one: the daemon
 * says which home the pane started in, so it still knows the plan after a reload
 * has emptied the launch facts. A session of another program is never given the
 * default plan, which is a Claude one: no letter is honest, a wrong one is not.
 */
function launchedRow({ id, meta = null, live = null, profiles = [], defaultProfileId = null }) {
  const provider = meta?.provider || live?.provider || 'claude';
  const cwd = meta?.cwd || live?.cwd || null;
  const known = (plan) => (plan && (!profiles.length || profiles.some((profile) => profile.id === plan)) ? plan : null);
  return {
    id,
    project: live?.project || (cwd ? cwd.split(/[\\/]/).filter(Boolean).pop() : '…'),
    title: 'New session',
    home: known(meta?.account) || known(live?.home) || (provider === 'claude' ? defaultProfileId : null),
    provider,
    model: meta?.model || null,
    modelLabel: meta?.modelLabel || null,
    effort: meta?.effort || null,
    cwd,
    isLive: false,
    paneId: null,
    workspaceId: null,
    isChildTask: false,
    childTitle: null,
  };
}

/**
 * The session row a window should render, with the launch config filled in
 * where the row has nothing.
 *
 * Only ever FILLS: a real fact from the index or the daemon outranks the launch
 * config, because a session can be reconfigured after it starts and the launch
 * argv is then history. Returns the SAME object when there is nothing to add,
 * so a memo does not churn.
 *
 * The ACCOUNT belongs here for the same reason the model does, and leaving it
 * out was worse than leaving out the model, because a missing home does not
 * render as nothing (2026-08-09). `resolveProfile` falls back to the default
 * profile, so a window launched on the third plan drew the FIRST plan's letter:
 * Pat clicked the rail's `S`, got a `T`, and clicked it four more times over two
 * minutes because a badge naming the wrong plan and a button that did nothing
 * look identical. Five sessions where he wanted one.
 *
 * The gap is not small and cannot be closed downstream: a row's `home` comes
 * from the history index, the index is built from transcript files, and a claude
 * session writes no transcript until its first message. Measured on the session
 * that produced the report: launched 15:48:11, transcript born 15:49:57. Harbor
 * knew the account for all 106 of those seconds, having passed
 * `--home <configHome>` on the argv itself.
 */
function withLaunchFacts(session, meta) {
  if (!session || !meta) return session;
  const patch = {};
  if (!session.model && meta.model) patch.model = meta.model;
  if (!session.modelLabel && meta.modelLabel) patch.modelLabel = meta.modelLabel;
  if (!session.effort && meta.effort) patch.effort = meta.effort;
  if (!session.home && meta.account) patch.home = meta.account;
  if (!Object.keys(patch).length) return session;
  return { ...session, ...patch };
}

module.exports = { mergeLaunchMeta, recordLaunch, launchedRow, withLaunchFacts };
