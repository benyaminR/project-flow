> **Your part:** read this once (about 3 minutes), then settle the 5 points in step 3. Three of them should be fixed before you merge.

## 1. What this adds

Until now, the way of working was fixed in one script, spec-run. With this change you write the job down in a file, and project-flow runs it: it hands work to Claude, checks the result, merges what passes and opens a pull request.

```mermaid
flowchart LR
  F[You write<br/>a flow] --> C[Claude does<br/>the work] --> G[Checks run] --> M[Good work<br/>is merged] --> PR[A pull request<br/>opens]
  G -. "failed: try again" .-> C
```

## 2. Four words you'll need

- **Flow**: the file that describes the job.
- **Orchestrator**: the part in charge. It runs the flow step by step.
- **Gate**: a set of checks. Claude never decides that its own work is good; a gate does.
- **Supervisor**: the part that starts other programs and stops them again.

## 3. What to settle

### 1 · A crash leaves Claude running

**Imagine:** your Mac kills project-flow halfway through a run. You resume it an hour later.

**What should happen:** the old Claude sessions are stopped first.

**What happens now:** they are still going, and may be changing the same files as the new ones. The supervisor cleans up after a crash, but Claude is started without telling the supervisor.

**I suggest** starting Claude through the supervisor. That probably solves point 2 as well.

<details><summary>Prompt to fix it</summary>

```text
{{prompt:1}}
```
</details>

- [ ] Settled

### 2 · A second Ctrl-C doesn't stop Claude at once

**Imagine:** something is going wrong and you press Ctrl-C twice.

**What should happen:** everything stops immediately.

**What happens now:** Claude gets up to 5 more seconds.

**I suggest** fixing point 1 and then checking this again.

<details><summary>Prompt to fix it</summary>

```text
{{prompt:2}}
```
</details>

- [ ] Settled

### 3 · A stuck check can hang forever

**Imagine:** a test freezes overnight. You had set a 45-minute limit.

**What should happen:** after 45 minutes it is stopped and counted as failed.

**What happens now:** the limit is accepted and ignored. In the morning the run is still waiting.

**I suggest** applying the limit.

<details><summary>Prompt to fix it</summary>

```text
{{prompt:3}}
```
</details>

- [ ] Settled

### 4 · A finished run can't be started again

**Imagine:** a run finished, and you want to run the same job again.

**What should happen:** the spec says that's fine. Only an unfinished run is protected.

**What happens now:** it refuses until you delete the old run.

**I suggest** keeping this, because the old run may hold work that isn't pushed yet, and correcting the spec.

<details><summary>Prompt to apply it</summary>

```text
{{prompt:4}}
```
</details>

- [ ] Settled

### 5 · Some settings are refused on groups of steps

**Imagine:** you put a time limit on a group of steps that must not run twice at once.

**What should happen:** the spec allows it.

**What happens now:** the flow is refused with an error before anything starts.

**I suggest** keeping the limit and writing it down.

<details><summary>Prompt to apply it</summary>

```text
{{prompt:5}}
```
</details>

- [ ] Settled

## 4. Then merge

All 16 parts passed their checks, alone and together. Four small things can wait and are listed with the full review in the first comment.

<sub>Closes #19</sub>
