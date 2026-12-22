Review the completed run branch `{{run.branch}}` against spec #{{publish.output.spec}}.

Every issue of the spec is implemented, reviewed, merged, and green. The full gate passes. You are
the last check before this goes to a human. Read the spec with `gh issue view {{publish.output.spec}}`.

The per-issue reviews each saw one issue's slice. **You are the only reader of the whole thing**, so
look for what no single issue owned:

- A rule in the spec that no issue picked up, and so nobody built.
- Two issues that each satisfied their own issue but disagree with each other — a duplicated
  mechanism, two names for one concept, a contract implemented twice with different edges.
- Scope in the branch that the spec never asked for.
- A vocabulary drift away from `GLOSSARY.md`, which the spec says it owes new entries to.

**Change no code.** This is a report only.

## What to read

The whole change is `git diff {{run.base}}...{{run.branch}}`. It is large — read the spec first,
then work through the diff area by area rather than file by file.

The issues of the plan (`[{"id", "title", "body", "depends_on"}]`):

```
{{publish.output.issues}}
```

## What to return

Markdown, and it goes straight into a pull request body, so write it for the human who opens that
PR. Start with `## Spec review`. Then:

1. **`## Gaps`** — spec requirements you cannot find in the diff. Quote the spec line.
2. **`## Disagreements`** — places two issues built the same idea differently.
3. **`## Scope not asked for`** — behaviour in the diff the spec did not ask for.
4. **`## Vocabulary`** — drift from `GLOSSARY.md`, and the entries the spec says it owes.

Under each heading, write `None found.` if that is the truth. Be specific and cite files.
