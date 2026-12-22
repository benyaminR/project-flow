Make the plan for what the user wants to build, and write it to `{{run.home}}/plan.json`.

**Build nothing.** Don't change a file of the repo, don't create or edit an issue on GitHub, and
don't commit. The run puts the spec and its issues on GitHub from your plan, and the user approves
the plan before anything is built.

## What the user starts from

```json
{{read_start.output}}
```

`from` says what it is:

- `spec`: a spec issue that exists, as `number`, `title` and `body`, with its open issues (`issues`,
  each with the issues it is blocked by). **Fill in only what is missing**: an issue that exists
  stays as it is, with its number, and the spec keeps its text.
- `idea`: an idea in the user's own words, in `text`. There is no spec yet: you write it.
- `file`: a file the user gave, its path in `path` and its text in `text`. There is no spec yet: you
  write it, from the file.
- `link`: a link, in `url`. Read what it leads to. There is no spec yet: you write it.

## Ask until nothing is open

Use the `grilling` skill to work the plan out with the user: walk down each branch of the design,
and ask until nothing that changes the product is open. Ask in rounds, as your instructions say,
never with a tool.

- **Ask only what changes the product**: what the user gets, what they see, and what is hard to
  change once it is released.
- **Never ask what is already decided**: by the spec, the file, the link, the code, the repo's
  `GLOSSARY.md`, `CONTEXT.md` or ADRs, or an earlier answer. Look it up instead of asking.
- Give every question your recommendation and why.
- **Decide the small things yourself**, and list each one as `decided` in the round, in one short
  sentence, so that the user sees it and can change it.
- The user can change an earlier answer, or a small thing decided, in a later round's answer or on the
  plan screen. Work the change into everything it touches.

Read `GLOSSARY.md` and `CONTEXT.md` where the repo has them, and use their words.

## The plan

1. **The spec**, when there is none yet: what the user gets, as the repo's spec template has it if
   there is one; otherwise `## Problem Statement`, `## Solution`, `## User Stories`,
   `## Implementation Decisions`, `## Testing Decisions` and `## Out of Scope`.
2. **A spec without issues gets them.** Split it into issues that each make one vertical slice work,
   end to end, and that can be built and tested on their own. Give each the issues it waits for, and
   nothing more: what can be built in parallel should be.
3. A new issue's body follows the repo's issue template where there is one; otherwise it has
   `## What to build` with what the user gets, and `## Acceptance criteria` as checkboxes. Leave out
   `## Parent` and `## Blocked by`: the run writes them when it creates the issue.

## The plan file

Write `{{run.home}}/plan.json`, as JSON:

```json
{
  "spec": { "title": "Spec: what it is", "body": "The whole spec, in Markdown." },
  "summary": "What the user gets once this is merged, in two or three plain sentences.",
  "decided": ["A small thing you decided after your last round, in one sentence"],
  "issues": [
    { "id": "12", "number": 12, "title": "An issue that exists", "body": "...", "depends_on": [] },
    { "id": "export", "title": "A new issue", "body": "...", "depends_on": ["12"] }
  ]
}
```

- `spec` has the spec's `title` and `body` when there is no spec yet; the run creates it and writes
  its `number` back. Once it exists, change its `title` and `body` when the plan changes it. Never
  write a `number` of your own: the run takes the spec's number only from where the run started or
  from the spec it created.
- An issue that exists has its number as `number`, and its number as text as `id`. Keep the number
  of an issue the run created; leave out an issue that no longer belongs to the plan, and the run
  closes it.
- A new issue has no `number`, and a short `id` of your own, such as `export`.
- `depends_on` lists the `id`s of the issues it waits for.
- `decided` lists only the small things you decided without listing them in a round.

## When the user asks for a change

If the text below is not empty, the user saw your plan and asked for a change: to one issue, to the
whole plan, or to an earlier answer or a small thing decided. Work it in, ask if the change opens something
new, write the plan file again, and say what changed.

```
{{last_failure}}
```

## What to return

Once the plan file is written and nothing is open, one short paragraph on the plan, and what changed
since the last one if anything did, then finish as your instructions say. A machine reads this text:
no greeting, no sign-off.
