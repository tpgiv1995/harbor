All five changes are implemented. The lead’s backend files are untouched.

1. **Waiting messages.** Looking, editing and taking back each produced **0 deliveries** after a refused claim. Retries use their own clock, claims are flushed before delivery, and confirmed sends survive failed removal without replay.
2. **Attachments.** Scheduled pictures have independent copies. Take-back restores them to the draft, even after cleanup deletes the original.
3. **Sixteen windows.** Two cold reads run at a time with selected-window priority, cancellation and three-second lending. Generated files measured **32 ms selected, 109 ms all sixteen**.
4. **Session files.** Filtering happens before the 500-item limit. The test recovered an older page behind 501 newer files.
5. **Picture chips.** Both spots and areas use the picture’s filename.

**Tests — 121 passed, 0 failed, 0 skipped across seven files.**

From `C:\dev\.orch\harbor\images-ondemand\app`

```powershell
npm test -- main/send-later main/prune-old-files providers/transcript-perf main/rpc-router providers/artifacts.test main/panel.test main/preview.test
```

**Still unproven:** live delivery, actual sleep and power-loss recovery, real-window startup timing, restored picture previews, older-session thumbnails and rendered picture chips.

Updated `RESULT.md`, doctrine and release notes. No build, browser, Electron, server or commit.