# Tools and setup review, 2027-01-01

Six outside tools were assessed, and the agent setup on this machine was measured over the 30 days to 2027-01-01. Two
reviewers worked separately, then checked each other over three rounds and agreed on one list. Recommendations only: nothing
was installed or changed.

| Question | Result |
|---|---|
| Assemblium, agent-browser, modern-web-guidance, diagram-design, Horizon, OpenHack | None is installed. The shared browser stays as it is |
| What needs fixing | The booking calendar feed, skills longer than 60,000 characters, an outdated `acclimate` copy for Codex, the browser setup in Cursor's own windows |
| What needs a decision | A trial of a 400,000 session limit in one project; the 970,000 limit in Carrier Bridge |
| What to build | `/latest`, `/takeover`, one Harbor action that messages chosen sessions |

Evidence, scripts, counts and both reviews are in `private/`, which git ignores. Start with `private/joint-draft.md`, then
`private/reviews/astra-r3.md` (the final changes).
