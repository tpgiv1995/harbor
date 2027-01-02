'use strict';

const { startsBlock } = require('./compose-doc.cjs');

// Slash-command recognition over the WHOLE draft, not just position 0.
//
// 2026-07-25: in longer messages a slash command was not recognized or shown
// in its own colour. Long messages often carry the command
// after other text (the /quality-appended-at-the-end pattern), and the old
// parser anchored on the start of the draft, so recognition simply never ran.
//
// Two tiers, deliberately different, because a leading slash declares command
// INTENT while a slash later in prose is usually a file path:
// - The LEADING token (very start of the draft) keeps the original semantics:
//   recolored valid-or-invalid, the valid/unknown hint, and the suggestion
//   popup with prefix + substring matching.
// - A NON-LEADING token is recolored ONLY when it exactly matches a known
//   command (a path must never light up red as "unknown command"), and only
//   the token still being typed at the very end of the draft opens the popup,
//   prefix-matched, needing at least one character after the slash.

// A CODEX SKILL IS WRITTEN $name, and Codex windows list theirs under that name.
// A dollar sign also starts prices and variables, so a $ token is never "unknown":
// it is painted only when it names a listed skill, wherever it stands, and offers
// a list only once a character follows it.

// Every whitespace-delimited token that begins with '/' or '$'.
function parseSlashTokens(text) {
  const value = String(text || '');
  const tokens = [];
  const re = /(^|\s)([/$][^\s]*)/g;
  let match;
  while ((match = re.exec(value)) !== null) {
    tokens.push({ start: match.index + match[1].length, token: match[2] });
  }
  return tokens;
}

// The token the user is typing right now: it must run to the exact end of the
// draft. Anything else (a space typed after it, text beyond it) is committed
// prose and must not pop suggestions.
function activeSlashToken(text, tokens) {
  const value = String(text || '');
  const last = tokens.length ? tokens[tokens.length - 1] : null;
  if (!last) return null;
  if (last.start + last.token.length !== value.length) return null;
  return last;
}

// THE COMMAND BEING TYPED IS WHERE THE CARET IS (2027-01-02). "/acc" typed in front of
// words already in the box had text behind it, so it read as finished prose: no list,
// and red. The token now runs up to the caret, whatever follows. `text` is what the
// box shows, and `start` counts in it.
function slashAtCaret(text, caret) {
  const token = /(?:^|\s)([/$]\S*)$/.exec(String(text || '').slice(0, caret))?.[1];
  return token ? { start: caret - token.length, token } : null;
}

// What a choice there replaces: the letters typed, or the whole word when it is this
// command's own beginning ("/qual|ity"). One space behind it is taken along, because
// the choice brings its own and the caret goes after it.
function commandAtCaret(text, active, command) {
  const whole = /^\S*/.exec(text.slice(active.start))[0];
  const own = command.name.toLowerCase().startsWith(whole.toLowerCase());
  const end = active.start + (own ? whole : active.token).length;
  return { start: active.start, end: end + (/^[ \u00a0]/.test(text.slice(end)) ? 1 : 0),
    insert: commandText(command, text.slice(0, active.start)) + ' ' };
}

// Suggestion list for the active token. Leading keeps the historical
// prefix-or-substring match; non-leading is prefix-only and needs at least
// "/x" so typing a path ("/home/...") barely flashes the popup.
function slashMatchesFor(active, commands) {
  if (!active) return [];
  const needle = active.token.toLowerCase();
  // Each mark offers its own kind: a skill named $hyperframes is no answer to /per.
  const list = (Array.isArray(commands) ? commands : []).filter((command) => command.name[0] === needle[0]);
  if (active.start === 0 && needle[0] === '/') {
    return list.filter((command) => command.name.toLowerCase().startsWith(needle)
      || command.name.toLowerCase().includes(needle.slice(1)));
  }
  if (needle.length < 2) return [];
  return list.filter((command) => command.name.toLowerCase().startsWith(needle));
}

// Paint plan: every token tagged with the colour it should get, keeping its
// offsets so the caller can find it again.
//
// 'ok' = exact known command; 'bad' = unknown LEADING token (command intent
// that will not resolve); a non-leading unknown stays 'plain', because it is
// almost always a file path and a path must never light up red as a failed
// command.
//
// The composer turns these offsets into DOM Ranges for the CSS Custom
// Highlight API. This is the ONLY place the rule lives, so the colour in the
// composer and any other consumer can never drift apart.
function classifySlashTokens(tokens, knownNames, text = '') {
  const known = knownNames?.native || (knownNames instanceof Set ? knownNames : new Set(knownNames || []));
  return (tokens || []).map(({ start, token }) => {
    const isKnown = known.has(token) || (knownNames?.shared?.has(token) && useBefore(text.slice(0, start)));
    return { start, token, kind: isKnown ? 'ok' : (start === 0 && token[0] === '/' ? 'bad' : 'plain') };
  });
}

// What the composer chrome (stack shadow, hint badge) should say. The leading
// token keeps its valid/invalid verdict; without one, any known token later in
// the draft reads as valid; otherwise no slash chrome at all.
function slashChrome(tokens, knownNames, text = '') {
  if (!tokens.length) return { active: false, valid: null };
  const classified = classifySlashTokens(tokens, knownNames, text);
  const leading = classified[0].start === 0 && classified[0].token[0] === '/' ? classified[0] : null;
  if (leading) return { active: true, valid: leading.kind === 'ok' };
  const anyKnown = classified.some(({ kind }) => kind === 'ok');
  return anyKnown ? { active: true, valid: true } : { active: false, valid: null };
}

// Both clients use these rows in the composer. A native skill or command
// wins a name collision. The Shared commands picker still offers the prompt.
function commandRows(caps) {
  const own = caps?.commands || [];
  if (!caps?.sharedCommands?.length) return own;
  const taken = new Set(own.map(c => c.name.toLowerCase()));
  return own.concat(caps.sharedCommands.filter(c => !taken.has(c.name.toLowerCase())));
}

function commandNames(commands) {
  const native = new Set(), shared = new Set();
  for (const c of commands || []) (c.source === 'shared' ? shared : native).add(c.name);
  return { native, shared };
}

const useBefore = before => /(?:^|\s)use\s+$/i.test(before);
function commandText(command, before = '') {
  return command.source === 'shared' && !useBefore(before) ? 'Use ' + command.name : command.name;
}

function readyCommand(active, matches, text) {
  if (!active) return false;
  // Adding shared prompts must not change which native commands send on Enter.
  if (matches.length === 1) return commandText(matches[0], text.slice(0, active.start)) === active.token;
  const native = matches.filter(c => c.source !== 'shared');
  return native.length === 1 && native[0].name === active.token;
}

// Never rewrite a send. A click, Tab, or Enter on a suggestion makes the
// literal text visible first. A choice from the picker takes the existing
// draft as its arguments without discarding any of it.
function chooseCommand(text, active, command, space = true) {
  if (!command?.name) return text;
  if (!active) return commandText(command) + (startsBlock(text) ? ' \n' : ' ') + text;
  if (text.slice(active.start) !== active.token) return text;
  const before = text.slice(0, active.start);
  return before + commandText(command, before) + (space || command.source === 'shared' ? ' ' : '');
}

// A second pick can correct the first. Strip only a prefix this picker put
// here, or finish this same name when it was typed out by hand.
function pickForDraft(text, command, previous = '') {
  const prefix = commandText(command);
  if (previous && (text === previous || text.startsWith(previous + ' '))) {
    return { prefix, text: prefix + text.slice(previous.length) };
  }
  for (const match of [prefix, command.name]) {
    if (text === match) return { prefix, text: prefix + ' ' };
    if (text.startsWith(match) && /\s/.test(text[match.length])) return { prefix, text: prefix + text.slice(match.length) };
  }
  const active = activeSlashToken(text, parseSlashTokens(text));
  if (active && command.name.startsWith(active.token)) {
    const next = chooseCommand(text, active, command);
    return { prefix: next.startsWith(prefix + ' ') ? prefix : '', text: next };
  }
  return { prefix, text: chooseCommand(text, null, command) };
}

module.exports = {
  commandRows, commandNames, commandText, readyCommand, chooseCommand, pickForDraft,
  parseSlashTokens,
  activeSlashToken,
  slashAtCaret,
  commandAtCaret,
  slashMatchesFor,
  classifySlashTokens,
  slashChrome,
};
