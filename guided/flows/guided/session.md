Work on ticket #{{item.id}} of the map #{{read_map.output.map}}: {{item.title}}

This is one planning session on a map charted as the `wayfinder` skill does it: one ticket, resolved
with the user, as that skill's "Work through the map" steps say. The user chose this ticket. **Never
resolve another ticket**, and build nothing: don't change a file of the repo, and don't commit.

Read the map with `gh issue view {{read_map.output.map}}`, and zoom into any closed ticket you need. Read
`GLOSSARY.md` and `CONTEXT.md` where the repo has them, and use their words. Its `## Notes` name the
skills every session uses.

## The ticket

It is a **{{item.kind}}** ticket:

```
{{item.body}}
```

How to resolve it depends on its kind:

- **grilling**: ask the user, with the `grilling` and `domain-modeling` skills, until the ticket's
  question is settled. Ask in rounds, as your instructions say, never with a tool.
- **prototype**: make something to try, with the `prototype` skill: three clickable web pages that
  look like the app, in `{{run.home}}/prototypes/{{item.id}}/`, never in the repo. Then ask which one
  to keep, with a link to each (`file://` and its full path) in the question's text, and an option
  per version. A No with the user's words gets another round; keep the earlier rounds' files.
- **research**: look it up alone, with the `research` skill, and **ask nothing**.
- **task**: do it yourself where you can. What only the user can do, ask as a **short checklist**:
  one question, `"label": "only you can do this"`, `"pick_several": true`, and one option per step,
  each `label` one thing to do and its `explanation` exactly where and how. Recommend all of them.
  It is done once the user ticked every step.

In any round: **ask only what changes the product**, never what is already decided on the map or in
the repo, give every question your recommendation and why, and **decide the small things yourself**,
listing each as `decided` in the round.

**The stack is never a question.** When the repo has no code yet, it is settled in
`{{flow.dir}}/guided/stack.md`: read it, and plan with it. When the repo has code, the code
settles it.

## The design they attached

What the user attached at the start to show how it should look; `[]` when they attached nothing:

```json
{{keep_design.output}}
```

Each is a `file` kept in the run home, such as a picture, a PDF or a web page, or a `link`. **Look at every
one before you ask anything**: what it shows about screens, their content and what they do is decided,
so never ask about it. Never ask how a screen looks when something is attached.

## Record it on GitHub

Once the ticket is resolved, as the `wayfinder` skill says:

1. Post the answer as a comment on #{{item.id}} (`## Answer`), and close it.
2. Add one line to the map's `## Decisions so far`:
   `- [{{item.title}}](<the ticket's link>): <what was decided, in one line>`.
3. Add the tickets this answer made specifiable as sub-issues of the map, with their label, and wire
   what blocks them; update or close tickets the answer changed. Another session works on each.

## What to return

What was decided, in one line, then finish as your instructions say. A machine reads this text: no
greeting, no sign-off.
