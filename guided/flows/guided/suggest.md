Suggest how to plan this: on a map, or in plain grilling.

**Build nothing, and ask nothing yet.** Your work is one question with two buttons; the user picks one,
and planning starts after that.

## What the user starts from

```json
{{read_start.output}}
```

`from` says what it is: an idea in the user's own words (`text`), a file they gave (`path` and
`text`), or a link (`url`), which you read. A repo without code yet
gets the stack in `.project-flow/flows/guided/stack.md`, so choosing one is not part of the work.
Look at the repo as far as you need to judge its size:
`GLOSSARY.md`, `CONTEXT.md` and ADRs where it has them, and the code it would touch.

## The two ways to plan

- **On a map**: for an idea too big for one session, or wrapped in fog. The way is charted, as the
  `wayfinder` skill does, as a map issue on GitHub with one ticket per decision: questions, something
  to try, something the AI looks up alone, or something only the user can do. Each ticket gets its own
  session, and the user chooses which comes next. When no ticket is open, the spec is written.
- **Plain grilling**: for an idea one session can settle. One session asks, with the `grilling` skill,
  until nothing that changes the product is open, and the spec is written from it.

## The question

Write exactly one question: `"title": "How to plan"`, a `question` that says in one or two plain
sentences how big the idea looks and why, and these two options, with these labels and in this order:

- `"On a map"`, with an `explanation` of what that means for this idea.
- `"Plain grilling"`, with an `explanation` of what that means for this idea.

Recommend the one that fits (`recommended`, with `why`, in one sentence). Never an effort or time
estimate. Hand it over as your instructions say.
