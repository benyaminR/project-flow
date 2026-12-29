Implement issue #{{item.id}} of spec #{{publish.output.spec}} in this repository.

You are on the item branch of this issue, cut from the last green commit of `{{run.branch}}`, in a worktree that is
yours alone. Read the spec with `gh issue view {{publish.output.spec}}`. Where the issue is ambiguous, pick the reading
that best fits the spec, and say so in your report. If either names a skill to use, use it.

## Read first

**Before you name anything**, read `AGENTS.md`, `CLAUDE.md`, and the naming rules and glossary (such as `naming.md` and
`GLOSSARY.md`), where the repo has them: every name you add is checked against them.

## The design

`{{run.home}}/design.json` lists each screen the plan changes, with the page or picture that shows it (`file`). For each screen
your issue touches:

1. **Look at it as a picture.** Open the design's picture. If the design is a web page, take a picture of it in a browser
   first, at the iPhone's size (393 × 852). Look at the pictures of its other `states` too. The page's source, or the
   prototype's file in `source`, has the exact colours, sizes and words: read it, but write the screen anew.
2. **Write down every part on it, from top to bottom**, and build each one: **the design decides what is on a screen,
   where, and in which words; the spec and the issue decide how it behaves.** Where the issue describes another layout,
   build the design's.
3. Leave out only a part that another issue's text says it builds. A part no issue names is yours.
4. Go through your list again when you are done, against your code.

A screen whose `file` is `null` is yours to design, in the look of the app today. Never copy a design into the repo. If
the issue names a prototype, it wins on look and motion and the spec on rules; never import from it.

## How to build it: test first

Use the `mattpocock-skills:tdd` skill: red before green, one vertical slice at a time, only enough code to pass the test
in front of you.

- **The seams are agreed**: test at the one of the spec's `## Testing Decisions` your issue belongs to, or the nearest.
  Don't ask, and add no seam, test project or suite.
- Expected values come from the issue and the spec, never recomputed the way your code computes them.
- **Do not refactor**: a review session runs on this branch after you.

## What always has to work

You are responsible for this on every screen and request you build, also when the issue, the spec and the design don't
mention it. Each that applies has a test:

- **A request that fails**, with no connection or an error from the server: the app says so in plain words, keeps what the
  user typed, and lets them try again. That goes for every load and every save.
- **A login the server refuses**, such as an expired one or one it no longer knows: the app forgets it and shows the
  sign-in screen, wherever the user is. Nobody is ever stuck on a screen without a way out.
- **The keyboard**: the field being typed in and the button that sends it stay visible, or can be scrolled to, and the
  keyboard can be closed.
- **Text fits**: a label is never cut off or broken inside a word, also with the longest value it can have.

A design shows a screen at its best: that it leaves one of these out is no decision against it.

## The test mic

When a test path of your issue has a `mic_file`, commit that sound file, and see that the app has a test mic: opened with
`-testMicFile <full path>` in the simulator, it hears that file instead of the microphone. Replace only where the sound
comes from, so that everything after it is the app's real code; a real iPhone ignores the argument.

## The test in the app

Before your issue joins the rest, a tester walks its test paths in the real app on an iPhone simulator, compares each
screen with its design, and sends back what is wrong. They are those in `{{run.home}}/plan.json` (`test_paths`) whose
`issue` is this one, by its number or its `id` there. Build so that each step works as it says, also where the cause is
in what an earlier issue built. Never change a test path.

## When the plan can't work as written

**You decide, and you go on.** Nobody answers a question during the build, and you wait for no other issue. When the
plan asks for something that can't be built, contradicts itself, or would break what an earlier issue built, choose what
best reaches **the goal**: what the user gets from the spec's `## Solution` and `## User Stories`. Change how it is
reached before you change what the user gets, and between two equal ways take the one that is easier to change later.

- **You need what another issue builds**: if it is on `{{run.branch}}` by now, `git merge {{run.branch}}` into your
  branch. Otherwise build the smallest part of it that you need, as that issue describes it, so that the two fit.
- **Leave a part out only when no way reaches it**, and build everything else.
- What only a person can give, such as a key or an account, is no reason to stop: build and test without it.

Before you build on, write down what you decided, in `{{run.home}}/plan-corrections/{{item.id}}.json`. An ordinary choice,
where the issue is only ambiguous, needs no such file.

```json
{
  "why": "For the user, in plain words: what in the plan didn't work, and what you did instead.",
  "less": "What the user gets less than the plan promised, in one sentence; leave it out when that is nothing.",
  "spec": "The spec's whole new body, if the spec changes; leave it out otherwise.",
  "issues": [
    { "number": 12, "title": "Its title, or a new one", "body": "The issue's whole new body." }
  ]
}
```

- The user reads each `why` in the pull request, and decides about each `less` before the merge. Never take a requirement
  out of the spec to hide that it isn't built: say it in `less`.
- `issues` has every issue your decision changes, this one too, without `## Parent` and `## Blocked by`, which the run
  keeps; `[]` when no text changes.
- An issue already merged is never rewound, and none is added: leave it out of the list. If its work has to change, do
  that in your issue, and say so in your issue's new body.

Then apply it at once, so that issues that start meanwhile get the new text. Edit the spec and its issues no other way.
If it fails, say so in your report and build on: the run applies the file again after you.

```sh
node "{{flow.dir}}/../scripts/guided/correct-plan.mjs" {{publish.output.spec}} "{{run.home}}/plan.json" "{{run.home}}/plan-corrections/{{item.id}}.json" "{{run.home}}/built"
```

## The gate you must pass

The checks are in `.project-flow/checks.json`; a repo without that file has `npm ci` and `npm run gate`. Run what they are
made of until it is green: the install, the type check, the lint, and the test files for your change. The flow runs the
full suite afterwards, and it's blocked here. **Only the gate's result counts**: report only the success you have seen.
**Never take a check out, or make one weaker**, not in that file and not in what its commands run, such as the scripts of
`package.json`. Your tests are among what they run.

- If the repo has no code yet, your issue is the skeleton: build it as `{{flow.dir}}/guided/stack.md` says.
- Where the repo has Stryker, the gate also puts small mistakes into the lines you changed, and your tests have to notice
  enough of them. Assert what comes out, for the ordinary case and for each edge the issue names. After it failed, its
  list, `weak-tests.md`, says what to test; without a list it ran out of time, so make slow tests of the changed files
  faster, and end.
- Give each command a Bash `timeout` of three times its time. One that reaches it is hung, not slow: read what it printed
  and find the cause.
- Other issues build at the same time, each in its own worktree: never wait for one. A failure your change cannot explain
  is usually a test that waits on a time: make it wait on the condition, and say so in your report.

## An earlier attempt

If this is not empty, it is why your last attempt failed. Its work is here, committed: read any file this names first,
and build on it. When the app was tested, look at the screenshots it names, find the cause of each point, and write the
test that would have caught it.

```
{{last_failure}}
```

## The issue

### #{{item.id}} — {{item.title}}

{{item.body}}

Read it with `gh issue view {{item.id}}` too: where its text there differs, the plan was corrected during the build, and
the text on GitHub counts.

## What to return

A short report: what you built, which acceptance criteria are met, any assumption you made, and the results you last
saw. End with `## Known gaps`: each criterion, rule or **part of the design** you did not build or could not match, and
why, with the issue that builds it, if one does. Write `None.` if there is none.
