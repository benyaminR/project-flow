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

**One gap at a time, each in a commit of its own**: `Gap <number>: <its title>`. The user watches how
far you are, so say it in `{{run.home}}/changes-progress.txt`: empty that file first, then add the line
`start <number>` as you begin a gap and `done <number>` once it is committed:

```sh
: > "{{run.home}}/changes-progress.txt"
echo "start 1" >> "{{run.home}}/changes-progress.txt"
```

A change that belongs to several gaps goes with the first of them. A gap an earlier attempt already made
is `done` at once.

Keep each change small. Add a test for each change, test-first where you can, and run the tests of the
files you changed, by name. Change nothing a decision didn't ask for. The orchestrator runs the
full gate after you exit; if it is red, you are sent back here with what failed. Then a review reads your
changes, and the tester walks the app again.

A decision to test something again is carried out by that tester: say so under its gap, and change nothing
for it unless the test data itself is wrong.

## An earlier attempt

Every attempt after the first runs in the same worktree, with the changes of the attempt before it
still there. Build on them. If the text below is not empty, it is why the last attempt was sent back. When
it is the `mutation` check, the tests notice too few mistakes: read the file it names first.

```
{{last_failure}}
```

## What to return

Plain words, read by the user on the merge approval, where they read your changes and decide to merge.
For each gap you changed, a section headed with its number and title, as in
`## 1. Customers can be charged twice`, with one or two sentences on how you checked that it works
now: the test you added and what it does, in words a person who didn't write the code follows.
No file names or line numbers.

When the user sent the changes back with words of their own, begin with a section `## What you said` that
quotes them in full: the review after you takes them as a decision.
