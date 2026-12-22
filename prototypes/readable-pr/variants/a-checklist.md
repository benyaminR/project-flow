**Not ready to merge: 3 things to fix, 2 to decide.** The worst one: after a crash, Claude keeps working in the background.

## What you get

You describe a job in a file, and project-flow runs it from start to finish with Claude doing the work.

- Work that doesn't depend on other work runs at the same time.
- You can stop a run and pick it up later.
- Nothing is merged until its checks pass.

## To do

**Fix before merging**

- [ ] **1. A crash leaves Claude running** <details><summary>What happens, and the prompt</summary>

  If project-flow crashes, the Claude sessions it started carry on. They use up your subscription, and they can still be changing files when you resume.

  **Suggested:** have the part that already cleans up other programs look after Claude too. This probably fixes 2 as well.

  ```text
{{prompt:1}}
  ```
  </details>

- [ ] **2. A second Ctrl-C doesn't stop Claude at once** <details><summary>What happens, and the prompt</summary>

  Pressing Ctrl-C twice should kill everything immediately. Claude and the checks still take up to 5 seconds.

  **Suggested:** fix 1 first, then see if this is gone.

  ```text
{{prompt:2}}
  ```
  </details>

- [ ] **3. A stuck check can hang forever** <details><summary>What happens, and the prompt</summary>

  You can set a time limit on a check. It is accepted, then ignored, so a check that hangs blocks the whole run.

  **Suggested:** apply the limit.

  ```text
{{prompt:3}}
  ```
  </details>

**Decide: change the code, or change the spec?**

- [ ] **4. A finished run can't be started again** <details><summary>What happens, and the prompt</summary>

  The spec only blocks a restart while a run is unfinished. The code blocks it always, until you delete the old run.

  **Suggested:** keep it. It protects work that isn't pushed yet. Correct the spec.

  ```text
{{prompt:4}}
  ```
  </details>

- [ ] **5. Some settings are refused on groups of steps** <details><summary>What happens, and the prompt</summary>

  The spec allows the same settings everywhere. The code refuses some of them on a group, with a clear error.

  **Suggested:** keep it, and write the limit down.

  ```text
{{prompt:5}}
  ```
  </details>

<details><summary>How it fits together</summary>

```mermaid
flowchart LR
  F[Your flow file] --> O[Orchestrator]
  O --> C[Claude writes code]
  C --> G{Checks pass?}
  G -- no --> C
  G -- yes --> M[Merge]
  M --> PR[Pull request]
```

| Name | What it does |
|---|---|
| **Orchestrator** | Runs the steps in order and decides what happens next |
| **Supervisor** | Starts other programs and makes sure they stop |
| **Gate** | Runs the checks. Only a gate can say work is good |
| **Flow** | The file that describes the job |

</details>

<details><summary>4 small things that can wait</summary>

- The status "skipped" exists in the spec but is never used.
- Renaming the product means changing two lines instead of one.
- Check scripts aren't told whether this is a dry run.
- An input named `no-something` can be confused with switching `something` off.

</details>

<sub>Closes #19 · 16 sub-issues, all checks passed · full spec review and naming audit are in the first comment</sub>
