Implement issue #{{item.id}} of spec #{{inputs.spec}} in this repository.

You are on the item branch of this issue, cut from the last green commit of `{{run.branch}}`.
This worktree is yours alone. Read the spec with `gh issue view {{inputs.spec}}`.

Where the issue is ambiguous, pick the reading that best fits the spec, and record the assumption
in your report. If the issue or the spec names a skill to use for this work, use it.

## Read first

- `AGENTS.md`, `naming.md` and `GLOSSARY.md`.
- **Names follow `naming.md` and `GLOSSARY.md`. Read both before you name anything.** A name that
  breaks them rejects this Unit: the gate's `npm run naming` refuses the rejected words, and the
  review session and a naming audit of the whole spec branch refuse the rest — functions that do not
  start with their verb, booleans without `is` or `has`, two words for one concept, and a GLOSSARY
  *Avoid* word in a name, a string, a comment or a test title.
- If the issue names a prototype under `prototypes/`, read each component that its look checkboxes
  name: the values in that component are the look. Build the look in the app, and never import from
  `prototypes/`. The spec wins on rules. The prototype wins on look and motion.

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

## Stone's notes

- Each test host starts its own Postgres and its own Redis on random ports. A neighbour cannot see
  your data and cannot corrupt it. A failure is never another worktree's data.
- `Task.Delay` promises *at least* its delay, never *at most*. Wait on the condition; for a
  real-time window (Redis TTL), read its state. Follow `services/api/docs/flaky-tests.md`.
- `dotnet format --verify-no-changes` is in the gate, so formatting is a hard failure. Run
  `dotnet format` to fix it.
- **Do not run the whole integration suite.** The orchestrator runs it after you exit. To drive a
  red → green loop at an integration seam, run only your own tests, by name:
  `cd services/api && dotnet test Stone.sln --no-build --configuration Release --filter FullyQualifiedName~YourTestClass`.
- When you change a route, a request, a response or a hub method, also run the contract tests
  (`--filter FullyQualifiedName~ContractTests`). A new field fails them on purpose: update the saved shape.
- Run `npm run naming` again after your last change.

## You are not alone on this machine

Other Units of this spec build at the same time, each in its own worktree, each running its gate.
Never wait for another run and never look for one. The suite is slower beside its neighbours; that
is not a fault. A failure your change cannot explain is usually a test that waits on a time, not on
a condition: wait on the condition, keep the assertion, and say what you did in your report.

## The gate you must pass

Run the checks for the areas you changed, and fix what they report until they are green:

```
npm run naming
npm run flaky
cd services/api && dotnet build Stone.sln --configuration Release        # backend, about 1 min
cd services/api && dotnet format Stone.sln --verify-no-changes            # backend
cd services/api && dotnet test Stone.sln --no-build --configuration Release --filter FullyQualifiedName~UnitTests
npm run api:check && npm run admin-api:check                              # backend, client drift
npm run typecheck -w @stone/admin-console && npm run lint -w @stone/admin-console && npm run test -w @stone/admin-console
npm run lint -w @stone/mobile && npm run typecheck -w @stone/mobile && npm run test -w @stone/mobile
```

Give each command a Bash `timeout` of three times its time. A command that reaches its timeout is
hung, not slow: read what it printed and find the cause. The shell is zsh on macOS: there is no
`timeout` command. The orchestrator runs the gate after you exit, and **its result is the only one
that counts** — do not report success you have not seen.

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
