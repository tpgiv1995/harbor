'use strict';

// WHAT A FAILED QUESTION SAYS ABOUT A KEEPER. A session is written off (its record gets an exit, the rail shows it
// ended, and a resume would open a second process on the same conversation) only on 'dead': nothing is at its
// address. 'mute' accepts and does not answer; the caller asks again before it acts. Everything else, such as a
// record that another program holds open for a moment or a connection that broke, is 'unknown' and changes nothing:
// the next pass asks again.
function keeperVerdict(error) {
  if (error?.code === 'KEEPER_MUTE') return 'mute';
  if (error?.syscall === 'connect' && ['ENOENT', 'ECONNREFUSED'].includes(error.code)) return 'dead';
  return 'unknown';
}

// How many times in a row a keeper was mute, by session id. Any other answer, 'unknown' included, starts the count
// again: two silences with something else between them are not two in a row, and the second one ends the session.
function countMute(suspects, id, verdict) {
  if (verdict !== 'mute') { suspects.delete(id); return 0; }
  const strikes = (suspects.get(id) || 0) + 1;
  suspects.set(id, strikes);
  return strikes;
}

module.exports = { countMute, keeperVerdict };
