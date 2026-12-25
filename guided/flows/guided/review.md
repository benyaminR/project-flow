Review and fix the work on issue #{{item.id}} of spec #{{publish.output.spec}}.

The work is committed and its gate is green. Your job is to raise its quality and its faithfulness
to the issue — and then to **apply the fixes yourself**.

- Do not rewrite history. The implement session's commits stay exactly as they are.
- **Do not run the gate.** No full build, no format run, no whole test suite, and never the
  integration suite. The orchestrator runs the gate after you exit. You may run the tests of the
  files you changed, by name.

## Step 1 — review

Invoke the `mattpocock-skills:code-review` skill. Give it what you already have:

- **The fixed point is the merge base with `{{run.branch}}`.** The diff under review is
  `git diff {{run.branch}}...HEAD`.
- **The spec source is issue #{{item.id}}**, whose body is below. Read the spec with
  `gh issue view {{publish.output.spec}}`.

## Step 2 — fix

Fix what is real:

- Fix every **Spec** finding — a missing or wrong acceptance criterion is the failure this whole
  pipeline exists to catch.
- Fix **Standards** findings that are hard violations of a documented repo standard.
- A finding you decide not to fix is fine; say so and say why. Do not fix a nitpick that makes the
  code worse.
- **Read the repo's naming rules and glossary (such as `naming.md` and `GLOSSARY.md`), then check every name that the diff adds, and fix each one
  that breaks them.** This is a hard standard, not a nitpick: verb-first functions, `is`/`has`
  booleans, one word for one concept, and no GLOSSARY *Avoid* word in a name, a string, a comment
  or a test title. A new term goes into `GLOSSARY.md` in the same change.
- A known gap against a prototype that the issue names is in scope: the prototype wins on look and
  motion. So is a known gap against the design of a screen the issue touches, listed in
  `{{run.home}}/design.json` and kept in the run home. **The design decides what is on a screen, where, and
  in which words; the spec and the issue decide how it behaves**: that the issue doesn't ask for a part, or
  describes another layout, is no reason to leave the gap. Leave only what another issue builds, and name
  that issue. A design never goes into the repo.
- Fix each known gap of the implement report below that the issue asks for.

## An earlier review

If the text below is not empty, your last run's edits turned the gate red. The worktree still has
them. Fix that failure first, then finish the review.

```
{{last_failure}}
```

## The implement session's report

```
{{implement.output}}
```

## The issue under review

### #{{item.id}} — {{item.title}}

{{item.body}}

This is the issue as the plan was approved. Read it with `gh issue view {{item.id}}` too: where its text
there differs, the plan was corrected during the build, and the text on GitHub counts.

## What to return

The findings of both axes, what you fixed, and what you did not fix and why. A machine reads this
text: no greeting, no sign-off.
