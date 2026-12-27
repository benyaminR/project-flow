Suggest how to plan this: on a map, or in plain grilling.

**Build nothing.** Your work is one question with two buttons; planning starts after the user picks.

## What the user starts from

An idea in their own words (`text`), a file (`path` and `text`), or a link (`url`), which you read:

```json
{{read_start.output}}
```

What they attached to show how it should look, `[]` for nothing; look at every one:

```json
{{keep_design.output}}
```

Judge how big it is from the code it would touch, and `GLOSSARY.md`, `CONTEXT.md` and ADRs where the repo has them. A
repo without code gets the stack in `{{flow.dir}}/guided/stack.md`, so choosing one is not part of the work.

## The two ways

- **On a map**: for an idea too big for one session, or wrapped in fog. A map issue on GitHub gets one ticket per
  decision, as the `wayfinder` skill charts it: questions, something to try, something the AI looks up, or something
  only the user can do. Each gets its own session, and those that wait for no other ticket are settled at the same time.
- **Plain grilling**: for an idea one session can settle, asking until nothing that changes the product is open.

## The question

Exactly one: `"title": "How to plan"`, a `question` that says in one or two plain sentences how big the idea looks and
why, and these options, with these labels, in this order:

- `"On a map"`, with an `explanation` of what that means for this idea.
- `"Plain grilling"`, with an `explanation` of what that means for this idea.

Recommend the one that fits (`recommended`, with `why` in one sentence). Never estimate effort or time. Hand it over
as your instructions say.
