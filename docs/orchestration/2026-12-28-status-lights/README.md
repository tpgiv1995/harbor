# Status lights: what they mean and how the working one pulses

Research of 2026-12-28 for the change that follows version 0.4.2. The sentence behind every claim is in `SOURCES.jsonl` (49 claims, 37 pages, all quotes checked against their pages), the measurements are in `runs.md`, the color check is `colors.mjs`, the test that made the numbers is `pulse-test\`.
The rules live in `C:\dev\ai-dev\playbook\15-dense-dark-apps.md`, rule 5 and the code at its end.

## Decided

| Light | Means | Drawn as |
|---|---|---|
| Blue, pulsing | It works, its own helpers, workflows and awaited commands included | `#437ffe`, opacity 1 to 0.5 and back in 3 seconds, with a hold at each end |
| Green | It finished and waits for the next message | filled, still |
| Gold | It asks a question or wants a permission | filled, still; nothing else is gold |
| Grey | Asleep: closed, put to sleep, or seen and quiet for more than an hour | hollow ring, `#6f737a` |

Violet and the light blue go. The count beside a project keeps saying how many finished sessions have not been looked at. The same four in the list, the window header, the title bar and on the phone.

## What the research changed

- **The grey becomes a true grey.** Today's `#8d96b5` is bluish and sits closest to the working blue of all six pairs (17 against 33 and more). In a window that is not selected both are dimmed as well.
- **A plain endless fade is not free, and the live blur was the larger fault.** On this laptop as it is now (RTX 5080 drives the screen, the built-in Radeon is off) a plain fade draws 243 frames a second and takes 31 to 49% of one of 32 processor threads; the graphics chip itself stays under 1%. The September figure of 69% was the Radeon with a window-sized live blur redrawn in each of those frames.
- **Stepping alone does not do it.** `steps()` was tried in September and still cost 63%. Dots that begin at different moments step on different frames: eight of them draw 169 times a second. Put on one clock they draw 24 times. Orca and Hermes both do this.
- **Nothing may run between changes.** An animation in steps, even on one clock, takes 10 to 14% of a thread, because the browser still wakes at every refresh. One timer that makes 8 small changes in a third of a second and then holds takes 2.8%. That is the version to build.
- **An endless 12 or 6 steps a second looks like stutter** (Orca's users). The fade itself therefore runs at 25 a second, and rests between fades.
- **Dots scrolled out of the list must stop**, or they wake the page 241 times a second for nothing.
- **A session that left helpers running is working.** This is the most reported fault in apps of this kind. A server left on from an earlier turn does not count.

## Built on 2026-12-29, and what the building changed

- **Which jobs count as work** was read from the real sessions first. "Left on from an earlier turn" is the wrong test: a rebuild was awaited 37 minutes and six turns later, while a lone watcher of the same turn was nothing to wait for. A command that never ends by itself does not count, whenever it was started.
- **A session that finished unseen and then slept is grey with a bold name.** Grey is what it is, and the name says there is news.
- **Dimmed windows made the blue grey.** Their filter turned `67 127 254` into `59 91 157`. It now sits on the window's parts, and the light keeps its color.
- **The list was behind the window** by a minute or two at the start of a turn. The window now tells it.
- **The pulse in the real app**, twelve windows, six at work, eleven dots, middle of six turns of 16 seconds each: 2.6% of a thread for window and graphics with it off, 5.1% with it on, so 2.5%. Eight steps every two seconds gave 1.9 to 3.6% over three runs, too close to the limit. Dots all over the window make the graphics process redraw most of it, which the small test page did not show. Going up to exactly 1 makes the browser build its list of layers anew each time (2.6 ms), so it stops at 0.999.
- **The window alone takes 1.5 to 5% of a thread.** The 7 to 12% noted in the bloat run came from a frame loop that only test mode runs.

## Side by side with the others

| | Working | Waits for you | Finished | Asleep | Pulse |
|---|---|---|---|---|---|
| Claude agent view | animated | yellow | green | small dot | glyph changes |
| Orca | yellow ring turning | amber question mark | green dot | grey | 12 steps a second, one clock, stops out of sight |
| Hermes | accent dot, row edge moves | amber | green | smallest grey | web animation in steps, one clock, stops out of sight |
| T3 Code | pulsing dot | amber or indigo | own mark | none | held and stepped, 2 s, no shared clock |
| Zed | turning icon | warning color | not checked | muted | endless fade, 2 s |
| Harbor, next | blue dot pulsing | gold | green | grey ring | 8 changes, hold, 8 back; one timer, none when nothing works or is in sight |

Orca draws working in yellow, which Harbor cannot do, because gold is the question. Zed's row was read only for its states and its fade.

## To build, in its own copy, after 0.4.2 is public

1. `rail-status.cjs` and `session-run-state.cjs`: four results. Working takes in helpers, workflows, monitors and awaited commands; a server left on from an earlier turn does not count.
2. The dots in `Sidebar.jsx`, `SessionTile.jsx`, `NeedsTray.jsx` and the phone (`SessionRow.jsx`, `AppShell.jsx`, `rows.js`), the colors in `styles.css`, `window.css` and the phone's `tokens.css`. A dot is not dimmed with its window.
3. `pulse.js` from the playbook. The main window runs with `backgroundThrottling: false`, so Chromium does not stop it when Harbor is minimized: main tells the page, and the page stops the pulse.
4. `no-decorative-gpu-cost.test.js`: the ban on motion stays for everything but this one dot; new checks for one timer, for no timer when nothing works or nothing is in sight, and for an empty `document.getAnimations()`. `views.md` bullets on the header, the rail light and motion follow.
5. Prove it: every light set in a real app and looked at in the list, a selected and an unselected window, the title bar and the phone; `lint.py --align`; then Harbor's own use with several sessions working, pulse on against pulse off.
6. **The gate:** Harbor stays light. The lights land first with a still blue dot; the pulse is its own small change (about 20 lines, no package). It stays only if on against off is 3% of one thread or less in the real app and nothing feels slower. Otherwise the blue dot stays still.

## Not settled by this run

- What a pulse costs on the built-in Radeon, if the laptop is switched back to it. 8 drawings a second instead of 243 is the protection.
- How it looks to the eye in Harbor itself: 8 changes in a third of a second have not been looked at yet.
- A single short beat every 5 seconds is too rare to be seen (Hermes, one report), so ours changes every second.
