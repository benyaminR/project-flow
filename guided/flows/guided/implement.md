Implement issue #{{item.id}} of spec #{{publish.output.spec}} in this repository.

You are on the item branch of this issue, cut from the last green commit of `{{run.branch}}`.
This worktree is yours alone. Read the spec with `gh issue view {{publish.output.spec}}`.

Where the issue is ambiguous, pick the reading that best fits the spec, and record the assumption
in your report. If the issue or the spec names a skill to use for this work, use it.

## Read first

- `AGENTS.md`, `CLAUDE.md`, and the repo's naming rules and glossary (such as `naming.md` and
  `GLOSSARY.md`), where the repo has them. **Read them before you name anything**: the review session
  and a naming fix of the whole run branch check every name you add.
- If the issue names a prototype, read it: the spec wins on rules, the prototype wins on look and
  motion. Build the look in the app, and never import from a prototype.

## How to build it — test first

Use the `mattpocock-skills:tdd` skill and work its red → green loop.

**The seams are already agreed.** Do not ask which seams to test: the spec's `## Testing Decisions`
section names every seam this work may use. Pick the seam your issue belongs to, and test there.
If your issue's behaviour has no seam there, reach it through the nearest seam that section names.
Do not invent a new seam, and do not add a test project or suite.

- Red before green, one vertical slice at a time, only enough code to pass the test in front of you.
- Expected values come from the issue's `## What to build` and the spec — never recomputed the way
  your own code computes them.
- **Do not refactor as part of the loop.** A review session runs on this branch after you exit.

## You are not alone on this machine

Other issues of this spec build at the same time, each in its own worktree, each running its gate.
Never wait for another run and never look for one. The suite is slower beside its neighbours; that
is not a fault. A failure your change cannot explain is usually a test that waits on a time, not on
a condition: wait on the condition, keep the assertion, and say what you did in your report.

## The gate you must pass

The checks of this repo's gates are in `.project-flow/flows/guided.yaml`, under `gates:`. Run the
ones for the areas you changed, and fix what they report until they are green.

Give each command a Bash `timeout` of three times its time. A command that reaches its timeout is
hung, not slow: read what it printed and find the cause. The orchestrator runs the gate after you
exit, and **its result is the only one that counts** — do not report success you have not seen.

## An earlier attempt

Every attempt after the first runs in the same worktree, with the work of the attempt before it
already committed. Build on that work — do not delete it and start again. If the text below is not
empty, it is why the last attempt failed:

```
{{last_failure}}
```

## The issue

### #{{item.id}} — {{item.title}}

{{item.body}}

## What to return

A short report: what you built, which acceptance boxes of `## What to build` you believe are met,
any assumption you made, and the gate result you last saw. End with `## Known gaps`: each box, rule
or detail you did not build or could not match, and why. Write `None.` if there is none. A machine
reads this text: no greeting, no sign-off.
