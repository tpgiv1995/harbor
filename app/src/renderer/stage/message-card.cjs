'use strict';

// A MESSAGE SOMEBODY WILL PASTE IS NOT CODE (2026-12-28). Agents hand over a Teams or
// email draft in a fenced block, because that is what gives it a Copy button. The window
// drew it as code: code type, lines running off the edge, and a Copy that put bare text
// on the clipboard, so bullets and bold were lost and every draft was asked for twice,
// the second time as a note. A block that is a message is now drawn as one (md.jsx
// MessageCard) and copied the way the Notes view copies: real formatting for Teams,
// Outlook and Word, plain text for everything else.
//
// Which blocks are messages: the ones whose label says so, and, because agents label
// nearly everything `text`, an unlabelled or `text` block that READS as prose. One sign
// of a command, code or columns lined up with spaces, and the block stays the code box it was: a command drawn as prose would be worse than a
// message drawn as code.

const { markdownToHtml, markdownToPlainText } = require('../../shared/markdown-html.cjs');

const SAYS_MESSAGE = new Set(['message', 'msg', 'teams', 'email', 'mail', 'chat', 'reply', 'draft', 'letter']);
const SAYS_NOTHING = new Set(['', 'text', 'txt', 'plain', 'plaintext']);

const WORDS = /(?:^|[\s("'“‘])[A-Za-z][A-Za-z'’-]*(?=$|[\s.,;:!?)"'”’])/g;
const TOOL = /^(?:node|npm|npx|pnpm|yarn|git|gh|python3?|py|pip|uv|powershell|pwsh|cmd|cd|ssh|scp|curl|az|docker|claude|codex|agy|sudo|winget|soffice)\s/i;

function looksLikeCode(line) {
  const text = line.trim();
  return /^(?:\$ |PS [A-Z]:|>>>|#!|\/\/|\/\*|<[/!?a-z]|@@|[{}[\]]|\|)/i.test(text) // a prompt, a comment, a tag, a bracket, a table row
    || /(?:^|\s)--[a-z][\w-]*/.test(text) // a flag
    || (TOOL.test(text) && /\s-\w|[\\/]\w|\w\.\w/.test(text)) // a tool with a flag, a path or a file
    || /[{};]$|=>|&&|\|\|/.test(text)
    || /\t|\S {3,}\S/.test(line) // columns
    || /[\u2500-\u259f]/.test(text); // a drawn box
}

// A path or an address on its own line says nothing either way: messages name files and pages too.
const isPlace = (line) => /^\s*(?:[A-Za-z]:[\\/]|\\\\|~?\/[\w.-]+\/|\.{1,2}[\\/]|https?:\/\/\S+\s*$)/.test(line);

function readsAsMessage(code) {
  const lines = String(code || '').split(/\r?\n/).filter((line) => line.trim());
  if (!lines.length || lines.some(looksLikeCode)) return false;
  // One line has to be said, not listed: names, keys and figures are short.
  return lines.some((line) => !isPlace(line) && (line.match(WORDS) || []).length >= 5);
}

// null: the block is code. `marked` means the label said message, so what is written in
// Markdown is Markdown in the plain text too; a `text` block's plain text is its own words, untouched.
function messageOf(label, code) {
  const name = String(label || '').trim().toLowerCase();
  if (SAYS_MESSAGE.has(name)) return String(code || '').trim() ? { marked: true } : null;
  return SAYS_NOTHING.has(name) && readsAsMessage(code) ? { marked: false } : null;
}

function messageFlavors(code, { marked = false } = {}) {
  const body = String(code || '').replace(/\r\n/g, '\n').trim();
  return { html: markdownToHtml(body), text: marked ? markdownToPlainText(body) : body };
}

module.exports = { messageOf, messageFlavors, readsAsMessage };
