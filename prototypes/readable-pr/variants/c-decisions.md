## Merge? Not yet.

Three fixes first. If you agree with every suggestion below, copy this one prompt and you're done.

```text
Work through these five gaps in benyaminR/project-flow, spec #19. For each one, first check that it is still real. If it isn't, say why and skip it.

1. Start Claude sessions and gate checks through Supervisor.run, so a crash cleans them up (src/agent.ts:78, src/gate.ts:62).
2. Make a second Ctrl-C kill every child process at once (src/orchestrator.ts:90-94).
3. Apply `timeout` and `defaults.timeout` to gates and for-each blocks (src/orchestrator.ts:400, src/flow.ts:284).
4. Keep refusing to restart a finished run. Correct the spec, no code change.
5. Keep refusing extra settings on blocks. Write it in the spec, no code change.

Add a test for 1, 2 and 3. Keep changes minimal, then run the typecheck, lint and tests.
```

| | What goes wrong | Suggestion | Effort |
|:-:|---|---|:-:|
| 🔴 **1** | **A crash leaves Claude running.** It keeps using your subscription and may still change files. | Fix | Medium |
| 🔴 **2** | **A second Ctrl-C doesn't stop Claude at once.** It takes up to 5 seconds. | Fix with 1 | Small |
| 🔴 **3** | **A stuck check can hang forever.** Your time limit is ignored. | Fix | Small |
| 🟡 **4** | **A finished run can't be started again** until you delete the old one. | Keep, correct the spec | Small |
| 🟡 **5** | **Some settings are refused on groups of steps.** The spec allows them. | Keep, correct the spec | Small |

**Done so far**

- [ ] 1 · Crash
- [ ] 2 · Ctrl-C
- [ ] 3 · Stuck check
- [ ] 4 · Finished run
- [ ] 5 · Group settings

<details><summary>Disagree with one? Prompts one by one</summary>

**1 · Crash**
```text
{{prompt:1}}
```
**2 · Ctrl-C**
```text
{{prompt:2}}
```
**3 · Stuck check**
```text
{{prompt:3}}
```
**4 · Finished run**
```text
{{prompt:4}}
```
**5 · Group settings**
```text
{{prompt:5}}
```
</details>

<details><summary>What is this PR?</summary>

project-flow reads a job from a file and runs it with Claude, from the first step to an open pull request. You can stop and resume it, and work that doesn't depend on other work runs at the same time.

```mermaid
flowchart LR
  F[Flow file] --> C[Claude works] --> G{Checks} -- pass --> M[Merge] --> PR[Pull request]
  G -- fail --> C
```
</details>

<sub>Closes #19 · 16 sub-issues, all checks passed · 4 minor points, the full review and the naming audit are in the first comment</sub>
