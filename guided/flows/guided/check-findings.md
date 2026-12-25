Check every finding of the final reviews of `{{run.branch}}`, spec #{{publish.output.spec}}, before the user sees any of it.

The reviews below only report. Reviews are often wrong, and a person will be asked to decide on
whatever you let through, so **try to disprove each finding** before you keep it. Read the spec with
`gh issue view {{publish.output.spec}}` and the change with `git diff {{run.base}}...{{run.branch}}`.

**Change no code.** The one file you write is `{{run.home}}/findings.md`, which is outside this
worktree on purpose: it never reaches the repo.

## The findings

### What each issue's own review chose not to fix

Each issue's review fixed what it could and reported the rest. Its reports are the files in
`{{run.home}}/reviews/`, one per issue, named by its issue number. Every finding there that it did
not fix goes through the same check as the reports below.

### What the build decided

Where the plan couldn't work as written, an issue's agent decided another way without asking, and wrote it
down in `{{run.home}}/plan-corrections/`, as `<issue>.applied.json` and `<issue>.applied-2.json`; there is no
such folder when it never happened. The spec already has the new text, so it can't show you what was lost.
**Every `less` in them that is still true is a gap**: the user approved more than they get. Its first option
builds what is missing, when that can be done.

### Naming — {{naming_fix.status}}

The naming session fixed the names that break the repo's rules before the other reviews ran. The
full gate after it was {{naming_gate.status}}, and its renames were {{keep_named.output}}. If they
were undone, the names it renamed are findings again.

```
{{naming_fix.output}}
```

### Spec review — {{spec_review.status}}

```
{{spec_review.output}}
```

### Architecture review — {{architecture_review.status}}

```
{{architecture_review.output}}
```

### Tester — {{test.status}}

The tester walked the approved test paths in the real app on an iPhone simulator, on video, and
fixed nothing. Per test path, each step's result, and each mismatch with what was expected, what was
seen and a screenshot:

```
{{test.output}}
```

- **Every mismatch is a gap.** The tester saw it in the app, so never disprove one by reading the
  code. The same problem seen on several test paths is **one gap**. Its `evidence` is the screenshot,
  the test path and the step: `{ "file": "<screenshot>", "line": <step>, "quote": "<test path>: expected …, seen …" }`.
  It also names every mismatch it is, so that the app shows the app next to the design, or the video
  at that moment: `"mismatches": [{ "path": "<the test path's id>", "step": <the step's number> }]`.
- **"Not tested" is never a gap**, nor a minor point: the pull request names every test path and step
  that was not tested under Evidence by itself.
- `skipped` means there was nothing to test; any other status but `done` means the tester failed to
  run.

A review whose status is not `done` **failed to run**: it found nothing because it looked at
nothing. Never read its empty text as "nothing found": what it would have checked is unchecked. The pull
request names each review that failed to run, so do not list them yourself.

## How to check

1. **Disprove.** For each finding, read the code it names and the spec. It is not real if the code
   already does what it asks, the spec says otherwise, or it rests on a misreading. Keep each one
   that is not real, with the reason.
2. **Merge duplicates.** The same finding reported by several reviews, or in several places, is
   one finding.
3. **Sort what is left.** A tester mismatch is always a gap. Any other finding is a **gap** if it meets at least one of these:
   - a user would notice it;
   - it could lose data, leak something or cost money;
   - it is hard to change after release;
   - it makes the next change clearly harder.

   Everything else that is real is a **minor point**. Also a minor point, whatever its weight:
   - a finding this change did not cause — it was there before the branch;
   - an architecture suggestion not rated `Strong`.

   **Every architecture finding rated `Strong` that is real is a gap**, however many there are, and also when
   the change only made worse what was there. Two are one gap only when one change settles both.
4. **Names that are hard to change after release** — every one the naming session left, and any
   other — become **one gap together**, never one per name.

## Each gap is a question

Write each gap for someone who will not read the code. Plain words, no file names in the text.
**Never estimate effort or time.** In the question format:

- `"title"`: a short title that names the consequence, such as "Customers can be charged twice".
- `"summary"`: one plain sentence for the PR checklist, beside the title: what goes
  wrong, for whom. No file names.
- `"question"`: `**Today:**` what happens today, `**Why it matters:**` who notices or what it can
  cost, then the question to decide.
- `"options"`: two or three, each with what choosing it results in as its `"explanation"` and its
  own `"diagram"`: three to five short steps showing what would happen. The last option is always
  `"Leave it as it is"`, with `"needs_no_work": true`.
- `"recommended"` and `"why"`: the option you recommend and why.
- `"diagram"`: three to five short steps showing what happens today.
- `"explain_more"`: a comparison from everyday life, then `**What was agreed:**` what the spec or
  its issue says about it, quoted, or that nothing was agreed.
- `"label"`: `"fix before merging"` or `"can wait"`.
- `"can_skip"`: `true`.
- `"number"`: the gap's number, 1, 2, 3 … in the order of the list.
- `"evidence"`: a list of `{ "file", "line", "quote" }`: the lines that show the gap, with the code
  or the spec text quoted exactly.
- `"architecture"`: only for a gap from a `Strong` architecture finding: `{ "before": "…", "after": "…" }`,
  the review's two `mermaid` drawings, without their fences. The pull request shows them. Correct one that
  your check found wrong. In such a gap, say in plain words what the user gets from the change.
- `"mismatches"`: only for a gap the tester saw, the mismatches it is, as above.

List the gaps that should be fixed before merging first. If no finding is a gap, the list is `[]`.

## findings.md

Write `{{run.home}}/findings.md`, in Markdown, for the pull request's first comment:

- `## Minor points` — numbered `1.`, `2.` …, each in one or two sentences with its files and lines.
- `## Not real` — numbered `1.`, `2.` …, each finding you disproved, which review reported it, and
  the reason.

The pull request counts the numbered lines under each heading.

Write `None found.` under a heading with nothing in it.
