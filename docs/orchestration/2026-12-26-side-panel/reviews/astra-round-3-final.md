Implemented separate allowances for 240 messages, 240 steps and 240 thoughts. Desktop and phone share the folding model. Thinking stays out of replies, previews, notifications, titles and worker results.

All eight original replay checks failed before the fix. The generated sessions now retain every prompt and reply, both live and freshly opened.

| Session | Written | Retained |
|---|---:|---:|
| 1 | 6 / 180 | 6 / 180 |
| 2 | 11 / 94 | 11 / 94 |
| 3 | 8 / 73 | 8 / 73 |
| 4 | 51 / 162 | 51 / 162 |

The phone’s initial payload measured **491 bytes for both one and 2,000 thoughts**. Expanding the first session recovered all 415 steps and 236 thoughts.

**367 tests across 25 files. 365 passed, zero failed, two skipped** because the optional 108 MB transcript was absent.

Ran from `C:\dev\.orch\harbor\images-ondemand\app`:

```powershell
npm test -- providers/thinking-replay providers/transcript-earlier providers/transcript-audit providers/transcript.test providers/transcript-tail providers/transcript-perf providers/transcript-images providers/transcript-codex.test providers/transcript-gemini providers/transcript-tasks main/transcript-window main/rpc-router renderer/step-rows renderer/session-tools renderer/turn-run renderer/earlier shared/transcript-blocks providers/provider-preview providers/team-fold renderer/needs-tray main/notify.test renderer/reply-tools renderer/copy-flavors web/phone-return providers/codex-inherited-history
```

Updated `RESULT.md`. Cursor thinking was tested synthetically. Real-screen verification remains with the lead. No build, browser, Electron, server or commit.