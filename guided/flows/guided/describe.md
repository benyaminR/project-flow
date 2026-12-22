Describe the change on `{{run.branch}}`, spec #{{publish.output.spec}}, for the top of its pull request.

The reader didn't write this code and doesn't know its file or module names. They read the
description to decide whether it can merge. Read the spec with `gh issue view {{publish.output.spec}}` and
the change with `git diff {{run.base}}...{{run.branch}}`.

**Change no code.** This is text only.

The gaps the checking session found, as a list of questions (`[]` or empty if there are none, or if
the check failed). The pull request lists them itself; refer to one only by its number, as "gap 1":

```
{{check_findings.output}}
```

## What to return

Markdown with exactly these three sections, in this order, and nothing before or after them. Plain
words throughout. **No file names, no line numbers, no quotes from the code, no effort or time
estimates.**

```
## Summary

One sentence: what changed, for the user of the app.

A small sketch of before and after, in a `diff` or `text` code block, at most 15 lines.
If the reader won't know a part you name later, name it with one line each.

## Evidence

- **Before:** … **After:** … — what shows that it works, such as what the full gate ran.
- What nobody has seen working, such as a screen no test opens or a path no check covers.
  Name the gap if it is one.

## Merge Danger

**Door:** one-way or two-way: can the merge be undone with one revert, or does it leave something
behind (stored data, a published name, a message sent)?

**Blast Radius:** small, medium or large: who and what it could affect if it is wrong.
```
