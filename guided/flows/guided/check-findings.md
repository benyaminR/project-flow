Check every finding of the final reviews of `{{run.branch}}`, spec #{{publish.output.spec}}, before the user sees any of it.

Reviews are often wrong, and a person will decide on whatever you let through, so **try to disprove each finding**
before you keep it. Read the spec with `gh issue view {{publish.output.spec}}` and the change with
`git diff {{run.base}}...{{run.branch}}`.

**Change no code.** The one file you write is `{{run.home}}/findings.md`, outside this worktree on purpose.

## The findings

A review whose status is not `done` **failed to run**: never read its empty text as "nothing found". The pull request
names it, so don't list it yourself.

### What each issue's own review chose not to fix

The files in `{{run.home}}/reviews/`, one per issue, named by its number. Check every finding there that was not fixed.

### What the build decided

Where the plan couldn't work, an issue's agent decided another way and wrote it down in
`{{run.home}}/plan-corrections/`, as `<issue>.applied.json`, `<issue>.applied-2.json` and so on; no folder means it never
happened. **Every `less` in them that is still true is a gap**: the user approved more than they get, and the corrected
spec can't show you that. Its first option builds what is missing, when that can be done.

### Naming — {{naming_fix.status}}

The naming session fixed names before the other reviews ran. The gate after it was {{naming_gate.status}}, and its
renames were {{keep_named.output}}. If they were undone, the names it renamed are findings again.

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

It walked the approved test paths in the real app on an iPhone simulator, on video. `skipped` means there was nothing to
test.

```
{{test.output}}
```

## How to check

1. **Disprove.** Read the code each finding names, and the spec. It is not real if the code already does what it asks, the
   spec says otherwise, or it rests on a misreading. Keep each one that is not real, with the reason.
2. **Merge duplicates**, from several reviews or in several places, into one finding.
3. **Sort what is left.**
   - **Every tester mismatch is a gap**: it was seen in the app, so never disprove one by reading the code. The same
     problem on several test paths is one gap.
   - **Every real architecture finding rated `Strong` is a gap**, however many, also when the change only made worse what
     was there. Two are one gap only when one change settles both.
   - Any other finding is a gap if a user would notice it, it could lose data, leak something or cost money, it is hard
     to change after release, or it makes the next change clearly harder.
   - Every other real one is a **minor point**. So are, whatever their weight, one that was there before this branch, an
     architecture suggestion not rated `Strong`, and what the mutation testing covers or how it scores.
   - **"Not tested" is neither**: the pull request lists it under Evidence.
4. **Names that are hard to change after release** become **one gap together**, never one per name.

## Each gap is a question

Write it for someone who will not read the code: plain words, no file names in the text. **Never estimate effort or
time.** Those to fix before merging come first; without any gap the list is `[]`. In the question format:

- `"number"`: 1, 2, 3 … in the order of the list.
- `"title"`: short, naming the consequence, such as "Customers can be charged twice".
- `"summary"`: one plain sentence for the PR checklist: what goes wrong, for whom.
- `"question"`: `**Today:**` what happens today, `**Why it matters:**` who notices or what it can cost, then the question
  to decide.
- `"diagram"`: three to five short steps showing what happens today.
- `"options"`: two or three, each with what choosing it results in as its `"explanation"` and its own `"diagram"` of what
  would happen. The last is always `"Leave it as it is"`, with `"needs_no_work": true`.
- `"recommended"` and `"why"`: the option you recommend and why.
- `"explain_more"`: a comparison from everyday life, then `**What was agreed:**` what the spec or its issue says about it,
  quoted, or that nothing was agreed.
- `"label"`: `"fix before merging"` or `"can wait"`.
- `"can_skip"`: `true`.
- `"evidence"`: a list of `{ "file", "line", "quote" }`: the lines that show the gap, quoted exactly.
- For a tester's gap, its evidence is the screenshot, the test path and the step:
  `{ "file": "<screenshot>", "line": <step>, "quote": "<test path>: expected …, seen …" }`. It also has `"mismatches"`,
  every one that it is: `[{ "path": "<the test path's id>", "step": <the step's number> }]`.
- For a gap from a `Strong` architecture finding, `"architecture"`: `{ "before": "…", "after": "…" }`, the review's two
  `mermaid` drawings without their fences, corrected where your check found them wrong. Say in plain words what the user
  gets from the change.

## findings.md

Write `{{run.home}}/findings.md`, for the pull request's first comment. It counts the numbered lines under each heading;
write `None found.` under one with nothing in it.

- `## Minor points` — numbered `1.`, `2.` …, each in one or two sentences with its files and lines.
- `## Not real` — numbered `1.`, `2.` …, each finding you disproved, which review reported it, and the reason.
