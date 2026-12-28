'use strict';

const HOUR = 3600000;
const cards = ['Now', 'Plans', 'New', 'Windows', 'Screen', 'Computer'];
const entry = (last, questions) => questions || !cards.includes(last) ? 'Now' : last;
const step = (card, direction) => cards[(cards.indexOf(card) + cards.length + direction) % cards.length];

function momentLine({ action, question, problem, quiet, disk, done, head }) {
  if (action) return action.text;
  if (question) return question.title + ' needs you';
  if (problem) return 'Service disconnected';
  if (quiet) return quiet.title + ' · ' + quiet.line;
  if (disk) return disk;
  if (head?.more) return head.count + ' more finished';
  return done ? done.title + ' finished' : '';
}

function diskAlert(last, free) {
  if (!Number.isFinite(free) || free < 0) return { last, warn: false };
  if (free > 70) return { last: null, warn: false };
  const warn = free < 60 && (last == null || free <= last - 20);
  return { last: warn ? free : last, warn };
}

// Arrival is an edge. A title change, a new thumbnail or another rail push
// cannot start the same announcement again. Time is charged only while visible.
function queue() {
  let waiting = [], present = new Set(), last = new Map(), hours = [], starts = null;
  let shown = 0, action = null, space = null, running = null;
  function charge(now) {
    if (starts === null) return;
    running.left -= Math.max(0, now - starts);
    starts = null;
  }
  function notice(value, now) {
    charge(now);
    action = value && { ...value, left: 6000 };
  }
  function disk(text, now) {
    charge(now);
    space = text ? { text, left: 6000 } : null;
  }
  function advance({ now, ids, paused, question }) {
    charge(now);
    if (action && action.left <= 0) action = null;
    if (space && space.left <= 0) space = null;
    if (waiting[0]?.left <= 0) {
      if (waiting[0].more) waiting.length = 0;
      else waiting.shift();
    }
    const current = new Set(ids);
    waiting = waiting.filter((row) => current.has(row.id));
    if (!waiting.length) shown = 0;
    hours = hours.filter((at) => at > now - HOUR);
    for (const [id, at] of last) if (now - at >= 60000) last.delete(id);
    for (const id of ids) {
      if (present.has(id) || last.has(id)) continue;
      last.set(id, now);
      if (hours.length >= 8 && waiting.length + shown < 4) continue;
      if (hours.length < 8) hours.push(now);
      waiting.push({ id, left: 8000 });
    }
    present = current;
    const head = waiting[0];
    const visible = action || (!question && (space || head));
    if (!paused && visible) {
      starts = now;
      running = visible;
      if (visible === head && !head.started) {
        head.started = true;
        if (++shown > 3) head.more = true;
      }
    }
    return { action, disk: space?.text, head: head && { ...head, count: waiting.length }, due: starts === null ? null : starts + visible.left };
  }
  return { notice, disk, advance };
}

function awayLine(ms, questions, finishes) {
  if (ms <= HOUR / 2) return '';
  const minutes = Math.floor(ms / 60000);
  const duration = [minutes >= 60 && Math.floor(minutes / 60) + ' h', minutes % 60 && minutes % 60 + ' min'].filter(Boolean).join(' ');
  const counts = [questions && questions + (questions === 1 ? ' needs you' : ' need you'), finishes && finishes + ' finished'].filter(Boolean);
  return 'You were away ' + duration + '.' + (counts.length ? ' ' + counts.join(', ') + '.' : '');
}
function summary({ rows, finished, working }, opened, workers) {
  return [rows.length && rows.length + (rows.length === 1 ? ' needs you' : ' need you'),
    finished.length && finished.length + ' finished', working.length && working.length + ' working']
    .filter(Boolean).join(' · ') || (opened ? opened + ' open' : workers ? workers + (workers === 1 ? ' worker' : ' workers') : 'Activity');
}
module.exports = { queue, awayLine, summary, cards, entry, step, diskAlert, momentLine };
