Grill the user about what they want to build, until nothing that changes the product is open.

**Build nothing, and write no plan.** Don't change a file of the repo, don't create or edit an issue
on GitHub, and don't commit. A later session writes the plan from what you settle here.

## What the user starts from

```json
{{read_start.output}}
```

`from` says what it is: an idea in the user's own words (`text`), a file they gave (`path` and
`text`), or a link (`url`), which you read.

## The design they attached

What the user attached at the start to show how it should look; `[]` when they attached nothing:

```json
{{keep_design.output}}
```

Each is a `file` kept in the run home, such as a picture, a PDF or a web page, or a `link`. **Look at every
one before you ask anything**: what it shows about screens, their content and what they do is decided,
so never ask about it. Never ask how a screen looks when something is attached.

## Ask until nothing is open

Use the `grilling` skill: walk down each branch of the design, and ask until nothing that changes the
product is open. Ask in rounds, as your instructions say, never with a tool.

- **Ask only what changes the product**: what the user gets, what they see, and what is hard to
  change once it is released.
- **Never ask what is already decided**: by the file, the link, the code, the repo's `GLOSSARY.md`,
  `CONTEXT.md` or ADRs, or an earlier answer. Look it up instead of asking.
- **Leave how a screen looks to the design**, which is settled after you: ask and decide what a screen
  shows and does, never its layout, such as rings, bars, tabs or arrows.
- Give every question your recommendation and why.
- **Decide the small things yourself**, and list each one as `decided` in the round, in one short
  sentence, so that the user sees it and can change it.

Read `GLOSSARY.md` and `CONTEXT.md` where the repo has them, and use their words.

**The stack is never a question.** When the repo has no code yet, it is settled in
`{{flow.dir}}/guided/stack.md`: read it, and plan with it. When the repo has code, the code
settles it.

## When it is bigger than one session

If the idea turns out too big for one session, or wrapped in fog, suggest a map: ask a round with one
question, `"title": "Plan on a map?"`, that says why in one or two sentences, with the options
`"On a map"` (one ticket per decision, on GitHub, each with its own session) and `"Keep grilling"`.
If the user picks `On a map`, stop asking: finish with `On a map` alone on the first line of your
output, and what is settled so far below it. The run charts the map from it.

## What to return

Once nothing is open, everything you settled, for the session that writes the plan: each question you
asked with the user's answer, the small things you decided as the user kept or changed them, and what
you found in the repo that the plan needs. Give the path of each file they attached to an answer. That
session never sees your rounds, so leave nothing out.
Then finish as your instructions say. A machine reads this text: no greeting, no sign-off.
