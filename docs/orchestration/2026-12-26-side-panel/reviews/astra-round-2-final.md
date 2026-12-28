Addressed all 14 findings and implemented the sweep, including collapsible plan usage, F8 privacy controls, screen-share protection, conversation search, bulk window commands and Send later. Updated `IDEAS.md` and `RESULT.md` for both rounds.

Plan review is read-only because neither recorded prompt proves how to submit notes safely. Ctrl+F searches loaded messages. Visual privacy and live behavior still need the lead’s screen checks.

**507 tests passed across 32 files.** Zero failures, skips or cancellations.

Ran from `C:\dev\.orch\harbor\images-ondemand\app`:

```powershell
npm test -- main/panel.test renderer/panel-model renderer/review-model renderer/step-rows renderer/session-tools providers/transcript-earlier providers/transcript.test renderer/needs-tray renderer/usage-reset renderer/rail-meter-layout renderer/app-preferences shared/preferences renderer/wizard-model setup/ipc.test main/notify.test main/rpc-router renderer/jump-model renderer/no-decorative-gpu-cost renderer/conversation-tools renderer/plan-review main/session-send-key-hint-case renderer/earlier renderer/unseen-completions renderer/conversation-scroll renderer/rail-clock renderer/stage-resolve main/send-later renderer/queue-model renderer/command-bar-attachments providers/folder-facts renderer/folder-summary renderer/new-session-codex
```

No build, browser, Electron, server or commit.