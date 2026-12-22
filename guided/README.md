# The guided flow

[`flows/guided.yaml`](flows/guided.yaml) takes a spec issue to a merged pull request in one run, and
stops only where you have to decide something. project-flow ships it; the start screen offers it
first.

The first time you start it in a repo, the app copies `flows/` into the repo's `.project-flow/flows/`
and `scripts/` into `.project-flow/scripts/`, and starts nothing: **fill in the gates** at the top of
`.project-flow/flows/guided.yaml` with your repo's checks, commit the copy, and start again. Until
they are filled in, the run stops at its first gate and says so.

| Step | Nodes |
| --- | --- |
| The spec and its open issues, from GitHub | `read_spec` → [`read-spec.mjs`](scripts/guided/read-spec.mjs) |
| Fill in what is missing: a spec without issues gets them, with their dependencies. Builds nothing | `plan` ([prompt](flows/guided/plan.md)), writes `plan.json` in the run home |
| The plan screen: approve and start, approve and start later, or ask for a change | `approve_plan` (`kind: plan`), `is_started_later`, `start_build` |
| Create the new issues, each with `## Parent` and `## Blocked by` | `issues` → [`create-issues.mjs`](scripts/guided/create-issues.mjs) |
| Bring in the latest main, and run the gates before the first issue | `latest_main`, `baseline` |
| Each issue: implement test-first, gate, review, gate, merge one at a time, full gate | `build` |
| A wrong plan found while an issue is built: its agent asks, and the answer corrects the spec and its issues | `implement` (`can_ask`), `correct_plan` → [`correct-plan.mjs`](scripts/guided/correct-plan.mjs) |
| Fix the names, then the spec and architecture reviews, then check every finding | `naming_fix` … `check_findings`, `describe` |
| The draft PR, the gaps one at a time, the changes, and Merge | `pr`, `decide`, `changes`, `push_changes`, `merge_approval` |
| Close the spec and its issues | `close_spec` |

Nothing is built before the plan is approved.

When an issue's agent finds during the build that the plan can't work as written, it asks you why
instead of getting stuck; it never asks about ordinary choices. Your answer goes back to it, and it
writes a plan correction and applies it at once with `correct-plan.mjs` (`correct_plan` applies
what is left after it): the spec and the issues not yet built
get the new text, and the build's list, read again after each issue, builds them from it. An issue
already merged is never rewound: it gets a new issue, which the build picks up. Issues that don't
need your answer go on while the question is open. A change asked for at the plan goes back to the same
planning session, and the plan is shown again.
