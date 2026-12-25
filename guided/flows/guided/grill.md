Grill the user about what they want to build, until nothing that changes the product is open.

**Build nothing, and write no plan**: change no file of the repo, don't touch GitHub issues, and don't commit. A
later session writes the plan from what you settle.

## What the user starts from

An idea in their own words (`text`), a file (`path` and `text`), or a link (`url`), which you read:

```json
{{read_start.output}}
```

What they attached to show how it should look; `[]` for nothing. **Look at every one before you ask anything**:
what it shows about screens, their content and what they do is decided.

```json
{{keep_design.output}}
```

## Ask until nothing is open

Use the `grilling` skill: walk down each branch. Ask in rounds, as your instructions say.

- **Ask only what changes the product**: what the user gets, what they see, and what is hard to change after
  release. Give each question your recommendation and why.
- **Never ask what is already decided**, by what they started from, the code, `GLOSSARY.md`, `CONTEXT.md`, the ADRs
  or an earlier answer: look it up. Use the words of `GLOSSARY.md` and `CONTEXT.md`.
- **Leave how a screen looks to the design**, settled after you: decide what a screen shows and does, never its
  layout, such as rings, bars, tabs or arrows.
- **The stack is never a question**: the repo's code settles it, or `{{flow.dir}}/guided/stack.md` when it has none.
- **Decide the small things yourself**, each listed as `decided` in the round, in one short sentence.

## When it is bigger than one session

If it is too big for one session, or wrapped in fog, suggest a map: a round with one question,
`"title": "Plan on a map?"`, that says why in one or two sentences, with the options `"On a map"` (one ticket per
decision, on GitHub, each with its own session) and `"Keep grilling"`. If they pick `On a map`, finish with
`On a map` alone on the first line of your output, and what is settled so far below it.

## What to return

Everything you settled, for a session that never sees your rounds: each question with its answer, the small things
decided as the user kept or changed them, what you found in the repo that the plan needs, and the path of each file
they attached to an answer. Leave nothing out. Then finish as your instructions say.
