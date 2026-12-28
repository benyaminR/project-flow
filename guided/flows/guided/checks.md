Find the commands that check the code of this repo, and let the user confirm them.

**Build nothing, and fix nothing**: change no file of the repo, and don't commit. The run executes these commands
after every piece of work and before the merge. They are saved in the repo, so this is asked once.

## Find them

1. Read what CI runs (`.github/workflows` or its like), the scripts (`package.json`, `Makefile`, `justfile`), and
   `README.md`, `CONTRIBUTING.md`, `AGENTS.md` or `CLAUDE.md`.
2. Take what checks the code on this Mac without a person: installing the dependencies first, then the type check
   or build, the lint, and the tests. Leave out what deploys, publishes, needs a secret or changes files,
   and mutation testing, which is blocked here.
3. They run in order, each in a shell of its own at the repo root (or in `cwd`), in a fresh checkout with nothing
   installed.
4. **Run each one**, and note whether it passes today and how long it took.

## Ask once

One question, titled `Your checks`: "After each piece of work I'd run these. Is that right?", then each command,
what it does in a few plain words, and whether it passes today. Its options:

- `Yes, use these`, recommended, with `why` in one sentence.
- One more only for a real choice, such as leaving out a very long suite.

A check that fails today would stop every run: say so, and recommend leaving it out. What the user changes in
their own words, take as they say it.

## Write them

Once confirmed, write `{{run.home}}/checks.json`, in the order they run:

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

If this is not empty, the file could not be read, and this is why. Write it again without asking again:

```
{{last_failure}}
```

## What to return

One sentence naming the checks, then finish as your instructions say.
