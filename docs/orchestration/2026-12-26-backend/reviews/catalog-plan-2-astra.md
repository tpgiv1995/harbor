# Session catalog, second plan review by astra

**I would not build it exactly as written.** I would say yes after one change to the design. Give main an explicit way to distinguish a saved answer from a verified current answer, and to recover when it misses an update. That distinction must govern guards, linking and deferred text reads.

I checked the revised plan at `c772fae8` against `bef67f24` and both first reports. The following are the failures that remain or are new.

## 1. The early start can permanently save a wrong parent.

**Plan:** `CATALOG.md:55–63`. **Code:** `providers/delegations.js:243–253`, `sidebar-bridge.js:312–327`.

The saved database knows one Codex run. A second run started in the same folder 700 milliseconds later while Harbor was closed. The first background pass sees one candidate and saves the parent link. Reconciliation discovers the second candidate. The correct answer is now ambiguous, but the bridge removes obsolete links through the exact-resume branch only.

**Proof.** `cat2-start.cjs` ran the actual bridge and link calculation. After reconciliation the fresh calculation returned no link. The wrong link remained both on disk and in main.

The same incomplete inventory can make an ambiguous Codex title prefix appear unique.

**Change.** Defer inferred links and prefix-based pane assignments until their candidate inventory has been checked. Exact identities can proceed earlier.

## 2. A stale known row still passes the new guard.

**Plan:** `CATALOG.md:61–63,86`. **Code:** `providers/history-index.js:712–729`, `sidebar-bridge.js:898–905`, `index.js:1154–1165`.

Replace a typed transcript with a machine-made one of equal size and modification time. Import its previous entry without an inode. Even the first verification pass accepts the cached evidence. Asking the guard again inside the lock repeats the wrong answer.

**Proof.** `cat2-import.cjs` returned `cli` and writable from the imported entry. A fresh reading returned `sdk-cli` and read-only.

There is also a startup ordering problem. Restored window ids come from the renderer's local storage at `renderer/index.jsx:212,293`. Main creates that renderer at `main/index.js:3635`, after starting the bridges. It cannot currently check all restored windows before creating them.

**Change.** Verify the evidence of an actionable target on demand, including imported entries of uncertain identity. Allow the renderer to report its restored ids before enabling their actions. Apply the same rule to resume by id without a pane.

## 3. Main can permanently miss a committed change.

**Plan:** `CATALOG.md:45,55,59,76`. **Code:** `providers/history-index.js:895–917,1220–1225`.

The worker commits a replacement row and dies before posting it to main. A replacement worker opens the same database. Its next walk sees that the file matches the stored row, so it has no change to send. Main retains the previous answer.

**Proof.** `cat2-gap.cjs` reproduced that sequence. The database held `sdk-cli`, main held `cli`, and the next comparison found nothing dirty.

The disk-full rule has the opposite problem. Line 55 publishes after committing, while line 76 assumes main already has the new answer when the commit fails.

**Change.** Retain today's worker generation and sequence checks. Reload the map on worker replacement, database replacement or a missing sequence. Define how unsaved changes reach main and how their texts remain available. This needs no persistent change table.

## 4. Updating the map can leave the background worker behind.

**Plan:** `CATALOG.md:51,59,106`. **Code:** `providers/delegations.js:399–403,433–448`, `sidebar-bridge.js:312–316,491–495`.

The current worker decides whether it received new rows by comparing the collection's identity. Mutate the same collection and an added or changed row can stay invisible. Rebuild the whole array on each change and the worker copies all eligible rows again.

**Proof.** `cat2-rows.cjs` added a second Codex row. The worker still held one until the caller supplied a new array.

**Change.** Give the background inventory its own generation. Rebuild its complete input when that inventory changes. Measure the copying and the existing whole-list loops before promising zero refresh cost for old rows.

## 5. Removing prompt text still changes answers.

**Plan:** `CATALOG.md:59,93`. **Code:** `index.js:1672–1680`, `providers/delegations.js:311,320`, `providers/team.js:91–108`, `shared/team-model.cjs:158–169`.

An older Codex prompt can mention a batch title after a preamble. A batch-worker mark does not preserve the title it mentioned. The orchestration join must retrieve that text before filtering candidates.

Two additional readers are missing from the deferred-text list. The background worker uses the child's opening prompt, and the team chart uses an older ancestor's prompt to name it.

**Proof.** `cat2-rows.cjs` changed a failed batch to `no-signal`, emptied a helper's brief and changed an ancestor's name from `Message to Orion` to its generic title.

**Change.** Fetch these texts in batches before their respective decisions. Restore prompt text when a session is pinned or becomes interactive. Bind each response to the selected transcript and its generation so a late answer cannot attach to a replacement row.

## 6. The new owner's token does not isolate the old reader.

**Plan:** `CATALOG.md:55–65,78`.

A second program claims the file and changes a prompt. The first program has not attempted another write, so it has not discovered the takeover. Its main map still describes the first version, while its lookup and search connections can already read the second.

**Proof.** `cat2-owner.cjs` reproduced that disagreement. After switching the writer to a private file, the original search connection continued reading the previous file.

The in-memory fallback has another problem. `cat2-import.cjs` opened two ordinary SQLite memory connections. The second had no prompt table.

**Change.** Switch both connections and main's map together. Reject outstanding results from the previous database. Use the owning connection for searches in memory mode.

## What I would leave out

I would remove the rule that a second program evicts a healthy owner. Let the newcomer use the private file instead. Keep the transaction ownership check. The only loss is that the second program cannot make its own catalog the preferred persistent copy.

I would also leave out the promise of zero work per refresh for old machine-made sessions until the existing full-inventory consumers have been measured. A bounded, measured cost is a usable acceptance condition.

## Verdict

Build after adding the **freshness and recovery contract for main's map**. Specify which answers are provisional, what establishes their validity, which actions must wait, and when an incomplete or interrupted update requires a fresh snapshot. Keep the private databases and the existing complete background-answer protocol.

The four proof scripts are in `C:\dev\.orch\harbor\scratch\catalog-astra`. No repository files were changed.