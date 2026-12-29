Committed **`c6f77e3b`** on `lean`, directly above `e7b22e74`. No push or history rewrite.

### Number 6 corrected

- Removed the age cutoff. Candidates now follow the revised design, including eight rail logs per home and live-pane logs.
- Cached successful tail readings by size, write time and file identity. Growth alone triggers a reread. Failed reads are retried, departed candidates are forgotten, and reset windows continue aging.
- Fixed both apostrophes and documented the Windows write-time trap in `C:\dev\.orch\harbor\slot-1\docs\claude\views.md`.

### Verification

**91 tests passed across six targeted suites.** All three requested regressions failed before the correction.

| Test | Before | After |
|---|---|---|
| Fresh line with day-old write time | Usage endpoint called | Local 21%, no usage endpoint call |
| Growth with unchanged write time | 12% → 12% | 21% → 56% |
| Unchanged tail across two readings | 2 opens | 1 open |

Additional tests cover candidate eviction, equal-size replacement, failed reads, sign-in changes and per-home selection.

### Remaining concern

The eight-newest rule still has a blind spot. I reproduced it with nine synthetic logs. A live log ranked ninth by write time contained 62%, while another contained a still-fresh 31%. Harbor returned 31%. Once the live log's write time advanced, Harbor returned 62%.

I retained the approved eight-log rule. Claude's real-store comparison should specifically check for this case.

The worktree contains only the two original untracked items. No live Harbor component was touched.