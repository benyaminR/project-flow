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
  <details><summary>Prompt: start Claude through the supervisor</summary>

  ```text
  {{prompt:1}}
  ```
  </details>
- [ ] **2. A second Ctrl-C doesn't stop Claude at once.** It takes up to 5 seconds. Fixing 1 may solve this.
  <details><summary>Prompt: check again after 1, then fix</summary>

  ```text
  {{prompt:2}}
  ```
  </details>
- [ ] **3. A stuck check can hang forever.** You can set a time limit, but it is ignored.
  <details><summary>Prompt: apply the limit</summary>

  ```text
  {{prompt:3}}
  ```
  </details>

**Decide: change the code, or the spec?**

- [ ] **4. A finished run can't be started again** until you delete the old one. The spec allows it.
  <details><summary>Prompt: keep it, because the old run may hold unpushed work</summary>

  ```text
  {{prompt:4}}
  ```
  </details>
- [ ] **5. Some settings are refused on groups of steps.** The spec allows them.
  <details><summary>Prompt: keep it, and write the limit down</summary>

  ```text
  {{prompt:5}}
  ```
  </details>

## Merge Danger

**Door:** two-way. It changes nothing that runs today, so undoing it is one revert.

**Blast Radius:** small. Nothing uses project-flow yet. The first real run is where gaps 1 and 3 would hurt.

<sub>Closes #19 · 16 sub-issues · 4 minor points, the full review and the naming audit are in the first comment</sub>
