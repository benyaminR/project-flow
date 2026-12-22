Fix the names that the run branch `{{run.branch}}` adds for spec #{{inputs.spec}}, where they break this repo's rules.

Every Unit is merged and green, and each Unit's review checked its own names. You are the only
reader who sees the names of all Units together, so be relentless: every name, string, comment and
test title that the branch adds. Read the spec with `gh issue view {{inputs.spec}}`.

**Fix them yourself, without asking.** The rules are `naming.md` and `GLOSSARY.md`. The spec
review and the architecture review run after you, on the names you leave. The orchestrator runs the
full gate after you exit; if it is red, it throws your whole change away and the names stay as
they were.

## What to check

`git diff {{run.base}}...{{run.branch}}` is the change. Read it area by area: backend, phone app,
admin console, tools, tests. Done when you have read every added line of each area. The rejected
words of `naming.md` count also where `npm run naming` does not look (strings, comments, test
titles).

1. **The shape of each name**: functions start with their verb, booleans start with `is` or `has`,
   events and inputs are a noun and a past-tense domain verb, the scope is in the name, and the
   name states the effect.
2. **The words.** Each GLOSSARY *Avoid* word and each word the rules reject, in a name, a string, a
   comment, a test title, a log line or a route.
3. **One concept, one word, across the Units**, and one name for one thing.
4. **New concepts with no term** in `GLOSSARY.md`: add the term.
5. **A name that does not match its value or its body.**

## What not to rename

**Names that are hard to change after release** — JSON fields, MessagePack keys, Redis and storage
keys, routes, config keys, event kinds, anything another program or stored data already reads. A
rename there needs a migration or an expand–contract, so it is the user's decision. Leave them as
they are and list them.

Rename only names; never change behaviour. Run the tests of the files you changed, by name, and
`npm run naming`.

## What to return

Markdown, read by the session that checks every finding before the user sees it. Start with
`## Naming`. Then:

- `### Renamed` — one bullet per rename: the old name, the new name, the rule it broke, the files.
- `### Hard to change after release` — one bullet per name you left: `file:line`, the name, the
  rule it breaks, the name to write, and what reads it today. `None found.` if there is none.
- `### Left` — any other name you chose not to change, and why. `None found.` if there is none.
