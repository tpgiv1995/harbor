# What a pulsing dot costs, measured

2026-12-28, Lenovo Legion: 32 logical processors, RTX 5080 laptop chip drawing everything (the built-in Radeon is switched off), 240 Hz screen.
Harbor's own Electron 37.10.3 (Chrome 138), one 2400 x 1500 window with 50 list rows and 16 windows of text, far off every screen and never focused. No live blur.
Four runs of about a minute, two of them in reverse order; the middle value stands, the range beside it. "% of one core" is the page plus the graphics process. The name says how many dots pulse.

Not measured here: what Windows itself spends putting a visible window on the screen, and the built-in chip. Harbor's own number on the user's screen is taken with `app/scripts/measure-focused-gpu.ps1` once the lights are in.

- screen 241, 241, 242, 241 Hz, Electron 37.10.3, Chrome 138.0.7204.251, reduced motion false, 4 runs
- still | drawn/s 0 | woken, not drawn/s 0 | page frames/s 0 | 0.3% of one core (0.3 to 0.6) | chip 0% | 3 runs
- smooth-1 | drawn/s 242 | woken, not drawn/s 0 | page frames/s 0 | 31.1% of one core (31.1 to 31.1) | chip 0.57% | 1 run
- smooth-8 | drawn/s 243 | woken, not drawn/s 0 | page frames/s 0 | 38.5% of one core (35.7 to 39.5) | chip 0.63% | 4 runs
- smooth-66 | drawn/s 243 | woken, not drawn/s 0 | page frames/s 0 | 48.6% of one core (48.6 to 48.6) | chip 0.91% | 1 run
- duty-8 | drawn/s 8 | woken, not drawn/s 235 | page frames/s 0 | 8.9% of one core (8.4 to 9) | chip 0.04% | 3 runs
- steps24-8 | drawn/s 24 | woken, not drawn/s 219 | page frames/s 0 | 11.7% of one core (10.8 to 12.8) | chip 0.07% | 3 runs
- steps24-66 | drawn/s 24 | woken, not drawn/s 220 | page frames/s 0 | 13.2% of one core (13.2 to 13.2) | chip 0.18% | 1 run
- steps10-8 | drawn/s 10 | woken, not drawn/s 232 | page frames/s 0 | 8.5% of one core (8.5 to 8.5) | chip 0.06% | 1 run
- beat-8 | drawn/s 68 | woken, not drawn/s 0 | page frames/s 9 | 16.1% of one core (16.1 to 16.1) | chip 0.32% | 1 run
- beatsteps-8 | drawn/s 8 | woken, not drawn/s 59 | page frames/s 8 | 5.6% of one core (5.6 to 5.6) | chip 0.06% | 2 runs
- tick12-8 | drawn/s 12 | woken, not drawn/s 0 | page frames/s 12 | 4.7% of one core (4.6 to 4.8) | chip 0.03% | 2 runs
- tick24-8 | drawn/s 25 | woken, not drawn/s 0 | page frames/s 25 | 8.7% of one core (8.3 to 9) | chip 0.08% | 2 runs
- hidden-8 | drawn/s 0 | woken, not drawn/s 241 | page frames/s 241 | 13.6% of one core (8.4 to 14.9) | chip 0% | 3 runs
- dimmed-8 | drawn/s 24 | woken, not drawn/s 217 | page frames/s 0 | 12.4% of one core (12.4 to 12.4) | chip 0.11% | 1 run
- unsync-8 | drawn/s 169 | woken, not drawn/s 73 | page frames/s 0 | 29% of one core (28.4 to 29.6) | chip 0.41% | 2 runs
- aligned-8 | drawn/s 25 | woken, not drawn/s 219 | page frames/s 0 | 11.3% of one core (11.3 to 11.3) | chip 0.07% | 1 run
- apng-8 | drawn/s 13 | woken, not drawn/s 0 | page frames/s 0 | 5% of one core (5 to 5) | chip 0.04% | 1 run
- color-8 | drawn/s 242 | woken, not drawn/s 0 | page frames/s 243 | 61.8% of one core (61.8 to 61.8) | chip 0.88% | 1 run
- svg-8 | drawn/s 243 | woken, not drawn/s 0 | page frames/s 0 | 37.7% of one core (37.7 to 37.7) | chip 0.6% | 1 run
- recipe-66 | drawn/s 24 | woken, not drawn/s 219 | page frames/s 0 | 13.5% of one core (13.5 to 13.5) | chip 0.09% | 1 run
- recipe-8 | drawn/s 24 | woken, not drawn/s 217 | page frames/s 0 | 10.9% of one core (10.9 to 10.9) | chip 0.06% | 1 run

## The budget version (the one Harbor gets)

Most of what `recipe` costs is the browser waking 240 times a second to ask whether a step is due. So nothing runs between changes: one timer makes 8 small changes in a third of a second, holds, and makes 8 back. Five more runs the same evening; "heavy" is a page with 16 windows of 400 lines each.

- `soft8`, 8 dots: 2.8% of one thread, in all three runs, light and heavy. With 6 changes 2.2%, with 4 changes 1.5%, a plain switch without a fade 0.5%.
- `soft8`, 66 dots: 3.2 to 3.4%.
- `kit` (the playbook's own code, `pulse.js`, which also watches what is in sight), heavy: 8 dots 2.8%, 39 and 51 dots in sight 9.3 and 6.9%, all scrolled out of sight 0.1% and no timer runs.
- Words streaming into three windows, heavy: 7.5, 10.2 and 10.7% without the pulse, 12.0% with 8 dots pulsing.
- `ramp6`, a short animation started once a second: 3.8%. `plain6`, without `will-change`: 3.0% against 2.2%.
- Harbor itself at 9:28 PM with several sessions working, all its own processes: 29.8% of one thread over 20 seconds.

What each is:
- `still`: no dot moves. `smooth`: an ordinary endless fade. `svg`: the same on an svg. `color`: fading the color instead of the opacity.
- `steps24`, `steps10`: the fade in 24 or 10 steps each way over 2 seconds, all dots started together. `unsync`: 24 steps, each dot started at its own moment, as happens in a real app. `aligned`: the same, then every start time set to 0.
- `duty`: T3 Code's held-and-stepped pulse. `beat`: one smooth beat of 0.9 s every 2 s, then rest; `beatsteps`: that beat in steps. `tick12`, `tick24`: a timer sets the opacity. `apng`: a moving picture of 12 frames a second.
- `hidden`: 24 steps on dots scrolled out of the list. `dimmed`: inside windows at 80% opacity.
- `recipe`: the first choice, replaced by the budget version: Web Animations, 24 steps each way between 1 and 0.5, every start time 0.

Run it again: `app\node_modules\electron\dist\electron.exe docs\orchestration\2026-12-28-status-lights\pulse-test\main.js --heavy --only=still,smooth-8,kit-8 --out=<file.json>`, then `node show.mjs <file.json>`.
