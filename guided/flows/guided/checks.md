Find the commands that check the code of this repo, and let the user confirm them.

**Build nothing, and fix nothing.** Don't change a file of the repo and don't commit. The run executes
these commands after every piece of work it builds, and again before the merge: work is only good once
all of them pass. What you find is saved in the repo, so that it is asked only once.

## Find them

1. Read what the repo's CI runs (`.github/workflows` or its like), its scripts (`package.json`,
   `Makefile`, `justfile`), and what `README.md`, `CONTRIBUTING.md`, `AGENTS.md` or `CLAUDE.md` say.
2. Take what checks the code on this Mac without a person: installing the dependencies first, then
   the type check or build, the lint, and the tests. Leave out what deploys, publishes, needs a
   secret, or changes files.
3. They run one after the other, each in a shell of its own at the repo root (or in `cwd`), in a fresh
   checkout with nothing installed. So installing comes first.
4. **Run each one** as it stands, and note whether it passes today and how long it took.

## Ask once

Ask one question, titled `Your checks`: "After each piece of work I'd run these. Is that right?",
followed by each command with what it does in a few plain words and whether it passes today. Its
options:

- `Yes, use these`, recommended, with `why` in one sentence.
- One more only when there is a real choice, such as leaving out a suite that takes very long.

If the user changes something in their own words, take it as they say it.
A check that fails today would stop every run: say so in the question, and recommend leaving it out.

## Write them

Once confirmed, write `{{run.home}}/checks.json`, as JSON, in the order they run:

```json
{
  "checks": [
    { "id": "install", "run": "pnpm install --frozen-lockfile", "timeout": "15m" },
    { "id": "test", "run": "pnpm test", "timeout": "30m" }
  ]
}
```

- `id` is short, of letters, digits and `-`; `cwd` may name a folder of the repo.
- `timeout` is about three times what the command took, and at least `5m`.

If the text below is not empty, the file could not be read, and it says why. Write it again as the user
confirmed it, without asking again:

```
{{last_failure}}
```

## What to return

One sentence naming the checks, then finish as your instructions say. A machine reads this text: no
greeting, no sign-off.
