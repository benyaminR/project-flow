Make the plan for spec #{{inputs.spec}}: fill in only what is missing, and write it to `{{run.home}}/plan.json`.

**Build nothing.** Don't change a file of the repo, don't create or edit an issue on GitHub, and
don't commit. The user approves the plan first; the run then creates the issues and builds them.

## The spec as it is on GitHub

The spec issue, and the open issues whose `## Parent` names it, each with the issues it is blocked by
(`{"number", "title", "body", "issues": [{"id", "title", "body", "depends_on"}]}`):

```json
{{read_spec.output}}
```

## What to do

1. Read the spec, its issues, and the code the spec is about. Read `GLOSSARY.md` and `CONTEXT.md`
   where the repo has them, and use their words.
2. **Keep what the spec already has.** An issue that exists stays as it is, with its number.
3. **A spec without issues gets them.** Split it into issues that each make one vertical slice
   work, end to end, and that can be built and tested on their own. Give each the issues it waits
   for, and nothing more: what can be built in parallel should be.
4. A new issue's body follows the repo's issue template where there is one; otherwise it has
   `## What to build` with what the user gets, and `## Acceptance criteria` as checkboxes. Leave
   out `## Parent` and `## Blocked by`: the run writes them when it creates the issue.

## The plan file

Write `{{run.home}}/plan.json`, as JSON:

```json
{
  "summary": "What the user gets once this is merged, in two or three plain sentences.",
  "issues": [
    { "id": "12", "number": 12, "title": "An issue that exists", "body": "...", "depends_on": [] },
    { "id": "export", "title": "A new issue", "body": "...", "depends_on": ["12"] }
  ]
}
```

- An issue that exists has its number as `number`, and its number as text as `id`.
- A new issue has no `number`, and a short `id` of your own, such as `export`.
- `depends_on` lists the `id`s of the issues it waits for.

## When the user asks for a change

If the text below is not empty, the user saw your plan and asked for a change, to one issue or to
the whole plan. Work it in, write the plan file again, and say what changed.

```
{{last_failure}}
```

## What to return

One short paragraph on the plan, and what changed since the last one if anything did. A machine
reads this text: no greeting, no sign-off.
