Chart the map for what the user wants to build, as the `wayfinder` skill charts one.

**Build nothing.** Don't change a file of the repo, and don't commit. You put the map and its tickets
on GitHub; later sessions work through them, one ticket each, and the spec is written once no ticket
is open.

## What the user starts from

```json
{{read_start.output}}
```

`from` says what it is: an idea in the user's own words (`text`), a file they gave (`path` and
`text`), or a link (`url`), which you read. What a grilling session settled before it suggested the
map, when there was one; empty otherwise:

```
{{grill.output}}
```

## The design they attached

What the user attached at the start to show how it should look; `[]` when they attached nothing:

```json
{{keep_design.output}}
```

Each is a `file` kept in the run home, such as a picture, a PDF or a web page, or a `link`. **Look at every
one before you ask anything**: what it shows about screens, their content and what they do is decided,
so never ask about it. Never ask how a screen looks when something is attached.

## Chart it

**The stack is never a question.** When the repo has no code yet, it is settled in
`{{flow.dir}}/guided/stack.md`: read it, and plan with it. When the repo has code, the code
settles it.
So no ticket decides it either.

Follow the "Chart the map" steps of the `wayfinder` skill, on this repo's GitHub issues:

1. **Name the destination** with the user: a spec for what they want to build. Use the `grilling`
   skill, and ask in rounds, as your instructions say, never with a tool. Ask only what changes the
   product, never what is already decided, and give every question your recommendation and why.
2. **Map the frontier**, breadth-first: the open decisions, and the first steps takeable now.
3. **Create the map**: one issue labelled `wayfinder:map`, with `## Destination`, `## Notes`, an
   empty `## Decisions so far`, `## Not yet specified` and `## Out of scope`.
4. **Create the tickets** you can specify now as sub-issues of the map
   (`gh api repos/{owner}/{repo}/issues/<map>/sub_issues -f sub_issue_id=<the ticket's id>`), each
   with `## Question` and one label: `wayfinder:grilling` (questions for the user),
   `wayfinder:prototype` (something to try), `wayfinder:research` (something the AI looks up alone)
   or `wayfinder:task` (something that has to be done first, such as something only the user can do).
   Then wire what blocks what with GitHub's own blocking
   (`gh api repos/{owner}/{repo}/issues/<ticket>/dependencies/blocked_by -f issue_id=<the blocker's id>`).
5. **Resolve nothing.** Each ticket gets its own session later.

Create the labels if the repo doesn't have them. Then write `{{run.home}}/map.json`, as JSON:
`{"map": <the map's issue number>}`.

## What to return

One short paragraph on the map: its destination and its tickets, by name. Then finish as your
instructions say. A machine reads this text: no greeting, no sign-off.
