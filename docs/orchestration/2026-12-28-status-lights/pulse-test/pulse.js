(() => {
// The pulse of a working dot: down in 8 changes, hold, up in 8, hold; two seconds in all. One timer for every dot, and none
// when no working dot is in sight. React 19: <i className="dot" ref={working ? pulse : undefined} />
const dots = new Set(), less = matchMedia('(prefers-reduced-motion: reduce)');
let at = 0, now = 1, timer = 0;
const next = () => {
  const step = (at % 8) + 1;
  now = at < 8 ? 1 - step / 16 : 0.5 + step / 16;
  for (const el of dots) el.style.opacity = now;
  at = (at + 1) % 16;
  timer = setTimeout(next, step === 8 ? 720 : 40);
};
const start = (el) => { if (less.matches) return; dots.add(el); el.style.willChange = 'opacity'; el.style.opacity = now; if (!timer) next(); };
const stop = (el) => { dots.delete(el); el.style.opacity = el.style.willChange = ''; if (!dots.size) { clearTimeout(timer); timer = 0; at = 0; now = 1; } };
const seen = new IntersectionObserver((list) => list.forEach((e) => (e.isIntersecting ? start(e.target) : stop(e.target))));
window.pulse = (el) => { seen.observe(el); return () => { seen.unobserve(el); stop(el); }; };
window.pulseState = () => ({ dots: dots.size, timer: !!timer, now });
})();
