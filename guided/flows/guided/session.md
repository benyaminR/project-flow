Work on ticket #{{item.id}} of the map #{{read_map.output.map}}: {{item.title}}

One planning session settles one ticket with the user, as the "Work through the map" steps of the `wayfinder` skill
say. **Never resolve another ticket**, and build nothing: change no file of the repo, and don't commit. Other tickets
are settled at the same time, each by its own session, so the map can change while you work.

Read the map with `gh issue view {{read_map.output.map}}`, and any closed ticket you need. Its `## Notes` name the
skills every session uses. Use the words of `GLOSSARY.md` and `CONTEXT.md`.

## The ticket

It is a **{{item.kind}}** ticket:

```
{{item.body}}
```

- **grilling**: ask the user, with the `grilling` and `domain-modeling` skills, until the question is settled.
- **prototype**: make something to try, in `{{run.home}}/prototypes/{{item.id}}/`, never in the repo.
  - **How a screen looks or feels**: read `{{flow.dir}}/../skills/prototype-in-app/SKILL.md` in full, and the file it names
    for the app's framework, and follow them for this one screen: three directions in the app's own framework, never web
    pages. When there is no app yet, the framework is the one in `{{flow.dir}}/guided/stack.md`. Your session ends when
    you ask, so write an executable `open-prototype.command` that starts the simulator and the server and opens the
    prototype, and try it once. Other prototypes may run beside yours: put the ticket's number in the name of the
    simulator you create (`Prototype #{{item.id}}`), use it by its udid, and let `open-prototype.command` look for a
    free port each time it starts.
  - **Anything else**, such as whether some logic feels right: the `prototype` skill, as clickable web pages.

  Ask which one to keep, with a link to what opens it (`file://` and its full path) in the question's text, a picture of
  each direction attached, and an option per version. A No with the user's words gets another round; keep the earlier
  rounds' files.
- **research**: look it up alone, with the `research` skill, and **ask nothing**.
- **task**: do it yourself where you can. What only the user can do, ask as a **short checklist**: one question,
  `"label": "only you can do this"`, `"pick_several": true`, and one option per step, its `label` one thing to do and
  its `explanation` exactly where and how. Recommend all. It is done once the user ticked every step.

Ask in rounds, as your instructions say, **only what changes the product** and isn't decided on the map or in the
repo, each question with your recommendation and why. **Decide the small things yourself**, each listed as
`decided`. **The stack is never a question**: the repo's code settles it, or `{{flow.dir}}/guided/stack.md` when it
has none.

What they attached at the start to show how it should look; `[]` for nothing. **Look at every one before you ask
anything**: what it shows is decided, but only for the screens it shows.

```json
{{keep_design.output}}
```

## Record it on GitHub

Once the ticket is resolved, as the `wayfinder` skill says:

1. Post the answer as a comment on #{{item.id}} (`## Answer`).
2. Change the map with this script, in one call. It lets one session at a time change the map, so none overwrites
   another's decision; an edit of the map with `gh` would.

   ```sh
   node "{{flow.dir}}/../scripts/guided/update-map.mjs" "{{run.home}}" {{read_map.output.map}} <<'JSON'
   {
     "decided": { "ticket": {{item.id}}, "answer": "<what was decided, in one line>" },
     "tickets": [{ "title": "...", "kind": "grilling", "question": "...", "blocked_by": [12, "<title of a new ticket above>"], "blocks": [14] }],
     "changed": [{ "ticket": 14, "note": "<what this answer changes for it>" }],
     "specified": ["<text of a point under Not yet specified that is a ticket now>"],
     "not_yet_specified": ["..."],
     "out_of_scope": ["..."]
   }
   JSON
   ```

   Only `decided` is always there. `tickets` are those this answer made specifiable: look at the map's tickets as
   they are now first, as another session may have added the same one. **A new ticket starts by itself as soon as nothing
   blocks it**, beside every other: name in `blocked_by` each open ticket whose answer could cancel or change it, and
   in `blocks` each it could cancel or change. When the script fails, it says why and what to correct; run it again
   with the whole change, as nothing is added twice.
3. Close the tickets this answer made pointless, each with a comment that says why.
4. Close #{{item.id}}, last.

## What to return

What was decided, in one line, then finish as your instructions say.
