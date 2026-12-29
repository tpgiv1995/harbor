'use strict';

// A stand-in for Claude Code's queue, drawn and behaving as measured on 2.1.321
// (fixtures/queue-take-back/): waiting messages above the box with the send-now
// row under them, one Up handing back everything a person typed (with `popAll`
// records), history recall when there is nothing to hand back, and backspaces.

const fs = require('node:fs');
const path = require('node:path');

const EDGE = '─'.repeat(80);
const PEER = (name, text) => `<cross-session-message hop-chain="ab12" from-name="${name}">\n${text}\n</cross-session-message>`;

function fakeClaude(dir, { waiting = [], draft = '', hint = true, history = 'an older prompt', wordless = [] } = {}) {
  const file = path.join(dir, `transcript-${Math.random().toString(36).slice(2)}.jsonl`);
  let clock = Date.parse('2026-12-25T10:00:00Z');
  const record = (operation, content) => fs.appendFileSync(file, `${JSON.stringify({ type: 'queue-operation', operation, timestamp: new Date(clock += 1000).toISOString(), sessionId: 's', ...(content === undefined || wordless.includes(content) ? {} : { content }) })}\n`);
  fs.writeFileSync(file, '');
  const cli = {
    file,
    record,
    queue: [],
    box: draft,
    inHistory: false,
    keys: [],
    // Changes to how the program behaves, one per failure the rules must survive.
    takesBeforeUp: false,
    writesRecords: true,
    ignoresBackspace: false,
    alsoTyped: '',
    dialog: false,
    enqueue(content) { cli.queue.push(content); record('enqueue', content); },
    press(keys) {
      cli.keys.push(keys);
      if (keys === '\x1b[A') {
        if (cli.takesBeforeUp) {
          for (const content of cli.queue.filter((c) => !c.startsWith('<cross'))) record('remove', content);
          cli.queue = cli.queue.filter((c) => c.startsWith('<cross'));
        }
        const mine = cli.queue.filter((content) => !content.startsWith('<cross'));
        if (!mine.length) { cli.inHistory = true; cli.box = history; return; }
        cli.queue = cli.queue.filter((content) => content.startsWith('<cross'));
        if (cli.writesRecords) for (const content of mine) record('popAll', content);
        cli.box = [...mine, cli.box].filter(Boolean).join('\n') + cli.alsoTyped;
      } else if (keys === '\x1b[B') {
        if (cli.inHistory) { cli.inHistory = false; cli.box = ''; }
      } else if (/^\x7f+$/.test(keys)) {
        if (!cli.ignoresBackspace) cli.box = [...cli.box].slice(0, Math.max(0, [...cli.box].length - keys.length)).join('');
      } else if (keys === '\r') {
        cli.box = '';
      } else cli.box += keys;
    },
    screen() {
      const rows = ['❯ a turn that is still running'];
      for (const content of cli.queue) {
        const peer = /from-name="([^"]*)">\n([\s\S]*?)\n<\/cross/.exec(content);
        if (peer) rows.push(`› Message from @${peer[1]}: ${peer[2]} (ctrl+o to expand)`);
        else content.split('\n').forEach((line, i) => rows.push(`${i ? '  ' : '❯ '}${line}`));
      }
      const mine = cli.queue.some((content) => !content.startsWith('<cross'));
      if (mine) rows.push('  ctrl+x ctrl+s to send now');
      rows.push('✻ Cooking… (20s)');
      if (cli.dialog) return [...rows, EDGE, ' Do you want to proceed?', ' ❯ 1. Yes', '   2. No', ' Esc to cancel'].join('\n');
      const shown = cli.box || (mine && hint ? 'Press up to edit queued messages' : '');
      const box = shown.split('\n').map((line, i) => `${i ? '  ' : '❯ '}${line}`);
      const top = cli.inHistory ? `─── History 1/1 ${'─'.repeat(60)}` : EDGE;
      return [...rows, top, ...box, EDGE, '  ⏸ manual mode on'].join('\n');
    },
  };
  for (const content of waiting) cli.enqueue(content);
  return cli;
}

module.exports = { fakeClaude, PEER };
