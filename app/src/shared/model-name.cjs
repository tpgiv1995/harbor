'use strict';

// THE one rule for what a model is called, from its id: 'claude-opus-5-6' is "Opus 5.6", 'gpt-6.3-astra' is
// "GPT-6.3 Astra". Derived, never a table, so a new model needs no change here. The maker is left out because its logo
// stands beside the name. The transcript reader, the desktop's chips and lists and the phone all use this; each had its
// own copy or none, and a window waiting for its first message read "claude-opus-5-6" (2026-12-30).
function modelName(modelId) {
  return String(modelId || '')
    .replace(/^claude-/, '')
    .replace(/-\d{8}$/, '')
    .split('-')
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ')
    .replace(/^Gpt (?=\d)/, 'GPT-')
    // Split version segments read as a version, not two numbers: "Opus 4 5" becomes "Opus 4.5".
    .replace(/(\d) (\d)/, '$1.$2');
}

// The same name where the provider's logo stands right beside it: the maker is not said twice, so "GPT-6.3 Astra" is
// "6.3 Astra" and "Gemini 4 Hydrogen" is "4 Hydrogen". Only under the maker's own logo: a GPT that Cursor runs keeps its
// GPT. And never down to a bare number ("GPT-6" stays).
const MAKER = { claude: /^Claude /i, codex: /^GPT[- ]/i, gemini: /^Gemini /i };
function besideLogo(name, provider = 'claude') {
  const full = String(name || ''), short = MAKER[provider] ? full.replace(MAKER[provider], '') : full;
  return /[a-z]/i.test(short) ? short : full;
}

module.exports = { modelName, besideLogo };
