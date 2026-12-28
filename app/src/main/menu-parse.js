'use strict';

const { isDividerLine } = require('../shared/divider.cjs');
const { parseModelSwitch } = require('./model-switch.js');
const { parsePermissionMenu } = require('./permission-menu.js');

// Parse Claude Code's interactive SELECT MENU out of an ANSI-stripped pane
// scrape so the command bar can render and answer it without dropping to the
// raw terminal. The menu is a pty-only construct (it never reaches the
// transcript), identified by the footer Claude draws: "Enter to select …
// ↑/↓ to navigate … Esc to cancel". Ink renders the highlighted row with a
// "❯ " pointer, which survives ANSI stripping and tells us the current
// selection.
//
// The dialog is a LAYOUT, not a list of lines (live-caught 2026-07-26, the
// card Pat screenshotted): AskUserQuestion draws a tab strip for a batch of
// questions, wraps option labels, carries a per-option description, and in a
// wide pane parks that description in a SECOND COLUMN to the right of the
// options. Reading the raw lines therefore produced labels with the neighbour
// column's box-drawing glued on ("Custom segment +   ┌────────┐") and a
// question that was three lines of scrollback prose plus the tab strip. Every
// piece of that structure is parsed here so the card can render the same
// information the terminal shows.

const MENU_KEYS = Object.freeze({
  down: '\x1b[B',
  up: '\x1b[A',
  // Question navigation in a BATCHED AskUserQuestion. Measured against the real
  // dialog on 2026-08-09: → and Tab both move to the next question, ← and
  // Shift+Tab both move to the previous one, while ↑/↓ stay on the OPTIONS.
  // The strip draws its own "←  ☐ Alpha  ☐ Beta  ✔ Submit  →" pager, which is
  // the affordance those two keys belong to.
  right: '\x1b[C',
  left: '\x1b[D',
  enter: '\r',
  cancel: '\x1b',
});

// The footer is the reliable question signature; the composer never shows it.
// Two families exist (both live-captured): the AskUserQuestion select menu
// ("Enter to select · Tab/Arrow keys to navigate · Esc to cancel") and the
// permission/hook confirmation ("Esc to cancel · Tab to amend · ctrl+e to
// explain"). Both draw numbered options with an Ink "❯" pointer.
const FOOTER_RE = /Enter to select|Enter to confirm|(?:Tab\/Arrow|↑\/↓|Arrow keys)[^\n]*navigat|Esc to cancel|Tab to amend|ctrl\+e to explain/i;
const RESUME_SENTINEL_RE = /Resuming the full session will consume|Resume from summary/i;
// The last screen of a batched AskUserQuestion: a review of the answers so far
// and "1. Submit answers / 2. Cancel". It draws NO footer at all (measured
// 2026-08-09, fixture real-batch-submit-review-120x60.txt), so it parsed as
// nothing and the final step of every batch fell through to the raw-screen
// fallback panel: answerable, but presented as a shape Harbor had never seen.
const SUBMIT_SENTINEL_RE = /Ready to submit your answers\?/i;
// The cache warning after /effort or /model in a cached conversation: "Change
// effort level?" or "Switch model?" over "1. Yes, switch to <level>" and
// "2. No, go back". It draws NO footer either (Claude Code 2.1.303, fixtures
// test/fixtures/effort-switch/), so it fell to the raw-screen panel as an
// "unrecognized prompt" (2026-10-21). Matched as its own title line, which
// prose never is. The model title is "Switch model?" (2.1.310 and 2.1.312
// binaries, captured 2026-10-28); "Change model?" was a guess no build draws
// and is kept only as a harmless spare.
const SWITCH_SENTINEL_RE = /^\s*(?:Change effort level|Switch model|Change model)\?\s*$/i;
const FOOTERLESS_SENTINEL_RE = new RegExp(`${RESUME_SENTINEL_RE.source}|${SUBMIT_SENTINEL_RE.source}|${SWITCH_SENTINEL_RE.source}`, 'i');
// An option row: optional indent, optional "❯" pointer (selected), then "N. label".
const OPTION_RE = /^\s*(❯)?\s*(\d+)\.\s+(.+?)\s*$/;
// A free-text option ("Type something…") opens an inline text field; a plain
// pick like "Chat about this" does not (selecting it just switches the pane to
// a composer the command bar can then drive).
const TEXT_OPTION_RE = /^(type something|type your|type a|write|enter )/i;

// Box drawing belongs to the dialog frame and the side panel, never to text.
const BOX_CHARS = '─│┌┐└┘├┤┬┴┼╭╮╰╯━┃┏┓┗┛┣┫';
const BOX_RE = new RegExp(`[${BOX_CHARS}]`);
// Safety net for a two-column layout whose gutter we failed to find: a tail of
// pure frame glyphs after a wide gap is never part of a label.
const TRAILING_BOX_RE = new RegExp(`\\s{2,}[${BOX_CHARS}][\\s${BOX_CHARS}]*$`);
// The AskUserQuestion tab strip for a BATCH of questions:
// "←  ☐ Control  ☐ Chart win…  ☐ Period ti…  ✔ Submit  →". Which tab is
// active is carried in colour alone, so it does not survive ANSI stripping and
// is never guessed here.
//
// `☒` IS the answered mark (measured 2026-09-03 against Claude Code v2.1.258:
// answering question 1 redraws its tab as "☒ Finish approach", and the first
// tick on a multi-select flips its tab the same way; fixtures
// real-batch-one-answered-2.1.258.txt and real-batch-two-answered-2.1.258.txt).
// It was missing from this list, so a strip with two answered tabs and the
// Submit tab split into ONE segment, fell below the two-tab floor, and the
// whole strip line was read as the question: "←  ☒ Finish approach  ☒ Delivery
// ✔ Submit  → How should I hand off…". The 2026-08-09 multiselect fixture
// carried a `☒` too; nobody looked.
const TAB_GLYPHS = '☐☑☒✔✓⬜⬚';
const TAB_SPLIT_RE = new RegExp(`(?=[${TAB_GLYPHS}])`);
const TAB_GLYPH_RE = new RegExp(`[${TAB_GLYPHS}]`);
const TAB_DONE_RE = /[☑☒✔✓]/;
// A standalone "(Recommended)" is Claude's own emphasis; the card renders it
// as a badge instead of leaving it in the middle of the label. "(Not
// recommended)" deliberately does not match and stays in the text.
const RECOMMENDED_RE = /\(\s*recommended\s*\)/i;
// A multi-select row's own state marker, drawn at the head of the label.
const CHECKBOX_RE = /^\[\s*([xX✓✔•*]?)\s*\]\s*/;
const CHECKED_RE = /[xX✓✔•*]/;

const isDivider = (line) => isDividerLine(line, 3);
// A DASHED or dotted rule inside a dialog (Claude Code 2.1.286 frames the Bash
// permission prompt's command between two `╌` rules). It is NOT the dialog's top
// edge, so it must not move questionTop and drop the command being approved;
// it is only kept out of the question text.
const INNER_RULE_RE = /^[╌╍┄┅┈┉─━]{3,}$/;
const isInnerRule = (line) => INNER_RULE_RE.test(String(line).trim());
// A message queued behind a dialog, echoed under it: a pointer WITH text on the
// same line. A composer's pointer stands alone (or behind a divider).
const QUEUED_ECHO_RE = /^\s{0,4}❯\s+\S/;

// A SINGLE-question dialog still draws a tab strip, just a one-tab one:
// "☐ PDF Generation". It has no ←/→ pager and no Submit tab, so parseTabStrip
// rightly refuses to call it a strip, and it used to fall straight into the
// question instead: "☐ PDF Generation Where should the per-office PDFs get
// generated each quarter?" (real Claude capture, 2026-07-27,
// test/fixtures/askuserquestion/real-claude-120x60.txt).
//
// Deliberately narrow. It matches ONE EMPTY checkbox opening a short line, so
// a permission prompt's reason lines ("✔ lint clean  ✔ types clean") are
// untouched: those are check MARKS, they come in pairs, and losing a reason
// line silently is a worse failure than a stray label in the question.
const LONE_TAB_RE = /^[☐⬜⬚]\s*\S/;
const isLoneTab = (line) => LONE_TAB_RE.test(line)
  && line.length <= 60
  && (line.match(new RegExp(`[${TAB_GLYPHS}]`, 'g')) || []).length === 1;

// Strip the dialog's own frame, then collapse the runs of spaces a column
// layout leaves behind. Box drawing is chrome: an option's text never
// contains it, so any that reaches here belongs to a neighbouring panel and
// showing it would look exactly like the bug this replaced.
const BOX_RUN_RE = new RegExp(`[${BOX_CHARS}]+`, 'g');
const cleanText = (text) => String(text)
  .replace(TRAILING_BOX_RE, '')
  .replace(BOX_RUN_RE, ' ')
  .replace(/\s+/g, ' ')
  .trim();

// Split the strip into its tabs. Returns null unless the line carries at
// least two tabs AND the strip's own chrome (the ←/→ pager, or the Submit
// tab): prose that happens to contain check marks must never be eaten as a
// tab strip, because the question is what would silently go missing.
function parseTabStrip(line) {
  if (!TAB_GLYPH_RE.test(line)) return null;
  if (!/[←→]/.test(line) && !/submit/i.test(line)) return null;
  const tabs = [];
  for (const segment of String(line).split(TAB_SPLIT_RE)) {
    if (!TAB_GLYPH_RE.test(segment[0] || '')) continue;
    const label = cleanText(segment.slice(1).replace(/[←→]/g, ''));
    if (!label) continue;
    // The Submit tab's own icon is a check mark; that is its glyph, not an
    // answered question, and reading it as one would claim work Pat has not
    // done yet.
    const submit = /^submit$/i.test(label);
    tabs.push({ label, done: !submit && TAB_DONE_RE.test(segment[0]), submit });
  }
  return tabs.length >= 2 ? tabs : null;
}

// Claude Code 2.1.339 and later draw the AskUserQuestion strip as plain words, with no checkbox glyphs and no
// pager: a batch is "Ask  Color ✔   Size   Submit" (a ✔ after a label marks an answered question; the last tab is
// always Submit), a single question "Ask · Top". Measured on 2.1.346 (test/fixtures/cli-2.1.346/ask-*.txt). The
// word "Ask" opens the line and nothing else in a dialog does, so the strip is told by its own first word plus a
// final Submit tab; a lone "Ask · Header" is only the header.
const ASK_STRIP_RE = /^Ask {2,}\S/;
const ASK_LONE_RE = /^Ask · \S/;
function parseAskStrip(line) {
  const text = String(line).trim();
  if (!ASK_STRIP_RE.test(text)) return null;
  const tabs = text.replace(/^Ask {2,}/, '').split(/ {2,}/).map((part) => part.trim()).filter(Boolean).map((part) => {
    const done = /\s[✔✓☒]$/.test(part);
    const label = cleanText(part.replace(/\s[✔✓☒]$/, ''));
    const submit = /^submit$/i.test(label);
    return { label, done: !submit && done, submit };
  });
  return tabs.length >= 2 && tabs.at(-1).submit ? tabs : null;
}

// Find the column where a two-column dialog's right-hand description panel
// starts, or 0 when the dialog is a single column. A gutter is a column that
// EVERY row either stops short of (by at least two spaces, so cutting there
// cannot clip a label) or has real content past, and the content past it must
// include frame glyphs: the panel is drawn in a box, ordinary indented
// description lines are not, so a single-column menu can never match.
function findGutter(rows) {
  if (rows.length < 2) return 0;
  const candidates = new Set();
  for (const row of rows) {
    // Start past the widest "  ❯ 12. " prefix; a gutter never sits inside it.
    for (let i = 8; i < row.length; i += 1) {
      if (row[i] !== ' ' && row[i - 1] === ' ' && row[i - 2] === ' ') candidates.add(i);
    }
  }
  for (const gutter of [...candidates].sort((a, b) => a - b)) {
    let panelSeen = false;
    let framed = false;
    let ok = true;
    for (const row of rows) {
      const right = row.slice(gutter);
      // Nothing to the right: cutting at the gutter cannot lose anything.
      if (!right.trim()) continue;
      // Content on both sides, so the gap between them must be a real gutter
      // and not the middle of a word.
      if (!(row[gutter - 2] === ' ' && row[gutter - 1] === ' ')) { ok = false; break; }
      panelSeen = true;
      if (BOX_RE.test(right)) framed = true;
    }
    if (ok && panelSeen && framed) return gutter;
  }
  return 0;
}

// Rejoin the lines the terminal wrapped. A fragment that starts hard against
// column 0 while the line above filled the pane is a MID-WORD wrap (the
// terminal broke "(which" into "(w" + "hich"), so it joins with no space; a
// fragment the CLI indented itself, or one whose predecessor stopped short of
// the edge, lost a space at the break and joins with one.
function joinWrapped(parts, wrapWidth) {
  if (parts.length === 0) return '';
  let out = parts[0].text;
  for (let i = 1; i < parts.length; i += 1) {
    const midWord = parts[i].indent === 0 && parts[i - 1].lineLength >= wrapWidth;
    out += midWord ? parts[i].text : ` ${parts[i].text}`;
  }
  return out;
}

function takeRecommended(text) {
  if (!RECOMMENDED_RE.test(text)) return { text, recommended: false };
  return { text: cleanText(text.replace(RECOMMENDED_RE, '')), recommended: true };
}

// Returns null when the screen is not a select menu, else a structured menu.
function parseMenuScreen(screen) {
  const modelSwitch = parseModelSwitch(screen);
  if (modelSwitch) return modelSwitch;
  const lines = String(screen || '').split('\n');

  // The live dialog sits at the BOTTOM of the screen. Take the last footer
  // match, then decide whether what follows means the dialog is stale: an
  // answered menu's final frame lingering above a fresh COMPOSER must never
  // read as a live question (a ghost card would type arrows into a composer),
  // but content below the footer is not automatically staleness. The CLI
  // draws messages queued while blocked as an echo UNDER the dialog
  // (live-caught 2026-07-20), so only composer chrome counts as ghost: a lone
  // "❯" prompt line, a horizontal rule, or the esc-to-interrupt hint.
  let footerIndex = -1;
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    if (FOOTER_RE.test(lines[i])) { footerIndex = i; break; }
  }
  const resumeSentinelLine = lines.findIndex((line) => FOOTERLESS_SENTINEL_RE.test(line));
  const resumeDialog = footerIndex < 0 && resumeSentinelLine >= 0;
  if (footerIndex < 0 && !resumeDialog) return null;
  if (resumeDialog) footerIndex = lines.length;
  const trailing = lines.slice(footerIndex + 1);
  const composerBelow = trailing.some((line) => /^\s*❯\s*$/.test(line)
    || isDivider(line)
    || /esc to interrupt/i.test(line));
  if (composerBelow) return null;

  // A multi-select question ("Space to toggle") answers by TOGGLING rows and
  // then confirming, not by landing on one and pressing Enter. It used to get no
  // card at all, which dropped it to the raw-screen fallback panel: answerable,
  // but a shape reported as unusable (2026-07-27). It is parsed
  // now, and every part of the interaction is verifiable, because a multi-select
  // row draws its own state as a checkbox this reads back.
  //
  // The FOOTER alone cannot answer this, which is what 2026-08-09 established
  // by driving a real multiSelect question: its footer is the ordinary "Enter
  // to select · Tab/Arrow keys to navigate · Esc to cancel" and never mentions
  // Space at all, so a footer-only test called it single-select and the card
  // drew numbered rows for a question you tick. The rows themselves are the
  // structural evidence and cannot be re-worded: only a multi-select question
  // draws a per-row checkbox. That is decided below, once the options exist.
  const footerZone = lines.slice(Math.max(0, footerIndex - 1), footerIndex + 3).join('\n');
  const footerSaysToggle = /space to (toggle|select)/i.test(footerZone);

  // A narrow pane wraps the footer across lines and every fragment matches
  // FOOTER_RE (gate-caught 2026-07-21), so the footer is a contiguous BLOCK,
  // not the last matching line: adjacency and the option region both anchor
  // at its top.
  let footerTop = footerIndex;
  while (footerTop > 0 && FOOTER_RE.test(lines[footerTop - 1])) footerTop -= 1;

  // Collect numbered rows above the footer, then keep only the trailing
  // consecutive run: numbered prose in the scrollback above the dialog
  // (plans, lists, echoed commands) must not masquerade as extra options.
  let run = [];
  for (let i = 0; i < footerIndex; i += 1) {
    const match = lines[i].match(OPTION_RE);
    if (!match) continue;
    const option = {
      index: Number(match[2]),
      label: match[3],
      selected: Boolean(match[1]),
      line: i,
    };
    if (run.length && option.index === run.at(-1).index + 1) run.push(option);
    else run = [option];
  }
  if (run.length === 0) return null;

  // A run that starts above 1 is either the tail of a menu whose question and
  // first option(s) are clipped off the top of the pty viewport (live-caught
  // 2026-07-21, pane wC:pC: long option descriptions overflow the small
  // hidden pane, and the clipped top is unrecoverable: the pane buffer holds
  // only the visible screen) or numbered prose. Only a real menu draws its
  // last option directly above the footer, so anything but blank lines or
  // dividers in between means prose, not a clipped menu.
  const clipped = run[0].index !== 1;
  if (clipped) {
    if (resumeDialog) return null;
    const between = lines.slice(run.at(-1).line + 1, footerTop);
    if (between.some((line) => line.trim() && !isDivider(line))) return null;
  }
  if (resumeDialog) {
    if (resumeSentinelLine >= run[0].line) return null;
    const lastOptionLine = run.at(-1).line;
    // A footerless dialog is only live when nothing but blank lines follows its
    // last option, OR when what follows is a message QUEUED while the dialog was
    // up: the CLI echoes it under the dialog as "❯ text" lines (live-caught
    // 2026-07-20 for footered dialogs; self-captured 2026-09-01 for the batch's
    // review screen, which parsed as unrecognized and dropped Pat's final
    // Submit into the raw-screen panel). A composer is never mistaken for that
    // echo: a composer draws a full-width divider directly above its "❯", the
    // echo has none, and a lone "❯" carries no text at all.
    const after = lines.slice(lastOptionLine + 1);
    const firstText = after.findIndex((line) => line.trim());
    if (firstText >= 0) {
      const echoLine = after[firstText];
      const dividerAbove = firstText > 0 ? isDivider(after[firstText - 1]) : isDivider(lines[lastOptionLine]);
      if (!QUEUED_ECHO_RE.test(echoLine) || dividerAbove) return null;
      // Everything under the echo must BE the echo: its own wrapped
      // continuation (indented) or another queued line. Working-turn chrome, a
      // composer, or prose at the margin means the review above is a ghost
      // (review-caught 2026-09-03: a stale review over "✶ Working… / esc to
      // interrupt" parsed as live).
      for (const line of after.slice(firstText + 1)) {
        if (!line.trim()) continue;
        if (isDivider(line) || /^\s*❯\s*$/.test(line) || /esc to interrupt/i.test(line)) return null;
        if (line.length - line.trimStart().length < 2) return null;
      }
    }
  }
  const firstOptionLine = run[0].line;

  // The option BLOCK is the options plus the lines that wrap or describe them:
  // it ends at the first blank line or divider after the last option, so the
  // side panel's own overflow ("Notes: press n to add notes") stays out of it.
  let regionEnd = run.at(-1).line;
  for (let i = regionEnd + 1; i < footerTop; i += 1) {
    if (!lines[i].trim() || isDivider(lines[i])) break;
    regionEnd = i;
  }
  // A multi-select question's CONFIRM ROW ("Submit", or "Next" when more
  // questions follow) is drawn directly under the last option, unnumbered and
  // with no blank line before it, so the block above swallowed it and the
  // grouping attached it to that option as a DESCRIPTION: the card rendered the
  // bare word "Next" as the hint under the free-text field
  // (real-batch-multiselect-120x60.txt, caught in review 2026-08-09). It
  // belongs to the question, not to any option, and it is deliberately matched
  // as a whole line so an option whose text merely contains the word is safe.
  // The pointer can sit on it too ("❯    Submit"): without the optional pointer here the row was glued onto the
  // free-text option above as "Type something else ❯ Submit".
  const CONFIRM_ROW_RE = /^(?:❯\s*)?(submit|next)$/i;
  const region = lines.slice(firstOptionLine, regionEnd + 1);
  // The pointer can sit ON the unnumbered confirm row ("❯    Submit"), where no
  // numbered option reads as selected. That state is reported rather than left
  // as "nothing selected", because a walk that starts there has to know it is
  // BELOW every option (review-caught 2026-09-03: the confirm-row fixture made
  // the delivery refuse with "cannot tell what the dialog has highlighted").
  const confirmSelected = region.some((line) => /^\s*❯\s+(submit|next)\s*$/i.test(line));
  const gutter = findGutter(region.filter((line) => line.trim() && !isDivider(line)));
  const paneWidth = lines.reduce((max, line) => Math.max(max, line.length), 0);

  // Group each option with the lines beneath it, in LEFT-COLUMN text only.
  const optionByLine = new Map(run.map((option) => [option.line, option]));
  const groups = [];
  let current = null;
  for (let i = firstOptionLine; i <= regionEnd; i += 1) {
    const raw = gutter ? lines[i].slice(0, gutter) : lines[i];
    if (!raw.trim() || isDivider(raw)) { current = null; continue; }
    // The confirm row belongs to the question, not to the option above it. It
    // is only ever the LAST line of the option block (a divider or the block's
    // end follows it), which keeps a hard-wrapped description whose
    // continuation line happens to read "Next" out of this.
    if (!optionByLine.has(i) && CONFIRM_ROW_RE.test(raw.trim())) {
      const next = i + 1 <= regionEnd ? (gutter ? lines[i + 1].slice(0, gutter) : lines[i + 1]) : '';
      if (i === regionEnd || !next.trim() || isDivider(next)) continue;
    }
    const option = optionByLine.get(i);
    if (option) {
      const match = raw.match(OPTION_RE);
      const prefix = raw.match(/^\s*(?:❯)?\s*\d+\.\s+/);
      current = {
        index: option.index,
        selected: option.selected,
        // Where the label's own text starts. A continuation indented less than
        // this is the label still wrapping, not the description starting.
        textColumn: prefix ? prefix[0].length : 0,
        parts: [{ text: cleanText(match ? match[3] : option.label), indent: 0, lineLength: lines[i].length }],
      };
      groups.push(current);
      continue;
    }
    if (!current) continue;
    const text = cleanText(raw);
    if (!text) continue; // a pure-frame row carries nothing to read
    current.parts.push({
      text,
      indent: raw.length - raw.trimStart().length,
      lineLength: lines[i].length,
    });
  }

  // In a two-column dialog the description lives in the side panel, so every
  // left-column line under an option is the LABEL wrapping. In a single-column
  // dialog the CLI puts the description on its own indented lines below.
  // Only a single column can be hard-wrapped at the pane edge; the left
  // column of a two-column dialog is wrapped by the CLI, well short of it.
  const wrapWidth = gutter ? Infinity : paneWidth;
  const options = groups.map((group) => {
    // A multi-select row carries its own state: "[ ]" unticked, "[✔]" ticked.
    // Reading it back is what makes a toggle verifiable the same way the
    // single-select arrow walk verifies the "❯".
    const box = CHECKBOX_RE.exec(group.parts[0].text);
    if (box) {
      group.parts[0] = { ...group.parts[0], text: group.parts[0].text.slice(box[0].length).trim() };
    }
    // The free-text test runs on the row's TEXT, after the checkbox is off it.
    // Reading it before meant a multi-select question's free-text row was
    // "[ ] Type something", which the anchored test could never match, so that
    // question offered no way to type at all (2026-08-09).
    const head = group.parts[0].text;
    // In a single column a long label runs off the pane edge and the terminal
    // hard-wraps it. That remainder is still the LABEL: it sits left of where
    // the description would be indented, and its predecessor filled the pane.
    // Reading it as the description cut labels mid-word ("Custom segment +
    // inlin" / "e pickers …").
    let labelEnd = 1;
    while (
      !gutter
      && labelEnd < group.parts.length
      && group.parts[labelEnd].indent < group.textColumn
      && group.parts[labelEnd - 1].lineLength >= paneWidth
    ) labelEnd += 1;
    const labelParts = gutter ? group.parts : group.parts.slice(0, labelEnd);
    const detailParts = gutter ? [] : group.parts.slice(labelEnd);
    const label = takeRecommended(cleanText(joinWrapped(labelParts, wrapWidth)));
    const detail = takeRecommended(cleanText(joinWrapped(detailParts, wrapWidth)));
    return {
      index: group.index,
      label: label.text,
      description: detail.text,
      recommended: label.recommended || detail.recommended,
      selected: group.selected,
      isText: TEXT_OPTION_RE.test(head),
      ...(box ? { checked: CHECKED_RE.test(box[0]) } : {}),
    };
  });

  // The question is the prose between the dialog's own top edge and the first
  // option. That edge is the last divider above the options: without it the
  // scan ran into the transcript and read three lines of the assistant's last
  // message, the tab strip, and the question as one run-on sentence
  // (live-caught 2026-07-26). Hook confirmations have no frame, so their scan
  // still starts at the top and keeps the reason lines that make the choice
  // decidable. An empty question is honest, a wrong one is not.
  // Claude Code 2.1.303 draws the effort/model cache warning's top edge as a run
  // of "▔" (upper eighth blocks), which the shared divider rule does not cover;
  // without this the question read the status line above and the whole edge.
  // Kept local to this scan: the shared rule decides composers too.
  // The status line can also be drawn INTO that edge ("▔▔▔…▔ ○ low · /effort ▔",
  // the per-server screen /mcp opens, 2026-10-24), so a long run of "▔"
  // opening the line is the edge too; no question line opens that way.
  const isDialogEdge = (line) => isDivider(line) || /^[▔▁]{3,}$/.test(String(line).trim())
    || /^[▔▁]{8,}/.test(String(line).trim());
  let questionTop = 0;
  for (let i = firstOptionLine - 1; i >= 0; i -= 1) {
    if (isDialogEdge(lines[i])) { questionTop = i + 1; break; }
  }
  // The tab strip WRAPS in a narrow pane, and a stray fragment of it landing
  // in the question ("riod ✔ Submit →  How should …") is a silent lie about
  // what Claude asked. Grow the contiguous block of glyph-bearing lines, join
  // it the way the terminal broke it, and keep the whole block out of the
  // question.
  let tabs = null;
  const stripLines = new Set();
  for (let i = 0; i < firstOptionLine; i += 1) {
    if (!TAB_GLYPH_RE.test(lines[i])) continue;
    // "Ask  Color ✔   Size ✔   Submit" carries a check mark but is the 2.1.339+ strip (parseAskStrip, below).
    if (ASK_STRIP_RE.test(lines[i].trim())) continue;
    let end = i;
    while (end + 1 < firstOptionLine && TAB_GLYPH_RE.test(lines[end + 1])) end += 1;
    const block = lines.slice(i, end + 1).map((line) => ({
      text: line.trim(),
      indent: line.length - line.trimStart().length,
      lineLength: line.length,
    }));
    const strip = parseTabStrip(joinWrapped(block, paneWidth));
    if (strip) {
      tabs = strip;
      for (let j = i; j <= end; j += 1) stripLines.add(j);
    }
    i = end;
  }
  for (let i = questionTop; i < firstOptionLine; i += 1) {
    const strip = tabs ? null : parseAskStrip(lines[i]);
    if (strip) { tabs = strip; stripLines.add(i); }
  }
  // The 2.1.339+ review page lists "Label:  value" per answered question over its two rows; those are answers, not a question.
  const askReview = Boolean(tabs?.at(-1)?.submit && options.length === 2
    && /^submit answers$/i.test(options[0].label) && /^cancel$/i.test(options[1].label));
  const questionLines = [];
  let gapSeen = false;
  for (let i = questionTop; i < firstOptionLine; i += 1) {
    const line = lines[i].trim();
    if (!line) { gapSeen = true; continue; }
    if (isDivider(line) || isInnerRule(line) || stripLines.has(i)) continue;
    if (isLoneTab(line) || ASK_LONE_RE.test(line)) continue;
    if (askReview && /^[^\s:][^:]*:\s{2,}\S/.test(lines[i].trim())) continue;
    questionLines.push({
      text: line,
      indent: lines[i].length - lines[i].trimStart().length,
      lineLength: lines[i].length,
      // A blank line above, or a line above that asked its own question, starts
      // a new paragraph (see questionParagraphs).
      breakBefore: gapSeen || (questionLines.length > 0 && /\?$/.test(questionLines.at(-1).text)),
    });
    gapSeen = false;
  }
  // Rejoin the question the way the pane broke it, for the same reason the
  // labels need it: a plain space put one back together as "a custo m range".
  const shownLines = questionLines.slice(-6);
  const question = clipped ? '' : joinWrapped(shownLines, paneWidth).slice(0, 320);
  // The same lines, kept as the paragraphs the CLI drew (2026-10-21). One
  // string read "Change effort level? Your next response will be slower and
  // use more tokens This conversation is cached..." as a single bold run on
  // the phone; a card can show the first paragraph as the title and the rest
  // as its explanation. `question` stays exactly as it was for every caller.
  const questionParagraphs = [];
  if (!clipped) {
    let current = [];
    shownLines.forEach((part, index) => {
      if (index > 0 && part.breakBefore && current.length) {
        questionParagraphs.push(joinWrapped(current, paneWidth));
        current = [];
      }
      current.push(part);
    });
    if (current.length) questionParagraphs.push(joinWrapped(current, paneWidth));
  }

  // What the footer itself advertises, so the card offers exactly the keys
  // this dialog has and invents none. Tab means "switch questions" on a
  // batched AskUserQuestion and "amend" on a permission prompt; they are not
  // interchangeable.
  // The footer wraps too, and only its FIRST fragment matches FOOTER_RE, so
  // reading to footerIndex alone hid "Tab to switch questions" behind a line
  // break and the card silently lost its question switcher. Take the whole
  // contiguous run and rejoin it the way the terminal broke it; a blank line
  // ends the footer, which keeps a queued-message echo below it out.
  let footerEnd = footerIndex;
  while (footerEnd + 1 < lines.length && lines[footerEnd + 1].trim()) footerEnd += 1;
  const footerBlock = joinWrapped(lines.slice(footerTop, footerEnd + 1).map((line) => ({
    text: line.trim(),
    indent: line.length - line.trimStart().length,
    lineLength: line.length,
  })), paneWidth);
  // Only a multi-select question draws per-row checkboxes, so one row carrying
  // one is proof, and it survives any re-wording of the footer.
  const multiSelect = footerSaysToggle || options.some((option) => option.checked !== undefined);

  const keys = {
    // WHAT THE CLI SAYS TODAY, not what it said when this was written
    // (2026-08-09). A batched AskUserQuestion's footer reads "Enter to select ·
    // Tab/Arrow keys to navigate · Esc to cancel"; it has not said "Tab to
    // switch questions" for some time. Matching only the old wording made this
    // false for every real batch, so the card rendered no way to reach question
    // 2 and there was none: switching between questions was completely
    // broken. A SINGLE question says "↑/↓ to navigate"
    // instead and must stay false, because there is nothing to switch between.
    switchQuestions: /tab to switch questions/i.test(footerBlock)
      || /tab\s*\/\s*arrow keys[^\n]*navigat/i.test(footerBlock)
      || /←\s*\/\s*→ to switch/i.test(footerBlock),
    notes: /to add notes/i.test(footerBlock),
    amend: /tab to amend/i.test(footerBlock),
    explain: /ctrl\+e to explain/i.test(footerBlock),
    toggle: multiSelect,
  };
  // The key that adds a note to an answer, as the footer spells it ("n to add
  // notes"). Taken from the footer rather than assumed, so the card offers the
  // key this dialog actually has.
  const notesKey = (footerBlock.match(/(\w)\s+to add notes/i) || [])[1] || null;

  return {
    question,
    questionParagraphs,
    options,
    tabs,
    keys,
    notesKey,
    multiSelect,
    clipped,
    confirmSelected,
    // The batch's own review screen, by its sentinel and not by its option
    // labels: a real question could offer "Submit answers" and "Cancel".
    // 2.1.339+ has no "Ready to submit" sentence; its review keeps the strip (last tab Submit) over exactly the
    // two rows "Submit answers" and "Cancel", with the answers as "Label:  value" lines between them.
    submitReview: (resumeDialog && lines.some((line) => SUBMIT_SENTINEL_RE.test(line))) || askReview,
    // What the review says will be submitted, one "→ answer" line per answered
    // question in batch order (the CLI lists only the answered ones), so the
    // card can show the answers and not just the headers.
    reviewAnswers: resumeDialog
      ? lines.slice(questionTop, firstOptionLine)
        .map((line) => line.match(/^\s*→\s*(.+?)\s*$/))
        .filter(Boolean)
        .map((match) => cleanText(match[1]))
      : (askReview
        ? lines.slice(questionTop, firstOptionLine)
          .map((line) => line.match(/^\s*[^\s:][^:]*:\s{2,}(.+?)\s*$/))
          .filter(Boolean)
          .map((match) => cleanText(match[1]))
        : []),
    footer: resumeDialog ? '' : lines[footerIndex].trim(),
    acceptsText: options.some((option) => option.isText),
    // Zero-based position, or null when no row is pointed at yet.
    selectedIndex: options.some((option) => option.selected)
      ? options.findIndex((option) => option.selected)
      : null,
  };
}

function parseMenu(screen) {
  const menu = parseMenuScreen(screen);
  if (menu?.kind === 'model-switch') return menu;
  const permission = parsePermissionMenu(screen);
  if (!permission) return menu;
  if (!menu) return permission;
  // Keep the old identity/question used by the verified walk. Presentation
  // consumes permission.question and blocks, never that shortened heading.
  return { ...menu, permission: permission.permission, options: permission.options,
    notesKey: permission.notesKey || menu.notesKey };
}

// One arrow keystroke that moves the highlight toward target, or null if the
// highlight is already there. The caller re-reads and repeats (self-correcting,
// so a mis-parsed starting position cannot land on the wrong option).
function menuArrowToward(currentIndex, targetIndex) {
  if (currentIndex == null || currentIndex === targetIndex) return null;
  return targetIndex > currentIndex ? MENU_KEYS.down : MENU_KEYS.up;
}

module.exports = { parseMenu, menuArrowToward, MENU_KEYS };
