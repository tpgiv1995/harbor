Round four is implemented, including the resizable web previewer, Point at it, all eleven findings and the review fixes. Updated `RESULT.md` and wrote the offscreen drive without running it.

**Opening costs** in milliseconds, today → revised.

| File | Processor | First open | Longest hold |
|---|---:|---:|---:|
| 111 MB | 828 → 672 | 4072 → 373 | 15 |
| 129 MB | 874 → 531 | 714 → 291 | 12 |
| 286 MB | 1594 → 984 | 1461 → 630 | 12 |
| 341 MB | 2047 → 1703 | 1809 → 972 | 13 |
| 267 MB | 3828 → 2203 | 9710 → 1745 | 14 |

All five first opens beat today’s costs. Explicit reopens are slower, at 286–1751 ms, because closing releases the parser cache. The test confirms zero retained prefix entries. Heap usage remains unmeasured.

**Tests** — 29 files, 511 passed, 0 failed, 2 skipped because the optional 108 MB fixture was absent.

From `C:\dev\.orch\harbor\images-ondemand\app`

```powershell
npm test -- providers/thinking-replay providers/transcript.test providers/transcript-earlier providers/transcript-audit providers/transcript-perf providers/transcript-tasks providers/transcript-images main/transcript-window main/no-whole-transcript-read main/panel.test main/preview.test main/rpc-router renderer/panel-model renderer/compose-doc renderer/compose-keys renderer/session-tools renderer/command-bar-attachments renderer/no-decorative-gpu-cost renderer/usage-reset renderer/rail-meter-layout renderer/app-preferences main/send-later renderer/jump-model renderer/stage-resolve renderer/review-model main/queue-take-back main/side-question renderer/side-model renderer/earlier
```

**Only a real window can prove**

- Guest navigation, storage, permissions, crash recovery and cleanup.
- Pointing accuracy at every width and zoom, chip editing and the sent text.
- Reload on save, scroll restoration and running sites.
- Panel resizing, grid restoration, sharing modes and visual details at both requested sizes.
- Scheduled delivery across sleep and restart, live session changes and sixteen-window startup memory.

No build, browser, Electron, server or commit.