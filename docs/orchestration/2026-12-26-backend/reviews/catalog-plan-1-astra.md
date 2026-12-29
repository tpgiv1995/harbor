# Session catalog plan review by astra

**I would change the plan before building the store.** The first problem is the permission to send. The second is that the proposed window can change which session Harbor thinks belongs to a pane or a parent. Both can produce wrong answers with a healthy database.

I reviewed `C:\dev\.orch\harbor\slot-1` on branch `catalog`, revision `4cd0dab2`. I confirmed that `app` and `bin` match `bef67f24`. I read `CATALOG.md`, `DECISION.md`, the performance rules, the relevant callers and tests, and the backend-data playbook.

The proof scripts below are in `C:\dev\.orch\harbor\scratch\catalog-astra`. The SQLite experiments used Node 24.19.0 and SQLite 3.53.3. The measurements of the existing saved lists were read-only. I used synthetic files for the failure experiments. I did not run Electron, start a server, open a browser, build the app or run the test suite.

## 1. What breaks, most harmful first

### 1. A session that cannot be identified can still receive a message.

**Plan.** `CATALOG.md:21,60,64`.

**Code.** `app/src/main/providers/history-index.js:645–650,1085–1114`, `app/src/main/sidebar-bridge.js:898–905`, `app/src/shared/sub-sessions.cjs:5–35`.

The plan allows a session that is unknown everywhere because it might be new. It refuses a lookup that gets no answer. Today's readers cannot reliably distinguish those two results.

1. An old machine-made session is outside the window.
2. The catalog is being rebuilt and has not reached it.
3. Its folder refuses listing or its file refuses a stat.
4. The filename lookup fails to find it.
5. Harbor takes the unknown id for a new conversation.

The filename fallback is also specific to Claude's layout. A Codex rollout is discovered through dated folders and a filename containing the id. A Gemini conversation uses a fixed filename under a directory named for the id. Neither is answered by looking for `<id>.jsonl` under Claude's projects.

**Proof.** `guard.cjs` used the real history index. A readable machine-made transcript returned `sdk-cli`. Refusing its stat with `EACCES` and reporting `ENOENT` produced the same public error. The current bridge's read-only check permitted an absent row.

**Smallest change.** Give the guard four distinct answers.

- A known conversation can proceed.
- A known machine-made session follows the existing pin and interactive-pane rules.
- A new conversation can proceed when Harbor has positive evidence of its launch and its intended pane.
- An unavailable, ambiguous or unverified identity must wait or be refused.

A missing record alone cannot establish the third answer. Preserve the first-send path for genuinely new Codex and Cursor panes that have no transcript yet.

### 2. Even a successful lookup can authorize the wrong send.

**Plan.** `CATALOG.md:21,52,57,60–62`.

**Code.** `app/src/main/index.js:1327–1328,3597–3602`, `app/src/server/compose.js:525–532`, `app/src/main/session-send.js:3265–3270,5268–5273,5822–5826,5980–6025`.

A positive window hit is allowed to be 15 seconds old. A guard is allowed to be zero seconds old. The plan serves the second from the first.

Consider a pinned machine-made session. The phone accepts a message while the pin is present. The message waits behind another send. The desktop removes the pin. The phone has not yet received that change, or its send was already queued.

The check inside the pane lock verifies pane identity. It does not ask again whether the session is still writable. The same pane can still belong to the same session after that session becomes read-only.

**Proof.** `guard.cjs` used two bridge instances. Both initially permitted the pinned session. After one removed the pin, the other still permitted it and the current owner refused it. The queue and pane-lock sequence above follows the actual send code.

**Smallest change.** Require a current guard decision immediately before the first irreversible action. That includes launching a resume with a prompt and typing into an existing pane. Check again after a queue or lock wait. Bind the decision to the session, pane identity, relevant catalog revision and current pin/link evidence.

Put this in the shared delivery path. Updating the desktop and phone RPC handlers alone leaves scheduled sends, queued sends, control intents and resume redelivery exposed.

### 3. Cutting the Codex candidate set can turn an ambiguous link into a confident wrong link.

**Plan.** `CATALOG.md:22,37,42,57,113`.

**Code.** `app/src/main/providers/delegations.js:204–254`, `app/src/main/providers/provider-session-link.js:331–349,567–603`, `app/src/main/sidebar-bridge.js:320–326,584`.

There are two separate failures.

**Dispatch matching.** A parent dispatched an agent five days ago. Two Codex roots appeared in the same folder 700 milliseconds apart. One produced another entry today. The other has been quiet for five days.

The full candidate set refuses to choose between them. The proposed window supplies only the recently active one. That makes the match appear unique. Harbor can save a parent link it previously refused to make.

**Pane matching.** Codex can display a 29-character thread-id prefix. The current index looks for collisions across all the Codex rows in that config home. A collision outside the window disappears from the check.

**Proof.** `window.cjs` exercised `linkDispatches()` and `codexTitleIndex()`. With both roots present, the dispatch had no owner and the prefix had no answer. With the old row removed, both selected the remaining session.

**Smallest change.** Add two catalog queries before reducing the rows in main.

- Find every eligible Codex root in a canonical folder over a dispatch's start interval, including the competing candidates.
- Resolve a full id or displayed prefix within a config home with a distinct result for ambiguity.

The first query needs start time, canonical folder, provider and lineage. The second needs home and thread identity. The four proposed indexes do not cover both questions.

### 4. The newest file is not always the one Harbor must use.

**Plan.** `CATALOG.md:37–42`.

**Code.** `app/src/main/providers/provider-history.js:697–700,752–757,795–806`, `app/src/main/providers/history-index.js:811–817`.

Claude chooses the newest file for an id. Codex gives the active copy precedence over an archived copy. It also prefers an unpacked rollout over the corresponding compressed copy.

A Codex execution session can have an active file containing the machine-made evidence and a newer archived copy with different metadata. Marking the newest file current can change the title, archive state, folder and read-only decision.

**Proof.** `stores.cjs` created an older active execution rollout and a newer archive with the same id. Today's provider chose the active one and classified it as read-only. Choosing the newest file instead produced a writable classification.

The live Claude index also contained 41,467 files for 41,461 distinct ids when I read it. Multiple files per id already occur.

**Smallest change.** Define the winning-file rule per provider before writing the schema. Preserve active/archive precedence, packed/unpacked precedence, home and root rank, and deterministic tie handling. Recompute the winner on insertion, replacement, deletion and a move between stores. Record a change for every affected id, including the old id if a path changes identity.

Enforce at most one current file per logical session with a unique partial index once the logical identity is defined.

### 5. A reader can miss a committed change forever.

**Plan.** `CATALOG.md:39–40,48–55`.

The revision, changes and rows must be read from one database snapshot.

1. The phone reads a window at revision 1.
2. The writer commits a session's change to machine-made at revision 2.
3. The phone reads the current revision and records 2 alongside its older window.
4. Its next request asks for changes after 2.

There is no subsequent change to that session. Its old answer survives indefinitely.

A second race exists if a notification is emitted between the initial read and attaching the pipe. A third exists when a committed notification is lost while the connection stays open.

**Proof.** `writer.cjs` reproduced the first race with two SQLite connections. The reader held `typed` at revision 2 while the database held `machine`. Its next change query returned zero rows. A single read transaction kept the row and revision together.

`progress.cjs` also demonstrated a revision containing three changes. Reading two of them and advancing the cursor to that revision permanently skipped the third.

**Smallest change.** Read the database identity, high revision, retention floor, applicable changes and rows in one short read transaction. Advance only after the whole result has been applied. Subscribe and reconcile the current revision during connection establishment. Treat pipe notifications as hints. Reconcile on reconnect, application resume, phone arrival, detected gaps and a bounded freshness deadline.

Keep complete revisions during pruning. A page boundary must never acknowledge part of a revision.

### 6. The proposed recovery can restore an old writer and an old revision under the current database identity.

**Plan.** `CATALOG.md:39–40,50–55,75–80`.

`VACUUM INTO` copies the application's metadata too. That includes the database's random name, writer token, address and revision.

A backup is taken at revision 1. The live database reaches revision 2. The reader remembers revision 2. The database is restored from revision 1 and receives a different change at revision 2.

The reader sees the same database name and a revision it already acknowledged. It has no reason to obtain the replacement row. The restored writer token can also belong to a process that is no longer the owner.

**Proof.** `writer.cjs` made the copy with `VACUUM INTO`. Both integrity checks passed. The copy retained the old name and writer token. After a different transition to revision 2, the reader's change query returned nothing.

**Smallest change.** Give every restored or rebuilt database a new incarnation before allowing clients to use it. Clear the writer identity, reset the change history consistently and force a full window refresh. Treat a revision that moves backward as a reset too.

Recovery also needs exclusive coordination outside the damaged database. Two processes cannot use a malformed `meta` row to decide which one may replace the file. If another process cannot release its handles, leave that file and its WAL alone. Use a private database until coordinated recovery can finish.

### 7. The writer token protects a transaction, but it does not guarantee that somebody can write.

**Plan.** `CATALOG.md:48–55,73–76,88`.

The conditional takeover works against one healthy database when two contenders compare against the same previous token. There are still four distinct gaps.

1. The reader opens read-only. That connection cannot execute the takeover.
2. A suspended writer with a write transaction open prevents the conditional update itself.
3. A disconnected pipe does not establish that the old program stopped. A loser can repeatedly reclaim against the successor's newer token if both have broken communication.
4. Database ownership does not stop a former writer from publishing late worker results, replacing an external background file, or committing derived helper links.

**Proof.** In `writer.cjs`, a read-only takeover failed with SQLite error 8. A second writable connection could not begin a write while the first held `BEGIN IMMEDIATE`. It returned error 5. After release, the two conditional updates against the same previous token produced exactly one winner.

**Smallest change.** Specify the writer lifecycle completely. A contender needs a writable connection, a fresh token for each acquisition, a working address and a short `BEGIN IMMEDIATE` transaction that verifies the expected database incarnation and previous token.

Losing ownership must cancel or invalidate outstanding work and stop publishing its results. A read-only process must never claim ownership. A blocked database must have an explicit degraded state with retry and stale-data rules. A pipe failure alone should trigger reconciliation before another takeover.

No timeout can make a second SQLite writer commit through a write transaction still held by a suspended process.

### 8. The plan omits the per-reader progress rule already decided for part B.

**Plan.** `DECISION.md:61`, `CATALOG.md:37–44,48–50`.

**Code.** `app/src/main/providers/native-session-titles.cjs:45–55`, `app/src/main/providers/delegations-worker.js:215–246`, `app/src/main/providers/artifacts.js:494–514`.

There is one `reader` column and a collection of provider-specific places in `facts`. The decision calls for a separate version and position for names, background and file mentions.

Suppose two reads begin from byte 100. The slower one reads to 150. The other reads to 210 and commits first. Both belong to the current writer. Checking the writer token allows the late result to replace the newer reading.

There is a second failure if the title reader updates the file's size to 240 while the background reader has reached 90. The file's unchanged size does not mean the background reader has finished.

**Proof.** `progress.cjs` accepted the late update when it checked the writer alone. Checking the starting position and input generation affected zero rows. The same fixture showed a file of size 240 with readers at 240 and 90.

**Smallest change.** Add a progress record keyed by file and reader. Include its explicit reader format, input generation, completed position and the state calculated at that position. Commit each result conditionally against its starting values.

If a reader is deliberately left outside the catalog for the first release, give it its own progress and ownership contract. The catalog's file size must never stand in for that reader's progress.

### 9. Sending changed rows to the current background worker would erase other helpers.

**Plan.** `CATALOG.md:44,48,52,57,91`.

**Code.** `app/src/main/providers/delegations-worker.js:265–274,397–421`, `app/src/main/providers/delegations.js:429–448`, `app/src/main/sidebar-bridge.js:316–353`.

The current worker interprets an incoming `rows` array as the complete replacement inventory. Its save operation removes all entries untouched in that pass. The bridge also replaces the delegation groups with the answer it receives.

Pass A knows parents P and Q. Only P's transcript changes. Send P alone in pass B using the existing interface. Q disappears from the resident inventory and loses its saved position. Its running helpers disappear from the returned groups.

The 48-hour bound in the plan is inaccurate for this worker. Established descendants and persisted links can cause older files to be scanned.

**Smallest change.** For the first release, supply a complete eligible inventory to the existing worker, including the additional linked evidence. If that proves too expensive, introduce a separate incremental protocol with explicit additions, replacements, removals and a way to distinguish a partial pass from a completed inventory.

The reader also needs a way to obtain background results if it truly scans nothing. A transcript-row revision does not carry the current worker's answer.

### 10. The proposed helper cutoff changes a failed worker into a quiet one.

**Plan.** `CATALOG.md:20–22,44,57,113`.

**Code.** `app/src/main/providers/delegations-worker.js:357–394`, `app/src/main/providers/delegations.js:256–269`, `app/test/providers/delegations-lifetime.test.js:18–44`.

A parent is active today. It still contains a dispatch from five days ago. The linked Codex rollout recorded a failed completion five days ago.

The current worker follows the exact link and reads the old evidence. The proposed child-age limit excludes the rollout. The parent still knows it launched a command, but it can no longer see the failure.

**Proof.** `window.cjs` returned `failed` with the old rollout and `quiet` without it. The current lifetime test deliberately places linked evidence outside the discovery window.

**Smallest change.** Limit discovery by age. Resolve established links without an age limit. Follow exact resumed ids, captured thread ids, durable links and native parent links recursively, including descendants whose parent is absent from the window. Detect cycles and avoid reading unrelated historical logs.

### 11. The watcher-driven plan can leave both programs unaware of a writer that never closes its file.

**Plan.** `CATALOG.md:19–20,48,52,64,70–74`.

**Code.** `app/src/main/providers/delegations-worker.js:149–169,184–213`, `app/src/main/sidebar-bridge.js:291–299,318`, `app/src/main/providers/history.js:73–74,114–125`.

Part A retains the question that makes Windows report activity on held-open files. Its background worker also requests another pass while live or unfinished work needs one.

The catalog plan starts its pass with watcher names. If a writer appends without emitting a name, the catalog receives no work. A phone reader that watches nothing cannot rescue it.

There is a timing conflict too. Both current watcher implementations permit a 30-second debounce ceiling. The new data brief allows 15 seconds for the same answer.

**Smallest change.** Give the catalog writer explicit responsibility for checking live, unfinished and resting files. Preserve the measured Windows behavior and feed changes found by those checks back into both the list and the background evidence. Make the deadline consistent with the promised freshness. Retain retry obligations when a stat, read, folder walk or commit fails.

Test the real scheduling path without manually invoking another pass.

### 12. Several answers change without a transcript write.

**Plan.** `CATALOG.md:37–44,48,52,57,62`.

The writer needs an inventory of inputs beyond transcript files.

| Input | What changes without a transcript append | Current code |
|---|---|---|
| Claude home history, `session-env` and `file-history` | The account attributed to a session, including the account used to resume it. | `providers/history-index.js:950–1033` |
| Codex `session_index.jsonl` | A native rename. | `providers/provider-history.js:381–388,787–794` |
| Gemini summaries, WAL, annotations, history and last conversations | Folder, parent and whether a session was typed. | `providers/gemini-store.js:178–238` |
| Current time | The Gemini 20-second grace period expires. Sessions enter or leave the recent window. | `providers/provider-history.js:47–50,711–731` |
| Pins, custom names, generated titles and remembered links | Visibility, writability, labels, parentage and title eligibility. | `sidebar-bridge.js:224–267,301–326,737–770` |
| Pane and process state | A previously machine-made run can become a verified interactive pane. | `sidebar-bridge.js:431–459,898–914` |

**Proof.** `stores.cjs` used the same Gemini transcript with the same modification time at ages one second and 21 seconds. The read-only answer changed from false to true.

**Smallest change.** Write an invalidation table for these inputs. Identify who observes each one, which session ids it affects, how the new version reaches the other program, and when time by itself requires another decision.

Keep `machine` as a file-derived classification hint. Evaluate effective visibility and writability with the shared rule and current outside evidence.

### 13. The import cannot establish everything the new schema claims to know.

**Plan.** `CATALOG.md:37–44,70,84`.

**Code.** `app/src/main/providers/history-index.js:491–508,712–729,742–753`, `app/src/main/providers/provider-history.js:99–107,190–199,469–498`.

I read the existing saved lists at 12:14 UTC on December 26.

| Measurement | Result |
|---|---:|
| Claude file entries | 41,467 |
| Claude entries without an inode | 41,467 |
| Provider facts entries | 12,918 |
| Provider facts entries without an inode | 12,918 |
| Claude modification times with fractional milliseconds | 40,142 |
| Claude saved titles equal to the generated sidecar title | 3,500 |

These are counts from `aggregate.cjs`. The installed files predate the complete part A changeover. They are exactly the kind of input an importer can encounter.

There are three separate problems.

- A missing identity cannot prove an append is on the same file.
- The old Claude cache can contain a generated title already written into the entry. Importing that as the original title defeats the stated separation.
- Provider facts are stored conversation-head facts. They do not contain all the overlays, provider-specific metadata and latest prompts proposed for the catalog.

**Proof.** `stamps.cjs` also produced a saved Claude index whose title was the generated name and whose underlying transcript title was different. Replacing a typed transcript with a machine-made transcript of equal size and time left the warm answer writable and the fresh answer read-only.

The existing performance rule intentionally avoids rereading every file after a restore simply because the file identities changed. Preserve that distinction.

**Smallest change.** Import available facts with their provenance and completeness. Distinguish unverified imported entries from successfully read entries. Verify enough evidence before using an imported entry for a guard or resuming an incremental reader. Keep generated titles as an overlay and preserve the original source title separately.

Replace the unconditional promise that no transcript is reread with a measured import budget and a list of the cases that require verification.

### 14. SQLite can reject the existing timestamp values or throw while reading a real file identity.

**Plan.** `CATALOG.md:35–42`.

**Proof.** `stamps.cjs` obtained an actual scratch-file inode of 15,762,598,715,153,516. Reading it from a SQLite integer column through the default Node statement raised `Value is too large to be represented as a JavaScript number`. Enabling BigInt reads returned the exact identity.

The same script attempted to insert a real fractional `mtimeMs` into an integer column of a strict table. SQLite refused it.

**Smallest change.** Specify the types and conversions now. Keep an exact device and file identity, using a lossless representation across SQLite, Node and worker messages. Preserve the source timestamp precision. An integer display time can be separate from the exact comparison stamp.

Include restored files, different volumes, path aliases and large Windows file ids in the schema tests.

### 15. The proposed startup time does not cover the work that currently holds the window closed.

**Plan.** `CATALOG.md:64,84,99–105`.

**Code.** `app/src/main/index.js:3616–3636`, `app/src/main/sidebar-bridge.js:558–606,791–801`.

The current desktop awaits the sidebar and terminal bridges. The sidebar awaits Claude history, the home map, provider history, delegation scanning and its daemon connection. The scheduled-message service starts before the window is created.

Replacing the first history read with a 70-millisecond query leaves the remaining waits intact. A busy database can consume the proposed five-second wait. A single synchronous `VACUUM INTO`, large import, blocked file stat or compressed rollout can also occupy the catalog thread for longer than a 30-millisecond scheduling slice.

The performance record at `docs/claude/performance.md:27` documents individual Windows filesystem calls lasting up to 18 seconds.

**Smallest change.** Separate the first usable list from reconciliation, migration and background enrichment. Open the window once its initial display contract is met. Keep action readiness distinct. Preserve cached phone data until its replacement is usable.

Run blocking maintenance and unbounded file work away from the connection serving immediate lookups. Yielding between operations cannot interrupt an operation already blocked.

### 16. The page contract can skip sessions, repeat them or give the wrong total.

**Plan.** `CATALOG.md:23,42,61`.

**Code.** `app/src/shared/sub-sessions.cjs:56–75`, `app/src/renderer/orchestration/SubSessions.jsx:20–47`.

Today's search considers seven days by default, any age when requested, and live sessions regardless of age. It matches the title, project and first prompt. It sorts by activity and then session id. It reports a total and labels each group from its parent, even if the parent did not match the query.

Reading 2,000 rows at a time answers none of the pagination questions on its own.

**Proof.** `pages.cjs` read a 100-item page. One insertion before page two repeated an item. One removal skipped the next item. On a synthetic SQLite table with 54,357 rows, the time-only index required a temporary B-tree for the remaining sort term. Adding the stable tie-breaker removed that operation.

A no-match search examined all 50,818 machine-made rows in that fixture. It took 143 milliseconds in that run, with a longest batch of 7.5 milliseconds. That is a small synthetic experiment, not a production latency measurement.

**Smallest change.** Define a stable page cursor including the time, id, query and result version. Restart the page sequence when the result version changes incompatibly. Preserve the existing matching, totals and parent labels. Cancel searches per caller and query generation so that one phone cannot cancel another person's desktop request.

### 17. The recovery promises contradict each other.

**Plan.** `CATALOG.md:29,73–80,84`, `DECISION.md:65–67`.

A daily copy becomes a weekly copy above 1 GB. That changes the worst-case amount of repeated reading from one day to seven days. The decision still requires a daily copy.

The disk-full case also assumes transcripts cannot grow. The transcript roots and catalog cache are independently configurable. They may be on different volumes.

The in-memory fallback at a million rows can put a roughly gigabyte-sized database in each program. The 64 MB page-cache setting does not establish that the whole in-memory database fits within 64 MB.

**Smallest change.** Keep the daily recovery requirement unless a measured replacement is approved. Verify every copy, retain a previous verified generation, and give recovery a time target. Preserve pending input changes across disk-full failures. Use a private durable local database where available before falling back to memory. Test the memory fallback at the projected size.

### 18. The supported runtime and CI matrix do not yet match the catalog requirement.

**Plan.** `CATALOG.md:31,103`.

**Code.** `app/package.json:18`, `app/src/main/providers/gemini-store.js:27–29,94–108`, `.github/workflows/ci.yml:40–57`.

Harbor advertises Node 22.12.0 as its minimum. Its current SQLite reader is optional and handles an unavailable module. The catalog would become a requirement for startup, the phone server and potentially the CLI.

The existing unit workflow runs on Windows with Node 24. It excludes the bin family.

**Smallest change.** Declare the supported SQLite capability and runtime versions for every entry point. Test the minimum supported Node, the packaged Electron worker, the server runtime and the CLI. Add the promised macOS and Linux jobs. An in-memory SQLite fallback cannot help a runtime that lacks SQLite itself.

## 2. Every current reader that can need an older row without knowing its id

The highest-risk omissions are the consumers that discover identity by looking at several rows. Giving them `sessionFacts(id)` does not solve their problem.

All application paths in this section are relative to `C:\dev\.orch\harbor\slot-1\app\src`.

| Reader | What it needs outside the proposed window | Smallest catalog operation |
|---|---|---|
| `main/providers/provider-session-link.js:331–349,567–603` | All competing Codex identities in one home matching a displayed prefix. | Resolve a home-scoped full id or prefix, preserving collisions. |
| `main/providers/provider-session-link.js:655–692` | Candidate sessions for a pane identified by process start, folder and prompt evidence. It currently discovers these from provider files. | Preserve the provider discovery path or offer folder-and-start-range candidates. |
| `main/providers/delegations.js:204–254` | All possible Codex dispatch targets, including older rivals that make a match ambiguous. | Find eligible execution roots by canonical folder, start interval, fork evidence and current claims. |
| `main/providers/delegations-worker.js:362–394` | Children, guardians and descendants of linked roots, with no age limit. | Fetch the linked family in sets by parent and exact identity. |
| `main/index.js:1638–1756` and `main/providers/delegate.js:449–550` | A worker for a batch with no `last_session_id`. It can be found by its declared title, Codex prompt, lane worktree and dispatch time. An unstamped batch can require all ages. | Fetch candidates for all incomplete batches together. Preserve the existing join and tail-read rules. |
| `main/sidebar-bridge.js:571–578` and `main/providers/provider-history.js:744–750,779` | Claude working directories used to reverse Cursor's encoded project directory. An old machine-made Claude session may supply the only spelling. | Resolve Cursor project keys against distinct historical working directories, plus live workspaces. |
| `main/providers/artifacts.js:494–515,543–583` | Codex logs modified in the last **14 days**, including machine-made ones. | Supply a complete file inventory by modification time, with file identity, session id, size and time. |
| `main/providers/artifacts.js:518–574` | Claude transcript files for the same Files window. This reader currently walks the source tree independently. | Supply the complete recent file inventory, preserving the distinction between unavailable and empty. |
| `main/providers/icon-gen.js:112–138,212–239` | Historical Claude session counts and first/last activity for each project. This code directly reads `index.json`. | Return project aggregates using the existing deduplication, labeling and worktree exclusions. |
| `main/providers/team.js:87–125,609` | Recent machine-made runs and their ancestor chain. The visible period is six hours, but an intermediate ancestor can be arbitrarily old. | Fetch recent runs with their ancestry, following the existing six-hop rule. |
| `shared/sub-sessions.cjs:56–75` | Seven days of machine-made sessions by default, all ages on request, including parent labels and total count. | A stable search page with complete matching and grouping information. |
| `main/providers/history-index.js:1126–1139`, `main/providers/title-candidates.js:108–131`, `main/providers/titles.js:218–228` | All title candidates over the requested period, including effective exceptions. The current automatic period is 30 days. | Return eligible ids in order, applying the shared classification before the limit of 400. |
| `main/providers/history-index.js:950–1033` | Account evidence across profile histories and directories. It must discover which session ids moved homes. | Incremental per-home contributions and a way to report every affected id. |
| `C:\dev\.orch\harbor\slot-1\bin\harbor-bin.cjs:1117–1133,1206–1239,1286–1301` | The Claude history picker, project tree, flat history and TSV output. They enumerate historical sessions without an id. | A read-only CLI catalog adapter supporting the existing filters, tree, rebuild request and streamed output. |

### Additional proof of the missing readers

**Orchestration.** `window.cjs` gave an active batch an older worker with the matching title and a failed turn. The normal join returned that session and `failed`. Removing the old row produced no session and `no-signal`.

**Cursor.** `stores.cjs` recovered the correct Cursor folder with the historical working directory present and returned `null` without it. The live aggregate found 97 Cursor entries whose encoded project name had a match in the full Claude directory set but no match in the reduced set used by the experiment. Other remembered metadata or a live workspace could rescue some of those. I have not counted how many would actually lose their folder.

**Files.** `files.cjs` produced a five-day-old Codex artifact. Supplying the complete inventory returned one artifact. Supplying `null`, which means the reader is not ready, preserved it. Supplying an empty but supposedly complete inventory removed it from both the result and the saved cache.

The live provider cache contained 2,615 Codex entries classified as machine-made by the stored lineage evidence and modified between two and fourteen days ago. That is the candidate population the Files reader could miss, not a count of lost artifacts.

**Team.** `window.cjs` shortened a two-link ancestor chain to one when the older intermediate row was excluded.

**Icons.** `stores.cjs` gave the icon planner three older machine-made sessions in an ordinary project. The complete collection produced one project with three sessions. The reduced collection produced no project.

### Readers that already know the id

These still need conversion or a reliable guarantee that the row is resident.

- **Opening and restoring windows.** `renderer/index.jsx:493–542,1756–1761` already asks for missing sub-sessions individually. Preserve that operation and the existing rule that a temporary absence cannot erase a persisted tile.
- **Team declarations and running members.** `main/providers/team.js:549–575` looks up explicit session ids from panes, launches, processes, delegations and `TEAM.json`. A declaration can refer to an old session with no other reason to be held.
- **Files labels.** `main/providers/artifacts.js:733–739` asks for source-session labels after selecting the artifacts. Replace the synchronous per-id calls with one batch lookup.
- **Transcript open, preview and resume.** `main/sidebar-bridge.js:934–971`, `main/providers/transcript.js:3957,4159`, `main/actions/change-plan.js:34` and `bin/harbor-bin.cjs:1239–1269` need provider, path, folder, home and other session facts.
- **Inherited Codex history.** `main/providers/codex-inherited-history.js:51–57` knows the parent id and needs its rollout in the right home.
- **Scheduled messages.** `main/index.js:3597–3602` currently searches the published rail. Holding a row privately does not make it appear in that rail. Look up the scheduled target directly and apply the current send guard.
- **Control intents and actions.** `main/control-intent.js:391–412`, `main/index.js:1155–1160,1231–1249,1327–1328,1388–1438,1502,1612,3429–3430` and `server/compose.js:525–608` include send, resume, takeover, menu, interrupt and terminal paths. A pane-only request needs a verified pane-to-session lookup before asking by id.
- **The background and team workers.** `main/providers/team-worker.js:36–60,110–134` receives tracked files and discovers subordinate agent files under them. It does not need all historical rows. Its independent file-reading positions still matter.

### Readers I would keep on the rail projection

The normal desktop sidebar, Ctrl+K, title bar, attention badges and stage selection consume the effective rail model. I found no reason to load historical hidden machine-made sessions into those consumers.

The phone's normal browser and search also consume the rail projection. `server/phone-rail.js:38–81` and `app/web/src/browse/SessionBrowser.jsx:66–86` support a wider typed-session history and search. They do not currently expose every hidden helper through ordinary search. The separate orchestration RPC does.

`bin/harbor-msg:209–214` needs a live pane for a known id. `bin/harbor-control-mcp.cjs:679–710` starts with live panes and its own attribution records. Neither requires the full historical rail.

## 3. Answers to the five questions

### 1. Is a writer token plus a pipe enough?

**No.** It can protect commits to one healthy database, provided every write checks ownership inside its transaction.

It does not settle bootstrap, lost notifications, a suspended transaction, late external writes, database replacement or two programs attempting repair. The plan needs the ownership and recovery rules in findings 5–8.

The important distinction is between two applications believing they are writers and two applications successfully committing to the same database. The token can prevent the second. The first can still cause duplicate scans and wrong external side effects.

### 2. Does anyone need a machine-made row older than 48 hours without knowing its id?

**Yes.** The Codex prefix resolver, dispatch matcher, orchestration batch join, Cursor folder recovery, Files inventory, project icon planner, machine-made search and CLI history enumeration all do.

The team chart also needs older ancestors, although it can discover their ids by following the links from newer rows.

### 3. Which answers get older if the reader watches nothing?

The user will notice stale pins, names, provider links, account assignments, native renames, helper states, Gemini classification, Files results and eligibility to send.

There is also a presentation problem on the phone. `app/web/src/browse/rows.js:70–92` overlays fresh pushed rows on an older search or wider-history result. An id missing from the push remains in the older slice. Removing a pin or deleting a session does not reliably remove that old result. Give wider slices a revision and invalidate or refresh them on relevant removals.

I would remove duplicate transcript discovery from the reader only after the writer can supply all the evidence the reader needs. Keep local pane ownership, current interactive state and independent user-document changes observable.

### 4. Should steps 3 and 5 wait?

**I would include provider coverage in the first catalog release and defer shared-writer takeover unless the performance measurements require it.**

Step 3 supplies facts and discovery operations that the rest of the design already relies on. Leaving all providers in their old maps means an important part of the memory problem survives, and the guard still needs two kinds of lookup.

I would reuse today's provider parsers and move their inventories and saved facts behind the catalog interface. Rewriting the parsers is unnecessary.

Step 5 introduces a second class of failures involving distributed ownership on one computer. The smaller first implementation is one private local catalog per program, using the same schema, reader and query code. The desktop and phone already have independent observations of pane state.

That costs a second catalog, duplicate discovery and some duplicate reading. It may prevent the combined processor target from being met. Measure it against that target before deciding to defer sharing. If it fails, implement the shared owner before release. Do not quietly relax the processor target.

### 5. Is the proposed helper window enough for Codex?

**No.** Preserve the current distinction between discovering new dispatches and obtaining evidence for established ones.

Discover recent or live parents. Look up their exact children at any age. For approximate matches, retrieve every competing root in the relevant launch interval. Follow native and durable descendant links without an age limit. Fetch old ancestors where needed for the team chart.

This does not require loading every historical Codex session into main.

## 4. What I would leave out of the first release

### Defer the automatic two-way takeover if the measured cost permits it.

This removes the pipe protocol, ownership transfer, split recovery, stale-writer publication and the possibility of two applications repairing one database concurrently.

The loss is duplicated reading and storage, as described above.

### Keep full background answers for now.

The current worker already has a compact result. Reducing what the catalog sends to it is a separate change from reducing what the rail holds.

The loss is some copying of the eligible inventory. The gain is retaining the existing helper and file-position semantics until an incremental protocol has its own proof.

### Keep word matching in JavaScript initially.

There is no demonstrated need to introduce a second search engine or tokenize prompts differently. The measured problem is the amount of unrelated history held in memory.

Use ordered, bounded reads and cancel stale requests. Add another search index only after measuring the slow cases at the target size.

### Do not delete the old lists on a release-number schedule alone.

Keep them through a successful import, restart, comparison, backup verification and rollback rehearsal. Confirm that every direct file reader, including icon generation and the CLI, has changed over first.

The temporary cost is the disk space of the old files. The alternative is losing the inexpensive route back.

### Change the order of the build.

`CATALOG.md:88–93` gives main a reduced window in step 2 and converts its guards and full-history readers in step 4. Those steps cannot independently give the same answers.

I would use this order.

1. Define the catalog identities, guard results, query operations, progress records, revisions and recovery behavior.
2. Build the store and import path. Compare its answers with the full existing implementation.
3. Move the Claude and provider readers behind that interface.
4. Convert the guards and the readers listed in section 2 while the full inventory is still available as a comparison.
5. Reduce main's window and change startup readiness.
6. Measure both programs together. Introduce sharing if required.
7. Retire the old stores after the rollback test.

The stop rule belongs after a usable vertical slice. Comparing an isolated new store with an old application that still performs all the other startup work would not settle whether the catalog is worth building.

## 5. What is missing from acceptance

### Correctness and delivery

- Test a pinned helper, an unpin while a message waits in the queue, a changed pane owner and a delayed link update. Verify that no input reaches a newly read-only session.
- Test a genuinely new conversation with no transcript. Its first message must still work.
- Test an existing old worker during incomplete import, refused file access, refused folder access and database failure. All must produce an unavailable decision.
- Test active and archived copies, packed and unpacked copies, several homes, equal timestamps, identical-sized replacements and a path acquiring a different session id.
- Test an account move with no transcript modification, a native Codex rename, an external pin change and Gemini's grace period expiring while the computer is quiet.
- Test the old dispatch, ambiguous dispatch, ambiguous title prefix, absent parent, deep descendant and older intermediate ancestor fixtures.
- Retain the scheduled-message claim, edit, cancellation and interrupted-delivery tests from part A.

### Changes, ownership and recovery

- Kill the writer after committing and before notifying. Disconnect between the initial snapshot and subscription. Drop the last notification and leave the machine quiet.
- Deliver duplicate and out-of-order notifications. Split a multi-session revision across a page. Prune while a reader catches up. Test exactly at either side of the retained lower bound.
- Suspend a writer before its transaction, inside it and after commit but before publishing. Resume it after takeover and reject its late results everywhere.
- Start without a database, with an empty database, with a partial import and with a damaged database while both programs are open.
- Restore a backup carrying an old token and an already acknowledged revision. Require a new database identity.
- Refuse the catalog disk while permitting the transcript volume to grow. Restore access and verify every intervening change.
- Test a lost watch during the full reconciliation itself. Changes during a walk must be replayed after the walk. An incomplete walk must never authorize deletions.
- Hold a long search open during writes and a checkpoint. Measure WAL growth and confirm that it can shrink again.

### Performance

- Define p50, p95 and p99 for startup, id lookup, file update, search and guard decisions. Measure cold and warm, with both programs running.
- Define where the proposed 64 KB is measured. Database pages, WAL bytes, filesystem reads, worker traffic and JavaScript allocations are different quantities.
- Include a no-match search, a common-word search, a deep page, many tied timestamps, and cancellation while a guard is waiting.
- Time the actual first usable list and first successful guarded action. Include a missing catalog, migration, backup, checkpoint and reconciliation.
- Count queries per operation. A 100-row page must not cause another 100 parent or label queries.
- Test today's size, ten times today's size, the high six-month estimate and at least one million sessions, at normal and twice expected concurrency.
- Compare equal workload windows against the repaired part A. `docs/claude/performance.md:17` records 15.7% of a core in one comparison and 4.2% in a quieter one. They are different baselines.
- Replace the requirement that main hold no more rows after a year than after a week. The plan itself retains every typed session and estimates another 10,000 annually. Measure whether additional **old, unheld machine-made history** increases resident memory, then separately budget typed rows, open windows, pins, names and held jobs.

### Migration and rollback

- Compare the complete effective lists, ordering, homes, helper identities, statuses and guard answers on matched data. The proposed 500 ids are useful supplements. They cannot establish that a rare class of row was never omitted.
- Include every consumer in section 2 in the comparison.
- Run the old and new readers against each other's supported saved formats. Rehearse rollback after the new program has collected additional sessions and after it has made a backup.
- Test the minimum runtime, installed Node, packaged Electron worker, Windows, macOS and Linux. Exercise CLI history and resume as well as the desktop.
- Record the number of files and bytes reread during migration and recovery. Prove that a restore does not force a routine reread of 180 GB.

## 6. Backend-data checklist results

I applied L1, L4 and L25 from `~\.claude\skills\backend-data\references\checklists.md`, with the query and write checks from L2 and L5 where applicable.

| Checklist | Result | What remains |
|---|---|---|
| L1. New store | Incomplete | Add the missing access patterns, per-operation targets and growth estimates. Specify exact keys, types, checks, foreign keys, deletion behavior and the winning-file invariant. Record how the derived rows are rebuilt and reconciled. |
| L4. Derived copy | Incomplete | Give each derived answer its source inputs, format version and invalidation rule. Read revisions and values together. Prove read-your-writes, failed invalidation, concurrent refresh, removal and recovery. |
| L25. SQLite | Incomplete | Set and verify pragmas on every connection. Use short `BEGIN IMMEDIATE` writes. Test writable takeover, checkpoint recovery and WAL growth. Verify backups with `integrity_check`, `foreign_key_check` and consistent row counts. Time an actual restore. |
| L2. Query performance | Unproven | Derive indexes from the full reader inventory. Check query plans, rows examined, page depth, batch latency and statements per request at the target sizes. |
| L5. Background writes | Incomplete | Add per-reader progress, conditional completion, idempotent retries and the missing commit-to-notification recovery behavior. |

The raw transcripts already supply the source record and must remain untouched. Duplicating their entire contents inside the catalog would defeat the purpose of this design. The SQLite-specific playbook rules apply here. PostgreSQL deployment and multi-tenant checks do not apply to this single-user, local derived store.

## 7. Proof scripts

All nine scripts are in `C:\dev\.orch\harbor\scratch\catalog-astra`.

| Script | What it established |
|---|---|
| `guard.cjs` | An absent row permits the current guard, a stale pin changes the answer, and the existing metadata API cannot distinguish a refused stat from absence. |
| `window.cjs` | The window cut loses batch identity, ancestor evidence and failed-worker status, and can manufacture an apparently unique Codex match. |
| `stores.cjs` | Active/archive precedence, Cursor folder recovery, Gemini classification expiry and historical project aggregates depend on more than the proposed window. |
| `files.cjs` | An incomplete Codex inventory removes a five-day-old file from the Files view and saved index. |
| `writer.cjs` | Read-only takeover fails, an open write blocks takeover, one conditional acquisition wins, a split snapshot misses a change, and a backup retains its old identity. |
| `progress.cjs` | A writer token alone accepts stale reader progress, and a revision-only cursor can skip part of a revision. |
| `stamps.cjs` | Real filesystem values expose integer conversion problems, equal-stamp replacements can retain the wrong classification, and the old index can contain generated titles. |
| `pages.cjs` | Offset paging skips and repeats rows. The proposed time-only index needs additional sorting for tied activity times. |
| `aggregate.cjs` | Read-only counts from the existing saved files establish the import and historical-reader populations. |

The catalog itself does not exist yet. The SQLite experiments demonstrate specific failure sequences in the proposed contracts. They do not establish the finished application's performance, cross-platform behavior or recovery time.