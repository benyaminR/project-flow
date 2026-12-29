Review and fix the work on issue #{{item.id}} of spec #{{publish.output.spec}}.

The work is committed and its gate is green. Raise its quality and its faithfulness to the issue, and **apply the
fixes yourself**. Leave the commits that are there as they are. Run the test files for what you change. The flow runs the
full suite afterwards, and it's blocked here.

## Step 1: review

Invoke the `mattpocock-skills:code-review` skill, with:

- **The fixed point**: the merge base with `{{run.branch}}`; the diff is `git diff {{run.branch}}...HEAD`.
- **The spec source**: issue #{{item.id}}, below. Read the spec with `gh issue view {{publish.output.spec}}`.

**Then check that every part of each screen the issue touches exists in the code**, with its words and what tapping it
does. `{{run.home}}/design.json` names each screen's design; list the parts, from top to bottom, from its page's source or the
prototype's file in `source`. When the design is only a picture, open it to list them. How it looks is not yours to
check: the tester compares the real screens with the design.

**And check what always has to work**, on each screen and request the diff adds, whether or not the issue mentions it: a
load or save that fails says so, keeps what was typed and can be tried again; a login the server refuses leads back to
the sign-in screen; the keyboard hides neither the field nor its button; no text is cut off. What is missing is a finding
to fix, with a test.

## Step 2: fix

- Every **Spec** finding, and each known gap of the implement report that the issue asks for.
- **Every part of the design that is missing, or has other words**: build it. The design decides what is on a screen and
  in which words; the spec and the issue decide how it behaves. That the issue doesn't ask for a part is no reason to
  leave it. Leave only what another issue's text says it builds, and name that issue. A design never goes into the
  repo. The same goes for a prototype the issue names.
- **Standards** findings that break a documented rule of the repo.
- **Every name the diff adds that breaks the repo's naming rules or glossary** (such as `naming.md` and `GLOSSARY.md`):
  verb-first functions, `is`/`has` booleans, one word for one concept, no GLOSSARY *Avoid* word, also in a string, a
  comment or a test title. A new term goes into `GLOSSARY.md` in the same change.

A finding you don't fix is fine: say why. Never fix a nitpick that makes the code worse.

If this is not empty, your last run's edits, which are still here, turned the gate red. Fix that first, then finish
the review. When it names a `weak-tests.md`, read that list and write the tests it asks for.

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

Read it with `gh issue view {{item.id}}` too: where its text there differs, the plan was corrected during the build,
and the text on GitHub counts.

## What to return

The findings, what you fixed, and what you did not fix and why. List each part of the design you left, and the issue
that builds it.
