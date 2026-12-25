Make the changes the user decided on for the gaps of the run branch `{{run.branch}}` of spec #{{publish.output.spec}}.

The decisions that need work, as JSON: each gap's number, title, what was asked, the decision, and what the
option they picked means.

```json
{{decide.work}}
```

Make all of them in this session. Read the spec with `gh issue view {{publish.output.spec}}`, and each gap's
evidence, under its number, with `gh pr view {{run.branch}} --comments`. Where the user decided in their own
words, do what those words say.

**One gap at a time, each in a commit of its own**: `Gap <number>: <its title>`. The user watches how far you
are: empty `{{run.home}}/changes-progress.txt` first, then add `start <number>` as you begin a gap and
`done <number>` once it is committed.

```sh
: > "{{run.home}}/changes-progress.txt"
echo "start 1" >> "{{run.home}}/changes-progress.txt"
```

- A change that belongs to several gaps goes with the first. A gap an earlier attempt made is `done` at once.
- Keep each change small, and change nothing a decision didn't ask for.
- Add a test for each change, test-first where you can, and run the tests of the files you changed, by name. The
  orchestrator runs all checks after you, then a review reads your changes and the tester walks the app again.
- Where a decision follows the design, look at the design's page as a picture, in a headless browser: the pages
  are in `{{run.home}}/design.json`.
- A decision to test something again is the tester's: say so under its gap, and change only wrong test data.

## An earlier attempt

If this is not empty, it is why your last attempt was sent back. Its changes are still here: build on them.

```
{{last_failure}}
```

## What to return

The user reads this before they merge. Per gap you changed, a section headed with its number and title, as in
`## 1. Customers can be charged twice`, with one or two sentences on how you checked that it works: the test you
added and what it does, in plain words, without file names or line numbers.

When the user sent the changes back in their own words, begin with a section `## What you said` that quotes them
in full: the review after you takes them as a decision.
