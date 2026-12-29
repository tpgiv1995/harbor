**Committed `9a5ebd06` on `engine`. Nothing pushed.**

`npm test -- bin` passed **337 tests, zero failures, six skips**. No product code changed, so I did not rerun `providers`.

## 1. Resume failures

The cause was the fixtures. I reproduced all 19 failures before editing.

I then ran the real `claude-sessions` against isolated transcripts, changing their location and cache independently.

| Transcript | Old index | Result |
|---|---|---|
| Outside `projectsDir` | Present | Session not found |
| Outside `projectsDir` | Absent | Session not found |
| Inside `projectsDir/<folder>/` | Present | Reached live-session guard |
| Inside `projectsDir/<folder>/` | Absent | Reached live-session guard |
| Inside, only a last-prompt record | Absent | Working directory unknown |
| Inside through a junction | Absent | Reached live-session guard |

The old reader accepted a cached path before checking the configured store. The catalog deliberately excludes another store’s paths during migration and discovers transcripts inside the configured tree.

A real transcript can physically reside elsewhere through a junction. That case worked. Changing the configured root while retaining an old cache could also leave an outside path behind, but it belongs to the previous store.

I changed only the four named fixtures under `C:\dev\.orch\harbor\slot-1\app\test\bin\`. Each now creates the transcript under the encoded project folder, supplies an opening user record with cwd and timestamp, and starts without `index.json`.

**All 70 assertion lines and the complete launch argument sections are byte-identical to their originals.**

## 2. `--rebuild`

**No active caller remains.** I searched tracked files and the working copy, including scripts, help and documentation. I also ran the CLI help and confirmed the removed option produces the unknown-option error.

Five historical references remain.

| File | Lines | Purpose |
|---|---|---|
| `C:\dev\.orch\harbor\slot-1\docs\VERIFICATION.md` | 80, 110 | Historical behavior and an old argument-parsing defect |
| `C:\dev\.orch\harbor\slot-1\docs\orchestration\2026-12-26-backend\reviews\catalog-code-2-fable.md` | 72 | Records removal |
| `C:\dev\.orch\harbor\slot-1\reference\python-oracles\harbor-index.py` | 11, 395 | Retired Python reference implementation |

None passes the option to `claude-sessions`.

## 3. Day-folder cost

**A folder-only event can cost 300 log stats on a 300-log day.** Unchanged logs retain their cached facts.

I measured the merged provider code with 300 synthetic logs.

| Activity | Log stats |
|---|---:|
| One unexplained day event | 300 |
| Ten writers, same day, folder events only | 300 |
| Ten writers reporting their filenames too | 10 |
| Ten simultaneous listing requests | 300 |
| Ten subsequent requests without changes | 0 |
| Ten separate refreshes with fresh folder events | 3,000 |
| Ten known-session guard lookups | 10 |

The directory map and dirty-file set combine repeated reports. The watch waits five seconds after activity settles, with a 30-second ceiling during continuous writing. Other refresh requests can consume pending events sooner.

There is **no absolute once-per-rail-refresh bound**. I also reproduced 3,000 checks from ten separate unknown-session lookups, each following a fresh folder report. Those lookups can request a listing independently.

The smallest bound I recommend is to let an unknown-session guard search pending folders for its requested ID and stat only matching files, leaving the full missed-append reconciliation for the ordinary refresh. Preserve one trailing pass for events arriving during a listing.

I left that as a proposal.

## 4. Opening an `unread` Cursor or Gemini session

The migration flag is internal. It does not itself disable the composer or display a migration warning.

For an ordinary conversation with a known working folder:

1. The person opens it and types normally.
2. The first guarded action asks that particular transcript immediately. A menu poll may already have done this.
3. Harbor refreshes its facts and checks ownership. It does not wait for the remaining migration.
4. A writable conversation sends normally, resuming first if necessary. A confirmed helper remains read-only.

I exercised the catalog and sidebar bridge with **600 synthetic unread rows**, then checked ten Cursor and ten Gemini sessions.

| Provider | Observed guard time |
|---|---:|
| Cursor | 2.26–4.36 ms |
| Gemini | 2.57–6.99 ms |

All twenty became writable, and the other 580 remained unread.

If the file cannot answer, Harbor retries within its five-second guard budget and can use a verified interactive process as evidence. A process lookup can add up to 1.5 seconds. Without sufficient evidence, the desktop reports:

> failed: Harbor could not read this session just now, so nothing was sent. Try again in a moment

The draft stays. A stopped conversation whose working folder is unknown remains read-only independently of migration.

## Remaining uncertainty

- The timing measurements used small synthetic transcripts. Actual waits on the live store under load remain unmeasured here.
- The folder counts are measured. The frequency of folder-only reports during ten real simultaneous sessions remains unmeasured.
- The six skipped tests concern platform-specific behavior and installed CLI availability in the isolated environment.

The two unrelated paths remain untouched and unstaged. `git diff --check` passed.