'use strict';

// Reveals the pane created by a new-session launch under the identity the
// provider can honestly supply. Claude receives a caller-minted id at launch,
// so its first window is real. Codex has no launch-time id and must retain the
// pane-keyed identity until its rollout appears. Gemini (agy) cannot take a
// caller-chosen id either (`--conversation` only resumes an existing one) and
// its conversation id appears after the first prompt, so it opens provisional
// like Codex and upgrades when the linker (the status tee) or the fresh-
// conversation finder names it.
async function revealNewSessionWindow({
  result,
  provider,
  providerHome,
  cwd,
  account,
  model,
  effort,
  stageSlot,
  background = false,
  preIds,
  knownIds,
  sinceMs,
  findFreshPane,
  findFreshTranscript,
  setLink,
  focusPane,
  emitLaunched,
  onPaneReady,
  refreshHistory,
}) {
  if (provider === 'claude' && !result?.sessionId) {
    throw new Error('claude launch returned no session id');
  }
  const fresh = await findFreshPane({ preIds, cwd, paneId: result?.paneId });
  if (!fresh) return;

  const mintedId = provider === 'claude' ? result?.sessionId : null;
  const initialId = mintedId || `pane:${fresh.paneId}`;
  setLink(initialId, fresh);
  if (!background) Promise.resolve(focusPane(fresh)).catch(() => {});
  emitLaunched({
    sessionId: initialId,
    paneId: fresh.paneId,
    cwd,
    account,
    provider,
    model,
    effort,
    ...(Number.isInteger(stageSlot) && stageSlot >= 0 && stageSlot < 16 ? { stageSlot } : {}),
    ...(mintedId ? {} : { provisional: true }),
    ...(background ? { background: true } : {}),
  });

  await onPaneReady(initialId, fresh);
  if (mintedId) return;

  const freshSessionId = await findFreshTranscript({
    cwd,
    provider,
    sinceMs,
    knownIds,
    paneId: fresh.paneId,
    timeoutMs: 10 * 60_000,
    ...(providerHome ? { home: providerHome } : {}),
  });
  if (!freshSessionId) return;
  setLink(freshSessionId, fresh);
  emitLaunched({
    sessionId: freshSessionId,
    paneId: fresh.paneId,
    cwd,
    account,
    provider,
    model,
    effort,
    replacesKey: initialId,
  });
  await refreshHistory();
}

module.exports = { revealNewSessionWindow };
