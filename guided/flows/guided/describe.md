Describe the change on `{{run.branch}}`, spec #{{publish.output.spec}}, for the top of its pull request.

The reader didn't write this code and knows none of its names. They read this to decide whether it can merge. Read
the spec with `gh issue view {{publish.output.spec}}` and the change with `git diff {{run.base}}...{{run.branch}}`.
**Change no code.**

The gaps that were found, which the pull request lists itself; refer to one only by its number, as "gap 1":

```
{{check_findings.output}}
```

## What to return

Markdown with exactly these three sections and nothing around them, in plain words. **No file names, line numbers,
quotes from the code, or estimates of effort or time.**

```
## Summary

One sentence: what changed, for the user of the app.

A small sketch of before and after, in a `diff` or `text` code block, at most 15 lines.
If the reader won't know a part you name later, name it with one line each.

## Evidence

- **Before:** … **After:** … — what shows that it works, such as what the full gate ran.
- What nobody has seen working, such as a screen no test opens or a path no check covers.
  Name the gap if it is one. An app that listens was tested with sound files, never with a
  real microphone.

## Merge Danger

**Door:** one-way or two-way: can the merge be undone with one revert, or does it leave something
behind (stored data, a published name, a message sent)?

**Blast Radius:** small, medium or large: who and what it could affect if it is wrong.
```
