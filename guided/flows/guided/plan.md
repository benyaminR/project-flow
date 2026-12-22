Make the plan for spec #{{inputs.spec}}: fill in only what is missing, and write it to `{{run.home}}/plan.json`.

**Build nothing.** Don't change a file of the repo, don't create or edit an issue on GitHub, and
don't commit. The user approves the plan first; the run then creates the issues and builds them.

## The spec as it is on GitHub

The spec issue, and the open issues whose `## Parent` names it, each with the issues it is blocked by
(`{"number", "title", "body", "issues": [{"id", "title", "body", "depends_on"}]}`):

```json
{{read_spec.output}}
```

## What to do

1. Read the spec, its issues, and the code the spec is about. Read `GLOSSARY.md` and `CONTEXT.md`
   where the repo has them, and use their words.
2. **Keep what the spec already has.** An issue that exists stays as it is, with its number.
3. **A spec without issues gets them.** Split it into issues that each make one vertical slice
   work, end to end, and that can be built and tested on their own. Give each the issues it waits
   for, and nothing more: what can be built in parallel should be.
4. A new issue's body follows the repo's issue template where there is one; otherwise it has
   `## What to build` with what the user gets, and `## Acceptance criteria` as checkboxes. Leave
   out `## Parent` and `## Blocked by`: the run writes them when it creates the issue.

## Test paths

A tester will walk each test path in the real app on an iPhone simulator, and the user approves the
test paths with the plan.

5. **Write one test path for each new thing a user can do** once the plan is built, **plus one for a
   failure the spec describes**, such as no connection or a wrong password.
6. Each test path says what it `needs` to start (who is signed in, which data is there), and has `steps`,
   each with what to `do` and what you should `see`, in plain words a user would use. **No step names
   a button id**, an accessibility identifier or a file: say "Tap Export", not `exportButton`.
7. **No test paths** when the plan changes no screen, or when the repo is not an iOS app: leave
   `test_paths` empty, and say which in `no_test_paths`, in one sentence.
8. A test path that needs something the test setup doesn't have, such as a second test login, lists it in
   `missing`. The user can approve it anyway; the tester then reports that test path as not tested.

## The test setup

The test setup is `.project-flow/test-setup.md`: how the tester starts the app on this Mac.

- **The repo has it**: read it, and use it as it is. Leave `test_setup` out of the plan.
- **The repo doesn't have it, and there are test paths**: write it, as `test_setup`, from what the
  repo shows: how to start the backend and the app, the test logins, how to fill in test data, and
  which git-ignored files, such as `.env`, to copy from the developer's checkout. It is one plain text
  file. **It only names a backend on this Mac** (`localhost`), never one on the internet, and never
  production. What you can't find out, write down as missing, and list it in the test paths that need it.

## The plan file

Write `{{run.home}}/plan.json`, as JSON:

```json
{
  "summary": "What the user gets once this is merged, in two or three plain sentences.",
  "issues": [
    { "id": "12", "number": 12, "title": "An issue that exists", "body": "...", "depends_on": [] },
    { "id": "export", "title": "A new issue", "body": "...", "depends_on": ["12"] }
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

- An issue that exists has its number as `number`, and its number as text as `id`.
- A new issue has no `number`, and a short `id` of your own, such as `export`.
- `depends_on` lists the `id`s of the issues it waits for.
- A test path's `id` is short and your own; `missing` may be left out when nothing is missing.

## When the user asks for a change

If the text below is not empty, the user saw your plan and asked for a change, to one issue, to the
test paths or to the whole plan, or the plan file could not be read and the text says why. Work it in, write the plan file again, and say what changed.

```
{{last_failure}}
```

## What to return

One short paragraph on the plan, and what changed since the last one if anything did. A machine
reads this text: no greeting, no sign-off.
