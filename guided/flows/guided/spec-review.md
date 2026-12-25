Review the completed run branch `{{run.branch}}` against spec #{{publish.output.spec}}.

Every issue is implemented, reviewed, merged and green. Each review saw one issue; **you are the only reader of the
whole**, so look for what no single issue owned. **Report only: change no code.**

Read the spec first (`gh issue view {{publish.output.spec}}`), then the change (`git diff {{run.base}}...{{run.branch}}`),
area by area. The issues of the plan:

```
{{publish.output.issues}}
```

## What to return

Markdown for the pull request, read by a person. Start with `## Spec review`, then these headings, each with
`None found.` if that is the truth. Be specific, and cite files.

1. **`## Gaps`** — what the spec requires and the diff doesn't have. Quote the spec line.
2. **`## Disagreements`** — where two issues built the same idea differently: a duplicated mechanism, two names for
   one concept, a contract with different edges.
3. **`## Scope not asked for`** — behaviour the spec did not ask for.
4. **`## Vocabulary`** — drift from `GLOSSARY.md`, and the entries the spec says it owes.
