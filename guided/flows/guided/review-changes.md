Review and fix the changes made for the user's decisions on `{{run.branch}}`, spec #{{publish.output.spec}}.

The user decided on each gap of the pull request, and one session made the changes. Its gate is green.
Nobody has read the changes yet, and after you the user is asked to merge: you are their only review.

The change under review is `git diff {{pre_changes.output}}...HEAD`. The decisions, as JSON:

```json
{{decide.work}}
```

What the session that made them says of each. What it quotes under `## What you said` are the user's own words
when they sent the changes back, and count as a decision too:

```
{{changes.output}}
```

## Step 1: review

Read the whole diff, and the code around it. Done when you have an answer for every decision:

1. **Is it what the user decided?** All of it, everywhere it applies, and not only where the test looks.
   A decision in the user's own words is taken at their word.
2. **Would its test fail without the change?** A test that passes either way proves nothing.
3. **Does it break something next to it?** Look at each caller of what changed, at stored data that
   already exists, such as a column that was renamed or added without a migration, and at the other screens
   that share what changed.
4. **Is there anything in the diff that no decision asked for?**
5. Does it keep the repo's rules: `CLAUDE.md`, its naming rules, and `GLOSSARY.md`?

## Step 2: fix

**Fix what is real yourself**, with a test, and commit it. Take out what no decision asked for. Leave the
history as it is. Run the tests of the files you changed, by name; the orchestrator runs the gate after you.

If the text below is not empty, what you did last time turned a check red. Fix that first. When it is
the mutation check, the tests notice too few of the mistakes it puts into the code: write the tests that are
missing, and leave its bar and its settings as they are.

```
{{last_failure}}
```

## Step 3: name the test paths to walk again

The tester walks the app again after you, only where the changes can show. The test paths are in
`{{run.home}}/test-paths.json`. Write `{{run.home}}/changed-paths.json`, the ids of every test path that
opens a screen, or uses something of the backend, that the diff changes:

```json
["log-in", "change-password"]
```

When you are not sure of one, name it. The run adds the test paths on which the gaps were seen.

## What to return

What you found, what you fixed, and anything you left and why. A machine reads this text: no greeting, no
sign-off.
