// One module per running Claude. Keep hooks short: the read below waits on
// an open pipe outside every hook. In particular, never await prompt.submit
// inside a hook that Claude must finish before it can take that prompt.
let child;
let active;
let bound;
let status = 'idle';
let compacting = false;
const deferred = [];

async function tell($, row) {
  if (!child) return;
  try { await $.process.send({ token: child, text: JSON.stringify(row) + '\n' }); }
  catch { /* the client asks for a receipt, never repeats a submission */ }
}

function finish($, job, type, reason) {
  if (!job || active !== job) return;
  job.deadline?.cancel();
  active = null;
  void tell($, { type, id: job.id, reason });
}

async function matches($, job) {
  if (job !== active) return false;
  if (job.sessionId !== bound || job.sessionId !== await $.session.id()) {
    finish($, job, 'changed');
    return false;
  }
  if (status === 'waiting') {
    finish($, job, 'refused', 'question');
    return false;
  }
  return job === active;
}

// The CLI, not a plugin, owns pasted images. Its engine raises prompt.change
// for the new image chip. Wait for each one before asking Harbor for the next.
// The same composer path can accept the first input after the user stops a turn.
async function stage($, job) {
  if (!await matches($, job)) return;
  const before = await $.prompt.read();
  if (before.text !== job.chips) return finish($, job, 'refused', 'draft');
  if (job.attached < job.pictures) {
    job.phase = 'picture';
    return tell($, { type: 'key', id: job.id, kind: 'picture', index: job.attached });
  }
  // The terminal's editable form is NFC with unsupported control
  // characters removed. The submitted form remains the original draft.
  const separator = job.chips && job.text ? ' ' : '';
  const suffix = separator + (job.box ?? job.text);
  const expected = job.chips + suffix;
  if (suffix) {
    const box = await $.prompt.fill({ text: suffix, mode: 'append' });
    if (!box.isFilled || box.text !== expected) return finish($, job, 'refused', 'draft');
  }
  if (!await matches($, job)) return;
  // fill answers with the entire verified draft. A later read can
  // already be the CLI's shortened display (one chip in the middle).
  // The submit hook below checks the expanded text again before entry.
  if (!expected) return finish($, job, 'refused', 'draft');
  job.phase = 'enter';
  job.expected = expected;
  job.original = job.chips + separator + job.text;
  const queueFile = compacting ? (await $.session.info()).transcriptPath : undefined;
  if (job === active) void tell($, { type: 'key', id: job.id, kind: 'enter', chips: job.chips, queueFile });
}

const STOPPED = 'the session was stopped and nobody has sent input since';

async function deliver($, job) {
  if (!await matches($, job)) return;
  // Escape can be in the PTY while Claude still says busy. Submitting
  // into that interval queues a prompt that the same Escape discards.
  if (job.afterStop && status === 'busy') { job.phase = 'stopping'; return; }
  if (job.pictures) return stage($, job);
  // Leave shell input and file mentions to the CLI's own expansion rules.
  if (/^\s*!|(?:^|\s)@\S/.test(job.text)) return finish($, job, 'fallback');
  if (/^\s*\//.test(job.text)) {
    const command = /^\/([\w.:~-]+)(?:\s([\s\S]*))?$/.exec(job.text);
    // A command requested while busy belongs to the CLI's normal
    // command queue. An exit closes the channel that would acknowledge it.
    if (!command || status === 'busy' || ['btw', 'exit', 'quit'].includes(command[1])) return finish($, job, 'fallback');
    job.phase = 'command';
    job.command = command[1];
    try {
      await $.command.run({ command: command[1], args: command[2] || '' });
      finish($, job, 'delivered');
    } catch (error) {
      const message = String(error?.message || '');
      if (message.endsWith(STOPPED) || /unknown (?:slash )?command/i.test(message)) finish($, job, 'fallback');
      else if (message.includes('removed from the queue before it ran')) finish($, job, 'refused', 'stopped');
      else finish($, job, 'uncertain');
    }
    return;
  }
  // submit() can wait for an entire foreground tool call, keeping the
  // pane lock that answers the next permission question. The composer
  // acknowledges the queue itself and keeps Take back and Send now live.
  // Consult the engine as well as the pushed state. An in-progress tool
  // can precede its status notification.
  const current = (await $.session.info()).state;
  if (current?.status === 'waiting') return finish($, job, 'refused', 'question');
  if (status === 'busy' || current?.status === 'busy') return stage($, job);
  if (!await matches($, job)) return;
  job.phase = 'submit';
  const result = await $.prompt.submit({ text: job.text, asUser: true });
  if (result.drop === STOPPED || (job.afterStop && result.drop?.includes('removed from the queue before it ran'))) return stage($, job);
  if (result.drop) return finish($, job, 'refused', result.drop.includes('removed from the queue') ? 'stopped' : 'hook');
  finish($, job, result.text === job.text && result.origin?.asUser ? 'delivered' : 'uncertain');
}

function queued($, job) {
  if (!job?.cleared || !job.written || !job.enqueued || job.submitting || job !== active) return;
  // The verified text was queued before the prompt hooks ran. Retain its
  // original spelling for the eventual submit, including the right edge.
  deferred.push({ expected: job.expected, original: job.original, pictures: job.pictures });
  finish($, job, 'delivered');
}

function sameDraft(e, job) {
  return (e.text === job.expected || e.text === job.expected.trimEnd())
    && (e.attachments?.length || 0) === job.pictures;
}

function dispatch($, row) {
  if (active?.id === row.id && active.phase === 'enter') {
    if (row.type === 'written' && row.kind === 'enter') active.written = true;
    if (row.type === 'enqueued') active.enqueued = true;
    queued($, active);
  }
  if (row.type === 'cancel' && active?.id === row.id) return finish($, active, 'uncertain');
  if (row.type !== 'send') return;
  if (active) { void tell($, { type: 'refused', reason: 'busy', id: row.id }); return; }
  const job = { ...row, chips: '', attached: 0 };
  active = job;
  if (status === 'busy') void tell($, { type: 'pending', id: job.id, status });
  job.deadline = $.clock.after(40000, () => {
    if (job.phase === 'stopping') finish($, job, 'refused', 'stopped');
    else finish($, job, 'uncertain');
  });
  void deliver($, job).catch(() => finish($, job, 'uncertain'));
}

async function read($, token) {
  let buffer = '';
  try {
    for (;;) {
      const piece = await $.process.read({ token });
      if (piece.exit) break;
      if (piece.stream !== 'stdout') continue;
      buffer += piece.text;
      let end;
      while ((end = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 1);
        if (line) dispatch($, JSON.parse(line));
      }
    }
  } finally {
    if (child === token) child = null;
    await $.process.close({ token }).catch(() => {});
  }
}

async function start($) {
  const exe = await $.env.get('HARBOR_LINE_PROCESS');
  const script = await $.env.get('HARBOR_LINE_COMPANION');
  if (!exe || !script || child) return;
  const { token } = await $.process.open({ argv: [exe, script], env: { ELECTRON_RUN_AS_NODE: '1' } });
  child = token;
  bound = await $.session.id();
  const info = await $.session.info();
  status = info.state?.status || status;
  await tell($, { type: 'ready', sessionId: bound, status, waitingFor: info.state?.waitingFor });
  void read($, token).catch(() => {});
}

export function register(on) {
  on('session.start', ($, e, next) => {
    if (e.isInteractive) void start($).catch(() => {});
    return next(e);
  });
  on('session.load', async ($, e, next) => {
    const result = await next(e);
    if (result.id) {
      if (bound !== result.id) deferred.length = 0;
      bound = result.id;
      void tell($, { type: 'ready', sessionId: bound, status });
    }
    return result;
  });
  on('classic.PreCompact', ($, e, next) => {
    compacting = true;
    // The command was accepted. The actual summary can take minutes.
    if (active?.command === 'compact' && e.trigger === 'manual') finish($, active, 'delivered');
    return next(e);
  });
  on('classic.PostCompact', ($, e, next) => {
    compacting = false;
    return next(e);
  });
  on('session.state', ($, e, next) => {
    if (e.status === 'idle') compacting = false;
    status = e.status === 'shell' ? 'idle' : e.status;
    void tell($, { type: 'state', sessionId: bound, status, waitingFor: e.waitingFor });
    if (active?.phase === 'stopping' && status !== 'busy') {
      const job = active;
      job.phase = 'ready';
      void deliver($, job).catch(() => finish($, job, 'uncertain'));
    }
    // Commands that open a dialog or ask for permission wait for the
    // person. Release the pane so the existing answer path can run.
    if (active?.phase === 'command' && status === 'waiting') finish($, active, 'delivered');
    return next(e);
  });
  on('prompt.change', ($, e, next) => {
    const job = active;
    if (job?.phase === 'enter' && e.origin.kind === 'clear' && !e.text) {
      job.cleared = true;
      queued($, job);
    }
    if (job?.phase === 'picture' && e.origin.kind === 'engine' && e.text.startsWith(job.chips)
      && /^\s*\[Image #\d+\]\s*$/.test(e.text.slice(job.chips.length))) {
      job.phase = 'staging';
      job.chips = e.text;
      job.attached++;
      void stage($, job).catch(() => finish($, job, 'uncertain'));
    }
    return next(e);
  });
  on('prompt.submit', async ($, e, next) => {
    const job = active;
    if (e.origin?.kind !== 'composer') return next(e);
    const earlier = deferred.findIndex(row => sameDraft(e, row));
    if (earlier >= 0) {
      const [row] = deferred.splice(earlier, 1);
      return next(e.text !== row.original ? { ...e, text: row.original } : e);
    }
    if (job?.phase !== 'enter') return next(e);
    job.submitting = true;
    // Enter trims the right edge of the verified box. Restore just that
    // edge on this specific input, before the model and transcript see it.
    if (!sameDraft(e, job)) {
      finish($, job, 'refused', 'draft');
      return { drop: 'The message box changed before Harbor could submit it.' };
    }
    const result = await next(e.text !== job.original ? { ...e, text: job.original } : e);
    if (result.text === job.original) finish($, job, 'delivered');
    else finish($, job, result.drop ? 'refused' : 'uncertain', 'hook');
    return result;
  });
}
