# Example: Stone's spec pipeline

[`flows/stone.yaml`](flows/stone.yaml) is project-stone's spec-run pipeline (`.spec-run/profile.mjs`)
as a project-flow flow, **without the design review**. It builds every Unit of a spec issue, then
reviews the whole branch and opens the pull request.

| Step | Node | Where |
| --- | --- | --- |
| Docker is up | `docker` | run worktree |
| The Units of the spec | `discover` → [`scripts/discover.mjs`](scripts/discover.mjs) | run worktree |
| Dependencies, then the full gate | `install`, `baseline` | run worktree |
| For each Unit, 3 at a time | `units` | item worktree |
| ↳ Build it test-first | `implement` ([prompt](flows/prompts/implement.md)), `unit_gate` | |
| ↳ Review and fix it, and keep what it didn't fix | `review` ([prompt](flows/prompts/review.md)), `review_gate`, `keep_review` | run home |
| ↳ Simplify its complexity findings | `complexity` → [`scripts/complexity.mjs`](scripts/complexity.mjs), `simplify` ([prompt](flows/prompts/simplify.md)), `simplify_gate`, `keep_reviewed` | |
| ↳ Merge it, one Unit at a time | `integrate` lock: `merge`, `reinstall`, `full_gate` | run worktree |
| ↳ Close its issue | `close_issue` | |
| Fix the names that break the rules, undone if the full gate is red | `pre_naming`, `naming_fix` ([prompt](flows/prompts/naming-fix.md)), `renamed`, `naming_gate`, `keep_named` | run worktree |
| Reports of the whole branch | `spec_review`, `architecture_review` | run worktree |
| Check every finding: gaps, minor points, not real | `check_findings` ([prompt](flows/prompts/check-findings.md)) | run worktree, `findings.md` in the run home |
| Summary with a sketch, evidence and merge danger, in plain words | `describe` ([prompt](flows/prompts/describe.md)) | run worktree |
| Push, open the PR as a draft or update it, and its first comment | `pr` → [`scripts/open-pr.mjs`](scripts/open-pr.mjs) | run worktree |
| Decide on the gaps, one at a time in the app | `decide` | run home, the PR checklist |
| Make every decision that needs work, in one session, then the full gate | `changes` ([prompt](flows/prompts/changes.md)), `changes_gate` | run worktree |
| Push them, and the PR leaves draft | `push_changes` → [`scripts/push-changes.mjs`](scripts/push-changes.mjs) | run worktree |
| Approve the changes, then Merge: bring in what was pushed to the PR and the latest master, the full gate again, push and `gh pr merge` | `merge_approval` (`pr_merge: full`) | run worktree, GitHub |
| Close the spec and its Units' issues | `close_spec` → [`scripts/close-spec.mjs`](scripts/close-spec.mjs) | GitHub |

A red gate after `implement` sends the Unit back to `implement`, which has 3 runs. A red gate after
`review` sends it back to `review`, which has 2 runs, because the gate was green before the review.
A merge conflict goes to the [`conflict`](flows/prompts/conflict.md) handler; if it can't resolve
it, the Unit fails. A red `reinstall` or `full_gate` after the merge undoes the merge and sends the
Unit back to `implement`, which first catches up with the run branch.

At the end, the names come first: `naming_fix` renames whatever breaks `naming.md` and `GLOSSARY.md`,
without asking, and leaves the names that are hard to change after release (wire names) for the
user. If the session fails or the full gate after it is red, `keep_named` undoes every rename. The
spec and architecture reviews then report on the fixed names, and change no code.

`check_findings` is one session that tries to disprove every finding: the reports, what each Unit's review
chose not to fix (kept in the run home by `keep_review`) and the names left by `naming_fix`. It merges
duplicates and sorts the rest. A **gap** is what a user would notice, what could lose data, leak
something or cost money, what is hard to change after release, or what makes the next change
clearly harder; only `Strong` architecture suggestions can be gaps, three at most, and a finding
the change didn't cause is a minor point. Its output is the gaps as a list of questions, each with
today's diagram, options with their own diagrams (the last is "Leave it as it is"), a
recommendation, an everyday comparison, what was agreed, "fix before merging" or "can wait", and its
evidence. The minor points and the findings that weren't real, with the reason, go to `findings.md`
in the run home. A failed report or a failed `check_findings` does not stop the PR: the PR names
each review that failed to run.

## The pull request

The description is short, for someone who didn't write the code, in the [approved
format](../../prototypes/readable-pr/README.md) (E3, without its questions about effort). From top to
bottom:

1. **Verdict**: whether it can merge, and how many gaps need a decision.
2. **Summary**: one sentence and a small sketch, written by `describe`.
3. **Evidence**: what shows that it works (`describe`), that nobody has seen the app working (this
   flow has no tester), each review that failed to run, and the number of minor points.
4. **To do**, the PR checklist: one unticked checkbox per gap, grouped into "Fix before merging" and
   "Can wait": its number, a title that names the consequence, and one plain sentence.
5. **One folded prompt** to paste into Claude Code. It walks through the gaps one at a time, writes
   each decision under its box, and changes code only after the last decision.
6. **Merge Danger**: whether the merge can be undone, and how much it could affect (`describe`).
7. **Footer**: the spec it closes, and what is in the first comment.

No file names, line numbers or reports are in the description. They are in the **first comment**,
folded: each gap's evidence under the same number, the minor points, the findings that weren't real,
and the full reports. When it is too long for GitHub it continues in a second comment, and a report
too long for one comment by itself is cut between its lines into numbered parts.

Running again updates the open PR and its first comment, and removes a second part it no longer
needs; it adds nothing new. A ticked box is overwritten then, because the PR checklist is never read
back.

## Gaps and changes

The PR opens as a draft, and the run asks for the gaps (`decide`): the app shows them one at a time,
and writes each decision to the PR checklist right away. After "Make these changes", `changes` is one
session that gets every decision that needs work; "Leave it as it is", or a gap skipped, needs none.
Then the full gate, with three tries of the session; if it is still red, the run waits like any stuck
node. When no decision needs work, no session starts and no gate runs.

Once the gate passed, `push_changes` pushes the run branch and takes the PR out of draft, and
`merge_approval` shows each change with its diagram before and after, how it was checked and a link to the code, then
the gaps left as they are and those without a decision. The gaps changed say **Fixed** on the PR.
"This isn't right", a gap decided there or a decision changed there go back to the same session,
without using up its tries, and the gate runs again. Yes ends the run; the merge is yours.

## Use it in project-stone

```
cp -R examples/stone/flows   <project-stone>/.project-flow/flows
cp -R examples/stone/scripts <project-stone>/.project-flow/scripts
cd <project-stone>
project-flow start stone --spec 412 --dry-run
project-flow start stone --spec 412 [--no-pr] [--no-baseline]
```

The scripts need `gh`, signed in to the repo.

## Differences from spec-run

- **No design review**, so no device precheck: `docker info` is the only precheck.
- **Simplify runs once, not twice.** If its gate is red, `keep_reviewed` resets the Unit to the
  reviewed code, which then merges. Simplify never fails a Unit, as in spec-run.
- **A red gate after the review goes back to the review**, not to a new attempt from implement.
- **Names are fixed, not reported.** The naming audit became `naming_fix`, which renames before the
  other final reviews run.
- **Findings are checked before the PR.** The reports no longer go to the PR as they are; `check_findings`
  sorts them into gaps and minor points.
- **The PR is short and readable.** It used to hold every report, tens of thousands of characters
  with naming notes and real defects at the same weight. Now the description is a verdict, a
  summary, evidence, the PR checklist of gaps, a folded prompt and the merge danger; the reports and
  each gap's evidence are in the first comment.
- **The reports run one after the other**, not at the same time: v1 has no top-level `parallel:`.
- **The architecture review writes no HTML report.** Any file an agent leaves in the run worktree
  is committed, so the whole review goes in its answer and in the PR body.
- The agents read the spec themselves (`gh issue view`), because a flow template sees only the
  inputs, the run, the item and the nodes' outputs.
