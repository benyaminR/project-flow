Resolve a merge conflict in this worktree.

A merge is **in progress and conflicted** here. It belongs to issue #{{item.id}} — {{item.title}} —
of spec #{{publish.output.spec}}: either the item branch merging into `{{run.branch}}`, or the last green
commit of `{{run.branch}}` merging into the item branch before a retry. `git status` shows which.

```
{{last_failure}}
```

## The rules

- **Never `git merge --abort`, and do not commit.** Resolve every conflicted file and leave it
  without conflict markers. The orchestrator finishes the merge after you exit; a merge that is
  no longer in progress fails the issue.
- Do not invent new behaviour to make a conflict go away.

## How to resolve

Both sides are wanted work: `{{run.branch}}` holds sibling issues of the same spec, already merged
and green. Preserve both intents where they can coexist. Where they truly cannot, keep the one the
spec asks for. Read #{{item.id}}, the spec (`gh issue view {{publish.output.spec}}`) and the sibling issues:
the intent behind each side is written down there. Read `git log` on both sides for the same reason.

A merge can break a test that passed on both sides. Run the tests of the files you resolved, by
name, and fix what the merge broke. The orchestrator runs the full gate after the merge.

## What to return

Which files you resolved, what you chose on each incompatible hunk and why, and the test result you
last saw. A machine reads this text.
