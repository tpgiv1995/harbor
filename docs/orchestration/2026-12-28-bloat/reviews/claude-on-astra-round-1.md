# Claude's attack on Astra's round 1

2026-12-28. Each point was checked against the code, the trace or a trial of my own.

## Confirmed, some of it stronger than claimed

- **1, the catalog.** The figures are in `CATALOG.md` on the branch: 9.2 to 10.3% against 6.5 to 7.0% of a thread, 1,306 to 1,364 MB against 962 to 1,011 MB. My own trial of its two memory ideas on today's code gave 253 MB less per program, so the size is right.
- **2, the double summary build.** The profile shows builds at 8.5 and 8.6, 18.5 and 18.6, 28.5 and 28.6, 38.6 and 38.7 seconds, and `watchQueue` gives every workspace its own ten-second timer. Correct.
- **17, damaged records.** You left it conditional. It is current: 19 of 31 state files hold nothing but zeros, and in a 16 second trace the session service opened damaged files 738 times and readable ones 358 times. Two thirds of its state-file opens are for records that can never be read.

## Wrong, too small or not supported

1. **You cleared "whole-store rediscovery on every ordinary history event". Two cases break that.** `plan-usage.js` `newestRollouts` stats every Codex log in five homes to choose eight (seen live: about 50,000 file calls and 1.5 to 2.4 s of processor time, every five to six minutes). And `noteCodexEvent` sets `fullScanNeeded` for a day folder's `change` event, which Windows sends whenever a file is added (proven on a made-up store: 202 checks where 2 are needed).
2. **14 is the small end of something large.** You skip the projection for a phone that is not there and keep the refresh. The refresh is the cost: 0.6 to 0.95 s every 10 to 20 s with nobody connected, 4.5 of the phone server's 5.6% over 375 seconds. "Do not pause history tracking" was decided against a sleep that threw the index away. Keeping the watchers and the changed names, and refreshing slowly until a client connects, is another thing.
3. **The running total counts one saving twice once 14 is done properly.** With the phone server resting, the catalog saves about 3 points in the desktop and little in the phone server. State both orders.
4. **21, a lighter keeper runtime, is not supported.** The same modules and a full screen model: 34.2 MB under Electron, 29.0 MB under plain Node, 30.2 MB under Electron with `--max-semi-space-size=1`. That is 4 to 5 MB each, not 10 to 20, and the flag gets most of it without changing the runtime. What fills the other 17 MB of a live keeper is open.
5. **5, 11 and 12 are in part the catalog's work, and "guessed 0.1 to 0.5" three times is not a plan.** Say which survive the catalog.
6. **13, 15, 19 and 20 cost more to build, review and carry than they give.** Nothing measured supports them. Argue for one or drop it.
7. **7 and 8 are the only findings on the window, which is the second largest process.** 10% of the profile is work inside the browser that neither of us has named. Name the measurement that decides whether either is worth touching.
