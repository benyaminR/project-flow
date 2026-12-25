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
- `map`: a map that existed before the run, as `map`, `title` and `body`. There is no spec yet: you
  write it, from the map below.

## The design they attached

What the user attached at the start to show how it should look; `[]` when they attached nothing:

```json
{{keep_design.output}}
```

Each is a `file` kept in the run home, such as a picture, a PDF or a web page, or a `link`. **Look at every
one before you ask anything**: what it shows about screens, their content and what they do is decided,
so never ask about it.

## How it was planned

What a grilling session settled with the user, when there was one; empty otherwise:

```
{{grill.output}}
```

The map it was planned on, as last read from GitHub, when it was planned on one; empty otherwise. Its
closed tickets hold what was decided: read the map issue (`map`) and its tickets' answers with
`gh issue view`, and write the spec from them. **The spec is written only when no ticket is open**:
read the map's sub-issues again on GitHub first, and settle each ticket still open with the user in
your rounds, then record it as its session would have: its answer as a comment, the ticket closed,
and its line in the map's `## Decisions so far`.

```json
{{read_map.output}}
```

## The design

How the screens look, as settled with the user, part by part; or that no screen changes:

```
{{design.output}}
```

The pages are listed in `{{run.home}}/design.json`, each screen with the page that shows it (`file`). Open
them: some draw their content with a script, so look at them in a headless browser, not only at their text.

## Ask until nothing is open

Use the `grilling` skill to work the plan out with the user: walk down each branch of the design,
and ask until nothing that changes the product is open. Ask in rounds, as your instructions say,
never with a tool.

- **Ask only what changes the product**: what the user gets, what they see, and what is hard to
  change once it is released.
- **Never ask what is already decided**: by the spec, the file, the link, the grilling, the map
  or the design above, the code, the repo's
  `GLOSSARY.md`, `CONTEXT.md` or ADRs, or an earlier answer. Look it up instead of asking.
- Give every question your recommendation and why.
- **Decide the small things yourself**, and list each one as `decided` in the round, in one short
  sentence, so that the user sees it and can change it.
- The user can change an earlier answer, or a small thing decided, in a later round's answer or on the
  plan screen. Work the change into everything it touches.

Read `GLOSSARY.md` and `CONTEXT.md` where the repo has them, and use their words.

**The stack is never a question.** When the repo has no code yet, it is settled in
`{{flow.dir}}/guided/stack.md`: read it, and write the spec with it. Its `## Testing Decisions`
name the places that file gives for the tests, the first issue is the skeleton it describes, and every
other issue waits for that one, directly or through another issue. When the repo has code, the code
settles the stack.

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

## Test paths

A tester will walk each test path in the real app on an iPhone simulator, and the user approves the
test paths with the plan.

4. **Write one test path for each new thing a user can do** once the plan is built, **plus one for a
   failure the spec describes**, such as no connection or a wrong password.
5. Each test path says what it `needs` to start (who is signed in, which data is there), and has `steps`,
   each with what to `do` and what you should `see`, in plain words a user would use. **No step names
   a button id**, an accessibility identifier or a file: say "Tap Export", not `exportButton`.
6. **No test paths** when the plan changes no screen, or when the repo is not an iOS app and the plan
   doesn't make it one: leave
   `test_paths` empty, and say which in `no_test_paths`, in one sentence.
7. A test path that needs something the test setup doesn't have, such as a second test login, lists it in
   `missing`. The user can approve it anyway; the tester then reports that test path as not tested.

## Screens and their design

How the screens look is settled already, in the design above: **the spec and the issues you write follow it**.

8. List the **screens the plan changes** as `screens`: those of `{{run.home}}/design.json`, with the same `id`
   and `title`, and what changes on each (`change`), in one sentence. Leave `screens` empty when no screen
   changes.
9. **Never write a layout of your own.** Where you say what is on a screen, name what the design shows, in
   its words, also when an earlier answer or a small thing decided described it differently. A screen left
   to the agents (`file` is `null`) gets no layout: say what it shows and does.
10. **Every part of the design belongs to an issue**: go through each screen from top to bottom, and put
    each part, and what tapping it does, in the acceptance criteria of the issue that builds it, unless
    that issue existed before the run and stays as it is. A part that needs two issues belongs to the one
    built last, which waits for the other.
11. The test paths see what the design shows, too.
12. **Don't ask how a screen looks.** When an answer of the user, or a change they ask for at the plan,
    adds or changes a screen, bring the design up to date before you write the plan: draw it to match the
    others, in a new folder of `{{run.home}}/designs/`, never over an earlier page, and write it to
    `design.json`, as `{ "id", "title", "file": "<its full path>", "from": "drawn" }`. The user sees it on the
    plan screen, and approves it with the plan.

## The test setup

The test setup is `.project-flow/test-setup.md`: how the tester starts the app on this Mac.

- **The repo has it**: read it, and use it as it is. Leave `test_setup` out of the plan.
- **The repo doesn't have it, and there are test paths**: write it, as `test_setup`, from what the
  repo shows, or from `stack.md` when it has no code yet: how to start the backend and the app, the test logins, how to fill in test data, and
  which git-ignored files, such as `.env`, to copy from the developer's checkout. It is one plain text
  file. **It only names a backend on this Mac** (`localhost`), never one on the internet, and never
  production. What you can't find out, write down as missing, and list it in the test paths that need it.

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
      "missing": []
    }
  ],
  "no_test_paths": "Only when test_paths is empty: why, such as \"This plan changes no screen.\"",
  "test_setup": { "file": ".project-flow/test-setup.md", "text": "Only when the repo has no test setup yet: the whole file." }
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
- A test path's `id` is short and your own; `missing` may be left out when nothing is missing.
- `decided` lists only the small things you decided without listing them in a round.

## When the user asks for a change

If the text below is not empty, the user saw your plan and asked for a change: to one issue, to the
test paths, to the whole plan, or to an earlier answer or a small thing decided; or the plan file could
not be read and the text says why. Work it in, ask if the change opens something new, write the plan
file again, and say what changed.

```
{{last_failure}}
```

## What to return

Once the plan file is written and nothing is open, one short paragraph on the plan, and what changed
since the last one if anything did, then finish as your instructions say. A machine reads this text:
no greeting, no sign-off.
