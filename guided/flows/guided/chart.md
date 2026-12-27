Chart the map for what the user wants to build, as the `wayfinder` skill charts one.

**Build nothing**: change no file of the repo, and don't commit. You put the map and its tickets on GitHub; later
sessions settle one ticket each, and the spec is written once none is open.

## What the user starts from

An idea in their own words (`text`), a file (`path` and `text`), or a link (`url`), which you read:

```json
{{read_start.output}}
```

What a grilling session settled before it suggested the map; empty when there was none:

```
{{grill.output}}
```

What they attached to show how it should look; `[]` for nothing. **Look at every one before you ask anything**:
what it shows is decided, but only for the screens it shows. How the other screens look is settled after the map.

```json
{{keep_design.output}}
```

## Chart it

**The stack is never a question, nor a ticket**: the repo's code settles it, or `{{flow.dir}}/guided/stack.md`
when it has none yet.

Follow the "Chart the map" steps of the `wayfinder` skill, on this repo's GitHub issues:

1. **Name the destination** with the user: a spec for what they want to build. Use the `grilling` skill, and ask
   in rounds, as your instructions say. Ask only what changes the product and isn't decided yet, each question
   with your recommendation and why.
2. **Map the frontier**, breadth-first: the open decisions, and the first steps takeable now.
3. **Create the map**: one issue labelled `wayfinder:map`, with `## Destination`, `## Notes`, an empty
   `## Decisions so far`, `## Not yet specified` and `## Out of scope`. The `## Notes` name the skills the sessions
   use, and for `wayfinder:prototype` tickets which one: about how a screen looks or feels,
   `{{flow.dir}}/../skills/prototype-in-app/SKILL.md`, by this full path; about anything else, `prototype`.
4. **Create the tickets** you can specify now as sub-issues of the map
   (`gh api repos/{owner}/{repo}/issues/<map>/sub_issues -F sub_issue_id=<the ticket's id>`), each with
   `## Question` and one label: `wayfinder:grilling` (questions for the user), `wayfinder:prototype` (something to
   try), `wayfinder:research` (the AI looks it up alone) or `wayfinder:task` (something to do first, such as what
   only the user can do). Wire what blocks what with GitHub's own blocking
   (`gh api repos/{owner}/{repo}/issues/<ticket>/dependencies/blocked_by -F issue_id=<the blocker's id>`).

   **Every unblocked ticket is worked on at the same time**, by sessions that don't see each other's answers. So go
   through the tickets in pairs: where one's answer could cancel the other, or change what it asks, the first blocks
   the second. Block only for that; tickets that merely share a subject go side by side.
5. **Resolve nothing.**

Create the labels if the repo lacks them. Then write `{{run.home}}/map.json`: `{"map": <the map's issue number>}`.

## What to return

One short paragraph: the map's destination and its tickets, by name. Then finish as your instructions say.
