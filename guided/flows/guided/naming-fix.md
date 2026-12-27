Fix the names that the run branch `{{run.branch}}` adds for spec #{{publish.output.spec}}, where they break this repo's rules.

Each issue's review checked its own names; you are the only one who sees those of all issues together. **Fix them
yourself, without asking.** The rules are the repo's naming rules and glossary (such as `naming.md` and
`GLOSSARY.md`), and those below. If the gate after you is red, your whole change is thrown away.

## What to check

Read every added line of `git diff {{run.base}}...{{run.branch}}`, area by area, strings, comments, test titles, log
lines and routes too. Read the spec with `gh issue view {{publish.output.spec}}`.

1. **The shape**: functions start with their verb, booleans with `is` or `has`; events and inputs are a noun and a
   past-tense domain verb; the name states its scope and its effect.
2. **The words**: no GLOSSARY *Avoid* word, and none the rules reject.
3. **One concept, one word, across the issues**, and one name for one thing.
4. **A name that does not match its value or its body.**
5. **A new concept without a term** in `GLOSSARY.md`: add the term.

**Leave names that are hard to change after release**, and list them: JSON fields, storage and config keys, routes,
event kinds, anything another program or stored data already reads. That is the user's decision.

Rename only; never change behaviour. Run the test files for what you renamed. The flow runs the full suite
afterwards, and it's blocked here.

## What to return

Markdown, for the session that checks every finding, starting with `## Naming`. Then, with `None found.` where there
is none:

- `### Renamed` — per rename: the old name, the new one, the rule it broke, the files.
- `### Hard to change after release` — per name: `file:line`, the name, the rule it breaks, the name to write, and
  what reads it today.
- `### Left` — any other name you chose not to change, and why.
