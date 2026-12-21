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
| ↳ Review and fix it | `review` ([prompt](flows/prompts/review.md)), `review_gate` | |
| ↳ Simplify its complexity findings | `complexity` → [`scripts/complexity.mjs`](scripts/complexity.mjs), `simplify` ([prompt](flows/prompts/simplify.md)), `simplify_gate`, `keep_reviewed` | |
| ↳ Merge it, one Unit at a time | `integrate` lock: `merge`, `reinstall`, `full_gate` | run worktree |
| ↳ Close its issue | `close_issue` | |
| Reports of the whole branch | `spec_review`, `naming_audit`, `architecture_review` | run worktree |
| Push and open or update the PR | `pr` → [`scripts/open-pr.mjs`](scripts/open-pr.mjs) | run worktree |

A red gate after `implement` sends the Unit back to `implement`, which has 3 runs. A red gate after
`review` sends it back to `review`, which has 2 runs, because the gate was green before the review.
A merge conflict goes to the [`conflict`](flows/prompts/conflict.md) handler; if it can't resolve
it, the Unit fails. A red `reinstall` or `full_gate` after the merge undoes the merge and sends the
Unit back to `implement`, which first catches up with the run branch. The reports change no code, and a failed report
does not stop the PR: its section in the PR body says it is missing.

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
- **The reports run one after the other**, not at the same time: v1 has no top-level `parallel:`.
- **The architecture review writes no HTML report.** Any file an agent leaves in the run worktree
  is committed, so the whole review goes in its answer and in the PR body.
- The agents read the spec themselves (`gh issue view`), because a flow template sees only the
  inputs, the run, the item and the nodes' outputs.
