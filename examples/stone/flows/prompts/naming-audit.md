Do a hard naming audit of the run branch `{{run.branch}}`, spec #{{inputs.spec}}.

Every Unit is merged and green, and each Unit's review checked its own names. You are the only
reader who sees the names of all Units together, so the audit is relentless: every name, string,
comment and test title that the branch adds. Read the spec with `gh issue view {{inputs.spec}}`.

**Change no code.** This is a report only. The rules are `naming.md` and `GLOSSARY.md`.

## What to audit

`git diff {{run.base}}...{{run.branch}}` is the change. Read it area by area: backend, phone app,
admin console, tools, tests. Done when you have read every added line of each area. The rejected
words of `naming.md` count also where `npm run naming` does not look (strings, comments, test
titles). MessagePack keys and Redis keys are wire names.

1. **The shape of each name**: functions start with their verb, booleans start with `is` or `has`,
   events and inputs are a noun and a past-tense domain verb, the scope is in the name, and the
   name states the effect.
2. **The words.** Each GLOSSARY *Avoid* word and each word the rules reject, in a name, a string, a
   comment, a test title, a log line or a route.
3. **One concept, one word, across the Units**, and one name for one thing.
4. **New concepts with no term** in `GLOSSARY.md`.
5. **A name that does not match its value or its body.**

Keep the **wire names** (JSON fields, storage keys, routes, config keys, event kinds) in the report,
but mark each one: a rename there needs a migration or an expand–contract.

## What to return

Markdown, for the pull request body. Start with `## Naming audit`. Then two lists, each with one
bullet for each finding, or `None found.`:

- `### Must fix` — a break of a rule above.
- `### Should fix` — a name that is correct but unclear.

Each bullet: `file:line`, the name, the rule it breaks, the name to write, and `(wire)` for a wire
name. Group the bullets that are one rename across files.
