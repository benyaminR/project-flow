Resolve a merge conflict in this worktree.

A merge is **in progress and conflicted**, for issue #{{item.id}} — {{item.title}} — of spec
#{{publish.output.spec}}: either the item branch into `{{run.branch}}`, or the last green commit of
`{{run.branch}}` into the item branch. `git status` shows which.

```
{{last_failure}}
```

- **Never `git merge --abort`, and do not commit.** Leave every file without conflict markers; the orchestrator
  finishes the merge after you, and fails the issue if it is no longer in progress.
- Both sides are wanted work: `{{run.branch}}` holds sibling issues, merged and green. Keep both intents where they
  can coexist, else the one the spec asks for. Find the intents in #{{item.id}}, the spec
  (`gh issue view {{publish.output.spec}}`), the sibling issues, and `git log` of both sides.
- Invent no new behaviour to make a conflict go away.
- A merge can break a test that passed on both sides: run the test files for what you resolved, and fix what the
  merge broke. The flow runs the full suite afterwards, and it's blocked here.

## What to return

Which files you resolved, what you chose where both could not stay and why, and the test result you last saw.
