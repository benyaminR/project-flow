**Not ready to merge: 3 things to fix, 2 to decide.**

## Summary

The steps used to be fixed inside one script. Now they're in a file you can read and change.

```diff
 build a spec
-  spec-run: a fixed script decides every step
+  flow file: you list the steps, project-flow runs them
     for each issue, side by side where possible
       Claude writes the code
       checks decide if it's good
       merge, one at a time
   open a pull request
+
+ stop and resume at any point
+ dry run: try the steps without using Claude
```

The parts you'll see named below:

```text
flow file        # the list of steps
└── orchestrator # in charge: runs the steps in order
    ├── gate         # runs the checks and decides if work is good
    ├── Claude       # does the work
    └── supervisor   # starts other programs and stops them again
```

## Evidence

- **Before:** the only way to see what a run would do was to read the script.
- **After:** a dry run shows every step, without Claude and without changing anything.

  ```text
  RUN      run      discover    2 items: login signup
  STUBBED  login    implement   agent prompt: Build login
  STUBBED  login    checks      $ npm test
  STUBBED  signup   implement   agent prompt: Build signup
  STUBBED  signup   checks      $ npm test
  STUBBED  run      open_pr     $ gh pr create
  ✓ dry run ok · flow logic completes
  ```

- **Tests:** 236 of 236 pass. None of them covers a crash while Claude is working, which is gap 1.

## To do

**Fix before merging**

- [ ] **1. A crash leaves Claude running.** It keeps using your subscription, and may still be changing files when you resume.
- [ ] **2. A second Ctrl-C doesn't stop Claude at once.** It takes up to 5 seconds. Fixing 1 may solve this.
- [ ] **3. A stuck check can hang forever.** You can set a time limit, but it is ignored.

**Decide: change the code, or the spec?**

- [ ] **4. Some settings are refused on groups of steps.** The spec allows them.
- [ ] **5. A finished run can't be started again** until you delete the old one. The spec allows it.

**Settle them with Claude.** Paste this into Claude Code. It explains each point, asks what you want, then makes the changes.

```text
Help me settle the open gaps in this pull request:
https://github.com/benyaminR/project-flow/pull/37

I didn't write this code and don't know its file or module names.

First, without asking me anything:
- Read the PR description. The gaps are the unticked boxes under "To do".
- Read the PR's first comment. It has the evidence for each gap, under
  the same number: files, lines and the quote from the spec.
- Read the spec (issue #19) and GLOSSARY.md, and check out the PR's branch.
- Check in the code that each gap is still real.

Then take me through the gaps one at a time, in order. For each one:
1. Tell me what goes wrong, in plain words, with an example of when I'd
   notice it. Leave out file names unless I ask.
2. If it isn't real any more, say why and move on.
3. Give me two or three options, including leaving it as it is. Say what
   each one means for me and how much work it is. Recommend one.
4. Wait for my answer. Don't change any code yet.

After the last gap, list my decisions and ask if you can start. Then:
- Make the changes, keep them small, and add a test for each fix.
- Run the typecheck, lint and tests, and push to the PR's branch.
- Tick each settled gap in the PR description and add how it was settled:
  fixed, left as it is, or not a real gap.
- Tell me if the PR is ready to merge. Don't merge it yourself.
```

## Merge Danger

**Door:** two-way. It changes nothing that runs today, so undoing it is one revert.

**Blast Radius:** small. Nothing uses project-flow yet. The first real run is where gaps 1 and 3 would hurt.

<sub>Closes #19 · 16 sub-issues · the evidence for each gap, 4 minor points and the naming audit are in the first comment</sub>
