Review and fix the changes made for the user's decisions on `{{run.branch}}`, spec #{{publish.output.spec}}.

One session made the changes, and its gate is green. You are their only review before the user is asked to merge.
The change is `git diff {{pre_changes.output}}...HEAD`, with one commit per gap. The decisions, as JSON:

```json
{{decide.work}}
```

What that session says of each. What it quotes under `## What you said` are the user's own words, and count as a
decision too:

```
{{changes.output}}
```

## Step 1: review, in parallel

Start these sub-agents **all at the same time**, in one message. They only read and report; none changes a file.

- **One per decision**, with the decision, its commit and what was said of it. It answers:
  1. **Is it what the user decided?** All of it, everywhere it applies. The user's own words are taken at their word.
  2. **Would its test fail without the change?** One that passes either way proves nothing.
  3. **Does it break something next to it?** Each caller, the other screens that share it, and stored data that
     exists, such as a column renamed or added without a migration.
- **One for the whole diff**: do two changes contradict each other, is there anything no decision asked for, and does
  it keep the repo's rules (`CLAUDE.md`, its naming rules, `GLOSSARY.md`)?

You are done when you have an answer for every decision.

## Step 2: fix

Check each finding in the code, and **fix what is real yourself**, one after the other, with a test, and commit it.
Take out what no decision asked for. Leave the history as it is. Run the test files for what you changed. The
flow runs the full suite afterwards, and it's blocked here.

If this is not empty, what you did last time turned a check red. Fix that first.

```
{{last_failure}}
```

## Step 3: name the test paths to walk again

The tester walks the app again after you, only where the changes can show. From `{{run.home}}/test-paths.json`, write
to `{{run.home}}/changed-paths.json` the id of every test path that opens a screen, or uses something of the backend,
that the diff changes. When you are not sure of one, name it. The run adds those on which the gaps were seen.

```json
["log-in", "change-password"]
```

## What to return

What you found, what you fixed, and anything you left and why.
