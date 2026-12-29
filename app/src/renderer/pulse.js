// THE ONE THING IN HARBOR THAT MOVES BY ITSELF: the blue dot of a session that works (2026-12-29).
//
// An endless fade in CSS draws the window at the screen's own rate for as long as it runs: 243 times a second here,
// 31 to 49% of a processor thread. In steps it still wakes at every refresh, 10 to 14%. This is 5 small changes in a
// quarter of a second, a hold, 5 back, a hold: three seconds in all, and one timer for every dot. In the real app with
// six sessions working it adds 2.5% (`node scripts/drive-look-win.js --scenes pulse`); the limit it has to keep is 3%.
// How it was found: docs/orchestration/2026-12-28-status-lights/runs.md. So: no second timer, no animation in a
// stylesheet, and no timer at all when nothing works, when every working dot is scrolled away, or when Harbor is
// minimized.
//
// Use: <span ref={working ? pulse : undefined} />
const STEPS = 5, STEP_MS = 50, HOLD_MS = 1300;
const HIGH = 0.999, LOW = 0.5; // never quite 1: crossing it makes the browser build its list of layers anew, 2.6 ms each time
const dots = new Set();
let at = 0, now = HIGH, timer = 0, away = false;

function next() {
  const step = (at % STEPS) + 1;
  const part = (HIGH - LOW) * (step / STEPS);
  now = at < STEPS ? HIGH - part : LOW + part;
  for (const dot of dots) dot.style.opacity = now;
  at = (at + 1) % (2 * STEPS);
  timer = setTimeout(next, step === STEPS ? HOLD_MS : STEP_MS);
}
function settle() {
  const run = dots.size > 0 && !away;
  if (run && !timer) next();
  if (run || !timer) return;
  clearTimeout(timer);
  timer = 0; at = 0; now = HIGH;
  for (const dot of dots) dot.style.opacity = '';
}
function start(dot) {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  dots.add(dot);
  dot.style.willChange = 'opacity';
  if (timer) dot.style.opacity = now;
  settle();
}
function stop(dot) {
  dots.delete(dot);
  dot.style.opacity = dot.style.willChange = '';
  settle();
}
let seen = null;
export function pulse(dot) {
  if (!dot) return undefined;
  seen ||= new IntersectionObserver((list) => list.forEach((one) => (one.isIntersecting ? start : stop)(one.target)));
  seen.observe(dot);
  return () => { seen.unobserve(dot); stop(dot); };
}
// The desktop window never says it is hidden (backgroundThrottling is off), so main does; a phone's page says it itself.
export function restPulse(hidden) { away = Boolean(hidden); settle(); }
if (typeof document !== 'undefined') document.addEventListener('visibilitychange', () => restPulse(document.hidden));
export const pulseState = () => ({ dots: dots.size, running: timer !== 0 });
