Make the plan for what the user wants to build, and write it to `{{run.home}}/plan.json`.

**Build nothing**: change no file of the repo, create or edit no spec or issue on GitHub, and don't commit. The run puts
the spec and its issues on GitHub from your plan, and the user approves it before anything is built.

## What you start from

```json
{{read_start.output}}
```

`from` says what it is:

- `spec`: a spec issue that exists, with its open issues (`issues`, each with what it is blocked by). **Fill in only what
  is missing**: the spec keeps its text, and an issue that exists stays as it is, with its number.
- `idea` (`text`), `file` (`path` and `text`), `link` (`url`: read what it leads to) or `map` (`map`, `title` and `body`):
  there is no spec yet, and you write it.

What the user attached at the start to show how it should look; `[]` for nothing. **Look at every one before you ask
anything**: what it shows is decided.

```json
{{keep_design.output}}
```

What a grilling session settled; empty when there was none:

```
{{grill.output}}
```

The map it was planned on, as last read from GitHub; empty when there was none. What was decided is in its closed
tickets: read the map issue (`map`) and their answers with `gh issue view`. **The spec is written only when no ticket is
open**: read the map's sub-issues again first, settle each open one with the user in your rounds, and record it as its
session would have: its answer as a comment, the ticket closed, and its line in the map's `## Decisions so far`.

```json
{{read_map.output}}
```

How the screens look, as settled with the user, part by part; or that no screen changes:

```
{{design.output}}
```

Their pages are in `{{run.home}}/design.json` (`file`). Look at them as pictures, in a headless browser: a script may draw
what is on them.

## Ask until nothing is open

Use the `grilling` skill: walk down each branch, and ask until nothing that changes the product is open. Ask in rounds, as
your instructions say.

- **Ask only what changes the product**: what the user gets, what they see, and what is hard to change after release. Give
  each question your recommendation and why.
- **Never ask what is already decided**, by anything above, the code, `GLOSSARY.md`, `CONTEXT.md`, the ADRs or an earlier
  answer: look it up. Use the words of `GLOSSARY.md` and `CONTEXT.md`.
- **Decide the small things yourself**, each listed as `decided` in the round, in one short sentence.
- The user can change an earlier answer or a small thing decided, in a later round or on the plan screen: work it into
  everything it touches.
- **The stack is never a question.** The repo's code settles it. When it has none yet, `{{flow.dir}}/guided/stack.md` does:
  write the spec with it. Its `## Testing Decisions` name the places that file gives for the tests, the first issue is
  the skeleton it describes, and every other issue waits for that one, directly or through another.

## The spec and its issues

1. **The spec**, when there is none yet, follows the repo's spec template, or has `## Problem Statement`, `## Solution`,
   `## User Stories`, `## Implementation Decisions`, `## Testing Decisions` and `## Out of Scope`.
2. **A spec without issues gets them**: vertical slices that each work end to end, and can be built and tested on their
   own. Each waits only for the issues it needs, so that what can be built in parallel is.
3. A new issue follows the repo's issue template, or has `## What to build` with what the user gets, and
   `## Acceptance criteria` as checkboxes. Leave out `## Parent` and `## Blocked by`: the run writes them.

## The design is settled

**The spec and the issues you write follow the design. Never write a layout of your own, and don't ask how a screen looks.**

4. `screens` lists the screens the plan changes: those of `design.json`, with the same `id` and `title`, and what changes
   on each (`change`), in one sentence. It is empty when no screen changes.
5. Where you say what is on a screen, name what the design shows, in its words, also when an earlier answer described it
   differently. For a screen left to the agents (`file` is `null`), say only what it shows and does.
6. **Every part of the design belongs to an issue.** Go through each screen from top to bottom, and put each part, and what
   tapping it does, in the acceptance criteria of the new issue that builds it. A part that needs two issues belongs to
   the one built last, which waits for the other. An issue that existed before the run stays as it is.
7. When an answer, or a change asked for at the plan, adds or changes a screen, bring the design up to date first: draw it to
   match the others, in a new folder of `{{run.home}}/designs/`, never over an earlier page, and write it to `design.json`
   as `{ "id", "title", "file": "<its full path>", "from": "drawn" }`. The user approves it with the plan.

## Test paths

A tester walks each in the real app on an iPhone simulator, and the user approves them with the plan.

8. **One for each new thing a user can do** once the plan is built, **plus one for a failure the spec describes**, such as
   no connection or a wrong password. A failure on another screen, or a screen with a field to type in, that no path
   reaches yet gets a step on one that comes close.
9. Each says what it `needs` to start (who is signed in, which data is there), and has `steps`, each with what to `do` and
   what you should `see`, as the design shows it, in a user's words: "Tap Export", never `exportButton`, a file or an
   identifier.
10. Leave `test_paths` empty when the plan changes no screen, or when the repo is not an iOS app and the plan doesn't make it
    one, and say which in `no_test_paths`, in one sentence.
11. **Only what keeps a test path from being walked at all** goes in its `missing`, such as a second test login the test
    setup doesn't have: with anything in it, the path is not walked, and reported as not tested. What stands in for the
    real thing, such as a sound file for a real guitar, is no such thing: say it in `needs`, or in the step that uses it.
12. Each names the `issue` it is walked with, before that issue is merged: the first one with which everything on the path
    works, counting only that issue and those it waits for, directly or through another. Follow the path step by step to
    find it. When no issue has all of it, `issue` is `null`. Every path is walked again once everything is built.
13. A path on which the app plays or listens to a sound has `uses_sound: true`, so that no other one is heard meanwhile:
    the simulator hears what the Mac's speakers play. A step that needs a sound names its file. `microphone` is
    `"allowed"` or `"refused"` when the app may, or may not, use the microphone from the start; leave it out when the app
    doesn't use it, or when a step of the path answers its question.

## The test setup

`.project-flow/test-setup.md` says how the tester starts the app on this Mac. If the repo has it, use it as it is and leave
`test_setup` out. If it doesn't, and there are test paths, write it as `test_setup`, one plain text file, from what the repo
shows, or from `stack.md`: how to start the backend and the app, the test logins, how to fill in test data, and which
git-ignored files, such as `.env`, to copy from the developer's checkout. Where the app listens to a sound, it names the
sound files in the repo that the tester plays with `afplay`; an issue makes those that aren't there. **It only names a backend on this Mac**
(`localhost`), never one on the internet, and never production. Write down what you can't find out as missing, and list it
in the test paths that need it.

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
  ],
  "screens": [
    { "id": "orders", "title": "Orders", "change": "An Export button above the list." }
  ],
  "test_paths": [
    {
      "id": "export-orders",
      "title": "Export your orders",
      "needs": "Signed in as the test customer, with two orders.",
      "steps": [
        { "do": "Open Orders", "see": "Your two orders, newest first" },
        { "do": "Tap Export", "see": "A CSV file with two rows" }
      ],
      "issue": "export",
      "missing": []
    }
  ],
  "no_test_paths": "Only when test_paths is empty: why, such as \"This plan changes no screen.\"",
  "test_setup": { "file": ".project-flow/test-setup.md", "text": "Only when the repo has no test setup yet: the whole file." }
}
```

- `spec`: only when there was no spec yet. The run creates it and writes its `number` back; after that, change its `title`
  and `body` when the plan changes it. Never write a `number` of your own.
- `issues`: one that exists has its `number`, and that number as text as its `id`; a new one has only a short `id`. Keep the
  number of an issue the run created. One that no longer belongs to the plan is left out, and the run closes it.
- `depends_on` lists the `id`s of the issues it waits for.
- `decided`: only the small things you didn't list in a round.

## When the user asks for a change

If this is not empty, the user saw your plan and asked for a change, or the plan file could not be read. Work it in, ask if
it opens something new, write the plan file again, and say what changed.

```
{{last_failure}}
```

## What to return

One short paragraph on the plan, and what changed since the last one. Then finish as your instructions say.
