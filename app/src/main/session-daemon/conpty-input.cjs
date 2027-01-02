'use strict';

// Only on the Windows terminal transport. Plain ConPTY input can discard
// punctuation before the program sees it. A Win32 input packet carries one
// UTF-16 code unit on the press. A character on release as well can double
// a surrogate pair. Keep paste markers, tabs, and newlines unchanged.
// https://github.com/microsoft/terminal/blob/main/doc/specs/%234999%20-%20Improved%20keyboard%20handling%20in%20Conpty.md
function encode(text) {
  return text.replace(/[^\x00-\x7f]/g, c =>
    '\x1b[231;0;' + c.charCodeAt(0) + ';1;0;1_\x1b[231;0;0;0;0;1_');
}

// ConPTY's projection of a multi-symbol glyph can retain only its first
// symbol and orphan joiners. Compare only after OUR write to an empty
// composer. Never apply this to an existing draft or to the transcript.
const joined = /\p{Extended_Pictographic}(?:\ufe0f|\p{Emoji_Modifier})?(?:\u200d\p{Extended_Pictographic}(?:\ufe0f|\p{Emoji_Modifier})?)+|\p{Regional_Indicator}{2}/gu;
function echo(wanted, shown) {
  const short = wanted.replace(joined, glyph => String.fromCodePoint(glyph.codePointAt(0)));
  return short !== wanted && short === shown.replace(/\u200d/g, '');
}

// When ConPTY and xterm disagree about a variation selector's cell width,
// the last cell of a full-width rule lands on the preceding row. Require
// the equal-width upper rule, the exact one-cell deficit, and right padding.
function repairEdge(screen) {
  const lines = screen.split('\n');
  for (let i = lines.length - 1; i > 0; i--) {
    if (!/^[›»] /.test(lines[i])) continue;
    const edge = lines[i - 1].trimEnd();
    if (!/^─{10,}$/.test(edge)) return screen;
    for (let j = i + 1; j < lines.length; j++) {
      if (!/^─{9,}\s*$/.test(lines[j])) continue;
      const prior = lines[j - 1];
      if (lines[j].trimEnd() + '─' !== edge || !/\ufe0f/.test(prior) || !/ {6,}─\s*$/.test(prior)) return screen;
      lines[j - 1] = prior.replace(/─\s*$/, '');
      lines[j] = edge;
      return lines.join('\n');
    }
    break;
  }
  return screen;
}
module.exports = { encode, echo, repairEdge };
