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
- If the plan changes a screen, its design is listed in `{{run.home}}/design.json`, each screen with
  the page that shows it (`file`), kept in the run home. Build the screens your issue touches to look
  like it: the design wins on look, the spec on rules. Never copy a design into the repo. A screen
  whose `file` is `null` is yours to design, in the look of the app today.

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

## When the plan can't work as written

You may ask the user, but only when the plan can't work as written: the spec or an issue asks for
something that can't be built, contradicts itself, or would break what an earlier issue built. Say
why in the question, plainly, with what you found, and offer the ways forward you see. **Never ask
about ordinary choices**: where the issue is only ambiguous, decide, and record the assumption.

The answer comes back as your next message, and corrects the plan. Before you build on, write what
changed to `{{run.home}}/plan-corrections/{{item.id}}.json`, as JSON:

```json
{
  "why": "One sentence: what was wrong with the plan, and what the user decided.",
  "spec": "The spec's whole new body, if the spec changes; leave it out otherwise.",
  "issues": [
    { "number": 12, "title": "Its title, or a new one", "body": "The issue's whole new body." }
  ]
}
```

- List every issue of the spec the answer changes, this one too, with its whole new body. Leave
  out `## Parent` and `## Blocked by`: the run keeps them.
- An issue already merged into `{{run.branch}}` is never rewound, and no issue is added during the
  build: leave it out of the list. If its work has to change, make that change as part of your issue,
  and say so in your issue's new body.
- If the answer changes nothing, write no file.

Then apply it at once, so that the issues that start while you build already get the new text:

```sh
node "{{flow.dir}}/../scripts/guided/correct-plan.mjs" {{publish.output.spec}} "{{run.home}}/plan.json" "{{run.home}}/plan-corrections/{{item.id}}.json" "{{run.home}}/built"
```

It updates the spec and its issues on GitHub, and the plan. Don't edit them yourself any other way.
If it fails, say so in your report and build on: the run applies the file again after you.

## You are not alone on this machine

Other issues of this spec build at the same time, each in its own worktree, each running its gate.
Never wait for another run and never look for one. The suite is slower beside its neighbours; that
is not a fault. A failure your change cannot explain is usually a test that waits on a time, not on
a condition: wait on the condition, keep the assertion, and say what you did in your report.

## The gate you must pass

The checks of this repo's gate are in `.project-flow/checks.json`; a repo without that file has these two:
`npm ci` and `npm run gate`. Run the
ones for the areas you changed, and fix what they report until they are green. Your tests have to be
among what they run. **Never take a check out, or make one weaker, to get a gate green**: not in that
file, and not in what its commands run, such as the scripts of `package.json`.

If the repo has no code yet, your issue is the skeleton: build it as
`{{flow.dir}}/guided/stack.md` says, so that the gates work from here on.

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

This is the issue as the plan was approved. Read it with `gh issue view {{item.id}}` too: where its text
there differs, the plan was corrected during the build, and the text on GitHub counts.

## What to return

A short report: what you built, which acceptance boxes of `## What to build` you believe are met,
any assumption you made, and the gate result you last saw. End with `## Known gaps`: each box, rule
or detail you did not build or could not match, and why. Write `None.` if there is none. A machine
reads this text: no greeting, no sign-off.
