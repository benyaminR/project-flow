Make the changes the user decided on for the gaps of the run branch `{{run.branch}}` of spec #{{publish.output.spec}}.

The user read every gap of the pull request and decided on each one. These are the decisions that
need work, as JSON: each gap's number, title, what was asked, the decision, and what the option
they picked means.

```json
{{decide.work}}
```

Make all of them, in this one session. Read the spec with `gh issue view {{publish.output.spec}}`, and the
pull request's first comment with `gh pr view {{run.branch}} --comments`: it has each gap's
evidence under the same number. A decision in the user's own words is the user's own words: do what
they say, not what an option said.

Keep each change small. Add a test for each change, test-first where you can, and run the tests of the
files you changed, by name. Change nothing a decision didn't ask for. The orchestrator runs the
full gate after you exit; if it is red, you are sent back here with what failed.

## An earlier attempt

Every attempt after the first runs in the same worktree, with the changes of the attempt before it
still there. Build on them. If the text below is not empty, it is why the last attempt was sent back:

```
{{last_failure}}
```

## What to return

Plain words, read by the user on the merge approval, where they read your changes and decide to merge.
For each gap you changed, a section headed with its number and title, as in
`## 1. Customers can be charged twice`, with one or two sentences on how you checked that it works
now: the test you added and what it does, in words a person who didn't write the code follows.
No file names or line numbers.
