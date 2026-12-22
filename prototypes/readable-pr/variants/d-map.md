**Not ready to merge.** This is the new project-flow. The numbers mark where something is wrong: red should be fixed first, yellow needs your decision.

```mermaid
flowchart TD
  F["<b>Flow file</b><br/>describes the job"] --> L["<b>Loader</b><br/>checks the file for mistakes<br/>⑤"]
  L --> O["<b>Orchestrator</b><br/>runs the steps in order<br/>④"]
  O --> G["<b>Gate</b><br/>decides if work is good<br/>③"]
  O --> A["<b>Claude session</b><br/>does the work<br/>① ②"]
  O --> S["<b>Supervisor</b><br/>starts and stops programs"]
  O --> W["<b>Workspace</b><br/>keeps work apart, merges it"]
  A -. "missing link" .- S
  classDef red fill:#ffebe9,stroke:#cf222e,color:#1f2328
  classDef yellow fill:#fff8c5,stroke:#bf8700,color:#1f2328
  classDef ok fill:#f6f8fa,stroke:#8c959f,color:#1f2328
  class A,G red
  class L,O yellow
  class F,S,W ok
```

### 🔴 Claude session

Does the actual work: one Claude, one task. It should be started by the **supervisor**, which cleans up after crashes. It isn't, and that causes both problems.

- [ ] **① A crash leaves Claude running.** It uses your subscription and may still change files when you resume.
- [ ] **② A second Ctrl-C doesn't stop Claude at once.** It takes up to 5 seconds.

<details><summary>Prompt for ① and ②</summary>

```text
{{prompt:1}}

Then check the second Ctrl-C (src/orchestrator.ts:90-94): it must kill Claude sessions and checks at once. Add a test for it.
```
</details>

### 🔴 Gate

Runs the checks. Claude never judges its own work; the gate does.

- [ ] **③ A stuck check can hang forever.** You can set a time limit, but it is ignored.

<details><summary>Prompt for ③</summary>

```text
{{prompt:3}}
```
</details>

### 🟡 Orchestrator

The part in charge: it runs the steps, retries failures and resumes stopped runs.

- [ ] **④ A finished run can't be started again** until you delete the old one. The spec allows it. *Suggestion: keep it, since the old run may hold unpushed work, and correct the spec.*

<details><summary>Prompt for ④</summary>

```text
{{prompt:4}}
```
</details>

### 🟡 Loader

Reads the flow file and refuses it if something is wrong, before any work starts.

- [ ] **⑤ Some settings are refused on groups of steps.** The spec allows them. *Suggestion: keep it, and write it down.*

<details><summary>Prompt for ⑤</summary>

```text
{{prompt:5}}
```
</details>

### Nothing to do here

**Supervisor** starts other programs and makes sure they stop. **Workspace** gives each piece of work its own copy of the code and merges it when the gate says yes.

<sub>Closes #19 · 16 sub-issues, all checks passed · 4 minor points, the full review and the naming audit are in the first comment</sub>
