**No. Before release, fix the two races that restore older permissions, preserve terminal input order, close the missing-session exceptions, and repair the interactive fallback and retries. Then repeat the release tests.**

I compared the two exports and ran the reproductions with Node 24.19.0 against synthetic stores. The guard scripts use the actual bridge and terminal input handler with a simulated daemon and input destination. No live sessions received input.

Scripts are in `C:\dev\.orch\harbor\scratch\review-astra-3\`. Source references are relative to `C:\dev\.orch\harbor\scratch\review-s5\app\src\main\`.

## Findings, most harmful first

### 1. A slow provider lookup can permanently undo a newer Claude check.

**`mixed.cjs` — occasional during startup.**

A live Claude transcript was initially empty. The startup lookup read it, then waited for a Codex file. Meanwhile Claude appended its headless opening record. The walk finished and main correctly protected the worker. The delayed startup answer then replaced that row with the empty one.

The catalog still said `sdk-cli`. Main accepted a key and continued accepting keys after another ordinary refresh.

`providers/catalog-thread.js:133–143` holds Claude's answer while awaiting the other providers. `providers/history.js:146–170` and `sidebar-bridge.js:343–364` install it without checking whether something newer arrived.

**Change.** Number the readings when taken and reject older answers at both main-side maps. Return independent provider answers separately.

### 2. An older provider listing can reopen a protected Codex worker.

**`race.cjs` — occasional on a busy store.**

I paused a listing after it collected an empty Codex transcript but before it finished reading native titles. The transcript acquired an `exec` header and its watcher reported it. `askNow` correctly refused the first key. Releasing the older listing removed the lineage. The second key went through. A fresh listing restored protection.

`providers/provider-history.js:769–790` builds the list across several awaits. `providers/provider-rows.js:67–77,91,148–164` checks whether a listing overtook a lookup, but misses the reverse order.

**Change.** Record a revision per path. When installing a listing, retain facts obtained by a later lookup. Apply the same ordering before saving learned facts.

### 3. A missing row can still mean permission.

**`missing.cjs`, `absent.cjs` — plausible between process launch and the first watcher refresh.**

I created two Codex `exec` logs and reported both changes before the provider listing ran. A newly created pane accepted input without a lookup. An older pane accepted input because the previous complete listing lacked its id. Both became read-only after refresh.

Separately, a timed-out lookup for a session missing from a settled list permitted two keys without checking the foreground process.

`sidebar-bridge.js:333–340,437–442` exempts new panes and treats settlement as sufficient even without a row. `providers/provider-rows.js:154–163` only asks files already in `held`.

**Change.** Distinguish a confirmed new conversation from a newly reported pane. Consume pending evidence for missing ids. Permit the timeout exception only for an actual checked row or confirmed interactive process.

### 4. Terminal keys arrive out of order.

**`order.cjs` — likely whenever a short file refusal coincides with typing.**

The first key encountered a held transcript. I released the file 55 ms later and sent the second key. Both succeeded. The destination received **b, then a**, about 200 ms apart.

`sidebar-bridge.js:424–435` sleeps between attempts. `index.js:1156–1160,1620–1621` handles each key independently. The renderer also submits them independently at `app\src\renderer\terminal\XtermPane.jsx:154–155`.

**Change.** Serialize the complete check and write by pane in arrival order. Revalidate the pane identity before delivery.

### 5. The interactive fallback misclassifies two supported programs.

**`held.cjs`, `argv.cjs` — likely for Cursor during a refusal, rarer for Gemini.**

An interactive Cursor session with a held transcript made 20 lookups, waited 5,006 ms and lost its key. Conversely, Gemini launched with `--prompt` passed the interactive fallback, while `--print` was refused. They are equivalent headless flags according to `bin\harbor-bin.cjs:912–913`.

`sidebar-bridge.js:398–402` relies on `app\src\shared\sub-sessions.cjs:39–50`, which has no Cursor recognition and misses Gemini's alias.

**Change.** Recognize the supported interactive Cursor launch forms and both Gemini headless flags. Check the foreground process promptly after an explicit file refusal.

### 6. A changed delegation file can leave a helper writable.

**`links.cjs`, `links-held.cjs` — occasional with two programs.**

After a successful empty link read, another program added a parent. I refused the next read once. The helper accepted input. The five-second retry was scheduled and then cancelled by the ordinary scan's next deadline.

With permanently unreadable links, alternate keys to an interactive pane waited the entire configured guard deadline. A successful transcript lookup repeatedly removed the pane's confirmation.

See `sidebar-bridge.js:285–293,346–347,419–440,453–466`.

**Change.** Mark a changed but unread link file unresolved. Give its retry an independent timer. Retain interactive confirmation while the same process occupies the pane.

### 7. Some retries never run, while others bypass their delay.

**`retry.cjs` — likely wherever a watch or side file remains unavailable.**

Eleven failed Gemini watch attempts produced zero additional listings or notifications. A new conversation appeared only when I explicitly requested rows. Conversely, ten main requests during the first backoff interval caused ten reads of a permanently held Codex title file.

`providers/provider-history.js:252–265` schedules replacement walks for Codex and Cursor only. Lines 808–810 and 976–977 leave a failed side read immediately due.

**Change.** Schedule the missing Gemini walk and respect per-input retry deadlines until a new event arrives.

### 8. A transient database read error triggers destructive recovery.

**`catalog-name.cjs` — rare but expensive.**

I injected one SQLite I/O error while reading the catalog name. Harbor set aside the healthy database and opened an empty replacement.

`providers/catalog-store.js:147–148,275–281,344–347` converts every metadata read exception into evidence of damage.

**Change.** Preserve SQLite errors and classify only missing or malformed required metadata as damage.

## Checked and sound

- All 42 tests passed across `history-catalog.test.js`, `history-index.test.js` and `catalog-thread.test.js`, run separately.
- `inside-lock.cjs` confirmed that removing a pin while waiting prevented delivery inside the pane lock.
- The healthy quiet provider fixture produced no extra listings or notifications.
- I found no demonstrated reason to reverse the explicitly deferred decisions.