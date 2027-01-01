'use strict';

// How full a session's context is, from what its status line wrote.
//
// Claude Code's own `used_percentage` was measured against the whole window up
// to 2.1.33x and is measured against the AUTO-COMPACT window since (its release
// notes: for the full window, use total_input_tokens / context_window_size). A
// 1M session holding 300,000 tokens read 30 before and 50 after, so the figure
// can neither be shown as "how full" nor be divided back into a window size.
// The two counts mean the same on every version, so they decide when both are
// there; the CLI's percentage stands only when they are not.
//
// Gemini reports the same percentage it draws on its divider. Its denominator can be smaller
// than the raw window and its current_usage omits context counted by the CLI.
const windowSize = (raw) => raw?.context_window_size ?? raw?.context_window?.context_window_size;
const totalTokens = (raw) => raw?.total_input_tokens ?? raw?.context_window?.total_input_tokens;
function requestTokens(raw) {
  const usage = raw?.current_usage ?? raw?.context_window?.current_usage;
  return [usage?.input_tokens, usage?.cache_creation_input_tokens, usage?.cache_read_input_tokens]
    .reduce((sum, count) => sum + (Number.isFinite(count) ? count : 0), 0);
}
// The divider was introduced in 1.5.30. Older status lines still use the per-request counts.
function hasGeminiDivider(raw) {
  if (raw?.provider !== 'gemini' || !Number.isFinite(raw.context_window?.used_percentage)) return false;
  const [major, minor, patch] = String(raw.version).split('.').map(Number);
  return major > 1 || (major === 1 && (minor > 5 || (minor === 5 && patch >= 30)));
}
function contextPercent(raw) {
  const nested = raw?.context_window;
  if (hasGeminiDivider(raw)) return nested.used_percentage;
  const size = windowSize(raw);
  const tokens = requestTokens(raw) || totalTokens(raw);
  if (Number.isFinite(size) && size > 0 && Number.isFinite(tokens) && tokens > 0) return Math.min(100, (tokens / size) * 100);
  const said = raw?.used_percentage ?? nested?.used_percentage;
  return Number.isFinite(said) ? said : null;
}

// Does the transcript's own count of the latest request say more than this status line?
// For Gemini when only its totals are there; for Claude when the window is there and no
// count is (a status line script that does not write total_input_tokens).
function transcriptCountsBetter(raw, { gemini = false } = {}) {
  if (gemini && hasGeminiDivider(raw)) return false;
  if (requestTokens(raw) > 0) return false;
  const total = totalTokens(raw);
  return gemini ? total > 0 : Number.isFinite(windowSize(raw)) && !Number.isFinite(total);
}

module.exports = { contextPercent, transcriptCountsBetter, hasGeminiDivider, requestTokens };
