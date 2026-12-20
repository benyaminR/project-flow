Simplify the complexity findings in the work on issue #{{item.id}} of spec #{{inputs.spec}}.

The work is committed, reviewed, and its gate is green. The complexity scan then found code in the
files this issue changed. This repository's baseline is zero findings, so **every finding arrived
with this issue**. Your job is the findings and nothing else.

## The findings

Print them with:

```
node .project-flow/scripts/complexity.mjs {{run.branch}} --report
```

The diff under you is `git diff {{run.branch}}...HEAD`.

## What you must not do

- **Do not touch a function the findings do not name.** The rest of the diff was reviewed.
- **Do not change behaviour.** This is a refactor: same inputs, same outputs, same side effects.
- **Do not edit a test to fit your change.** A test that goes red says the refactor is wrong. Fix
  the refactor or revert it.
- **Do not add an abstraction.** No new interface, strategy object, configuration, registry, or
  helper module for one caller. Extracting a well-named function out of a long one is the move.
- Do not rewrite history.

A finding you decide to keep is allowed. Say which one, and why keeping it is better than the change
that would clear it.

## Check yourself

Run the scan again and see the count fall. Then run the checks of the areas you changed (see
`AGENTS.md`). The orchestrator runs the gate after you exit: **if it is red, it throws your whole
change away and merges the reviewed code.** If you cannot make a refactor green, revert that
refactor and keep the finding.

## The issue

### #{{item.id}} — {{item.title}}

{{item.body}}

## What to return

Each finding, and what you did with it: cleared, or kept and why. A machine reads this text.
