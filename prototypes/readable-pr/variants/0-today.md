Closes #19

## Units

- #20 — Walking skeleton: top-level shell nodes
- #21 — Inputs, templates and node properties
- #22 — Agent node on the user's claude CLI
- #23 — Named gates
- #24 — For-each with a dependency graph
- #25 — Retries and handlers
- #26 — Merge node, locks and the last green commit
- #27 — Catch-up on retry
- #28 — Gate path filters
- #29 — Stop, process supervision and the live-run guard
- #30 — Resume
- #31 — Usage limit
- #32 — Dry run
- #33 — logs, runs, run addressing and exit summaries
- #34 — The item × node grid (status and live start)
- #35 — Stone end to end

---

## Spec review

I read the whole spec branch against spec #19 and changed nothing: no code, no commits, no pushes. The most serious finding is that agent sessions are started outside the process supervisor. So when an orchestrator crashes, its `claude` sessions are never cleaned up, and a second Ctrl-C does not kill them at once. Below is the report for the PR body.

---

## Gaps

**1. Stray-agent cleanup does not cover agents.**
> "Live-run pid guard, stray-agent cleanup, process-group kill on stop and timeout." (Invariants)
> "**Process supervisor**: spawns every child in its own process group, records pids in `run.json` … and powers `stop`, the live-run guard and stray-agent cleanup."

`ClaudeCli.run` starts `claude` itself (`src/agent.ts:78`), not through `Supervisor.run`. So agent sessions are never written to `run.json`. `killStrays` (`src/supervisor.ts:62`) only kills what `run.json` lists, so a crashed orchestrator's `claude` sessions keep running after `start`, `resume`, `stop` or `status` finds the crash. Gate checks have the same problem: they go through `runShell` (`src/shell.ts:22`, called from `src/gate.ts:62`).

The crash tests (`test/stop.test.ts:190`, `:214`) only use a hanging shell node, so the suite never sees this.

**2. A second Ctrl-C does not kill agents or gate checks at once.**
> "TERM to agents, KILL after 5 s, exit 130; a second Ctrl-C kills at once"

The signal handler (`src/orchestrator.ts:90-94`) calls `supervisor.stopAll(true)` on the second signal, which only reaches shell nodes. `halt.abort()` and `sessions.abort()` do nothing the second time, so an agent session or a gate check still waits out its 5 s grace. `test/stop.test.ts:112` only covers a shell node.

**3. `timeout` is ignored on gate nodes and on for-each blocks, and `defaults.timeout` is ignored by gates.**
> "I want `defaults.timeout` and a per-node `timeout` … so that a stuck session or command is killed and counted as a failure."
> "Every node and block: `id`, `when`, `retry_from`, `on_failure`, `continue_on_error`, `timeout`."

- **Gate nodes:** the gate branch of `runNode` (`src/orchestrator.ts:400`) never reads `node.timeout` or `flow.defaults.timeout`. `runGate` only uses the gate-level and check-level timeouts. Stone's `baseline` / `unit_gate` / `full_gate` therefore have no timeout except `integration_tests: 15m`, despite `defaults.timeout: 45m`.
- **For-each blocks:** `timeout` is validated (`src/flow.ts:284`) and never used in `runForEach`.

In both cases the key passes validation and does nothing.

**4. Lock blocks and for-each blocks reject keys the spec gives every block.**
Same spec line as above. `LOCK_BLOCK_KEYS = ['id', 'lock', 'nodes']` (`src/flow.ts:93`) rejects `when`, `retry_from`, `on_failure`, `continue_on_error` and `timeout` on a lock block. Any block is refused `retry_from` (`src/flow.ts:166`). The narrowing may be deliberate, but it isn't written down anywhere and contradicts the schema line.

**5. `start` refuses a finished run, not only an unfinished one.**
> "I want `start` to refuse when an unfinished run with that id exists and print the cleanup commands"

`startRun` refuses whenever any `state.json` exists (`src/orchestrator.ts:38-43`), and `test/start.test.ts:~135` asserts this for a `finished` run. So `stone-412` can never be started again without `rm -rf`-ing its run home. This is defensible, since `start --fresh` is out of scope, but it differs from the spec's wording.

**6. Item status `skipped` is never used.**
> "Item status: `pending`, `running`, `done`, `skipped`, `quarantined`"

`ItemStatus` (`src/store.ts:35`) is `pending | running | done | quarantined`. A for-each skipped by `when` creates no items.

**7. The env prefix is a second literal, so a rename is not one line.**
> "the env var prefix (`PROJECT_FLOW_`) to come from one constant, so that a rename is a one-line change."

`envPrefix: 'PROJECT_FLOW_'` (`src/names.ts:9`) is hard-coded instead of being derived from `product`, so a rename touches two lines.

**8. Gate checks don't get `PROJECT_FLOW_DRY_RUN`.**
> "every shell gets `PROJECT_FLOW_DRY_RUN=1|0`"

Shell nodes and handlers get it (`src/orchestrator.ts` shell branch). Gate checks run through `runShell` without it, so in a real run a check script that reads it sees it unset rather than `0`.

**9. The engine-flag collision check is narrow.**
`CLI_FLAGS = ['dry-run', 'plain', 'help']` (`src/flow.ts:374`). It does not catch an input named `no-<x>` next to a boolean input `<x>`, which `parseInputs` (`src/cli.ts:237`) would read as the negation.

## Disagreements

**1. Three process-spawn and kill mechanisms (#22, #23, #29).**
- `Supervisor.run` (`src/supervisor.ts:90`) is used for shell nodes. It records pids and waits until the process group is gone.
- `runShell` (`src/shell.ts:20`) is used for gate checks and `dry_run: run` shells. It records nothing.
- `ClaudeCli.run` (`src/agent.ts:78`) is used for agents. It has its own copy of `KILL_AFTER_MS` (`src/agent.ts:51`) and its own TERM-then-KILL timer.

Each satisfies its own sub-issue, but together they leave the supervisor invariant true only for shell nodes. Gaps 1 and 2 above follow from this split.

**2. The two forms of `lock` run in different worktrees (#26).**
- A node with `lock:` runs in the item worktree.
- The nodes of a lock block run in the run worktree (`src/orchestrator.ts:920`).

Stone needs the second behaviour: `reset` to `{{merge.pre_sha}}` and the full gate after the merge. But the spec's node-contract table says agent, shell and gate nodes run in the "item worktree, or run worktree outside a for-each", and the glossary's **Lock** / **Locked section** entries don't mention a worktree change.

A side effect: a `changed_only` gate inside a lock block diffs the run worktree against `item.start_sha` (`src/orchestrator.ts:403`). Its changed files then include other items' merges, not just this item's.

**3. The flow's structure is read twice.**
The loader builds the typed `Flow`, while the views re-parse the `flow.yaml` snapshot into their own loose `GridNode` shape (`src/views.ts:142`, `:221`). Locked sections are then flattened three separate ways:
- `flatten` (`src/flow.ts:111`)
- the orchestrator's `body` (`src/orchestrator.ts:~840`)
- the grid's `columns` (`src/views.ts:300`)

**4. Two duration validators with different messages.**
- `checkDuration` says "timeout must be a duration like 45m, got …" (`src/flow.ts:522`), used for nodes and defaults.
- `checkRetryAndTimeout` says "timeout must be a duration like 30s, 45m or 2h" (`src/flow.ts:298`), used for gates and checks.

**5. The `events.log` mark set (#33 vs #22/#34).**
Spec story 79 fixes six marks: `start` / `ok` / `fail` / `wait` / `skip` / `stop`. `Mark` adds a seventh, `tool` (`src/store.ts:85`). Tool-call lines therefore go into `events.log`, and `grep` / `logs` show them. The grid filters them out of "recent" (`src/views.ts:250`).

## Scope not asked for

- **Lock blocks switching to the run worktree** (see Disagreement 2). It is a real behaviour rule that exists only in a code comment.
- **Extra validation rules.** These are reasonable, but none of them is in the spec's list of static rules:
  - A handler can't have `retry_from`, `on_failure` or `lock` (`src/flow.ts:156`).
  - A lock and a merge are only allowed inside a for-each.
  - Lock blocks can't be nested.
  - `item_branch` must be unique across items.
  - Run ids and item ids are restricted to safe path characters.
- **`max_runs` accepted everywhere.** It is a common key on every node and on for-each blocks, where it has no effect.
- **`stderr.txt`** in an agent's log folder, alongside the specified `prompt.md`, `transcript.jsonl` and `output.txt`.
- **`status` on a run that has ended** also prints the exit summary (`src/cli.ts:134-136`).
- **Dead scaffolding:** `SUPPORTED` and the "nodes are not supported yet" error (`src/flow.ts:101`, `:225`). All four node types are supported.
- **`dry_run: run` shells run in the developer's own checkout** (`src/orchestrator.ts:544`), on whatever branch they have checked out, not `base`. That is read-only by contract, but it is the one place the "working copy is never touched" rule bends.

## Vocabulary

The code follows `GLOSSARY.md` closely. There is no Unit, step, workflow, profile, engine, mutex, orphan or placeholder in `src/`. The code says "stub", the term the glossary prefers over the spec's own "placeholder" in stories 82–83.

The spec owed the 19 terms in its Further Notes. All of them are present, and the branch adds 24 more (Session, Preamble, Check, Path filter, Stub, Trace, Input, Template, Run id, Run home, Run worktree, Log folder, Item worktree, Locked section, Rescue, Catch-up, Usage limit, Interrupted, Supervisor, Live run, Stray, Continue hint, Grid, Plain stream).

Still missing, though used throughout the code, the grid and the exit summaries:
- **Item**: one entry of a for-each's list, with its `id` / `depends_on` contract.
- **Budget**: a retry target's `max_runs`, charged and uncharged runs, and a "fresh budget" on resume.
- **Last failure**: the failing check id and log tail, or the output tail, handed to retry targets and handlers.
- **Exit summary**: the closing block that gives the status, the next command and the logs path.

Two entries need updating:
- **Lock** / **Locked section** should say that a lock block runs in the run worktree, or the code should stop doing so (Disagreement 2).
- **Supervisor** says it "runs every child process", which is currently only true for shell nodes (Disagreement 1).

---

## Naming audit

I read every added line of the branch (`src/`, `test/`, the `GLOSSARY.md` additions and the config) against `GLOSSARY.md` and the naming rules. I changed no code.

`(wire)` marks a name stored in `state.json`, written to `events.log` or used as a log file name. `status`, `logs` and `runs` read these from another process, so renaming one needs an expand–contract, unless the team accepts breaking v1 run homes, since there are no released runs yet.

### Must fix

**One name for two things: "run home"**
- `src/names.ts:7` `NAMES.runHome` (`.project-flow`), `test/test-repo.ts:144`, `test/inputs.test.ts:51`, `test/stone.test.ts:33`: GLOSSARY says a run home is one run's folder `~/.project-flow/<repo>/<run-id>/`. Here it names the root of all runs, while `src/supervisor.ts:27`, `src/orchestrator.ts:36` and `src/views.ts:21` use `runHome` for the per-run folder. Write `NAMES.homeFolder`.
- `src/store.ts:1`, comment `<run home>/<repo>/<run-id>/`: it uses "run home" for the root. Write `~/.project-flow/<repo>/<run-id>/`.
- `src/store.ts:146,149` `RunStore.dir`: this is the run home, and "Run dir" is an *Avoid* word. Write `runHome`.

**One concept, two words: "interrupted" and "stopped"**
- `src/orchestrator.ts:343,384–389,525,551`: `runNode`, `interrupt()` and `dryRunNode` return `'stopped'` but record the node as `'interrupted'`. GLOSSARY says a node is *Interrupted* and a run is *Stopped*. Write `'interrupted'`.
- `src/supervisor.ts:20` `ChildResult.stopped`: write `isInterrupted`.

**One concept, three words: stop, halt and sessions**
- `src/orchestrator.ts:88` `halt` and `src/orchestrator.ts:278` `RunContext.halt`: write `stopSignal`.
- `src/orchestrator.ts:89,285` `sessions`, an `AbortController`: write `sessionStop`.
- `src/orchestrator.ts:115` `halted()` returns a `StartResult`, not a boolean: write `finishIfStopping`.
- `src/orchestrator.ts:135,145` `stopped` holds that result: write `stopResult`.

**One act, two words: "merge undone" and "merge aborted"** (the act is `git merge --abort`)
- `src/orchestrator.ts:107` event text `· merge undone`, `src/git.ts:103` `undoHalfwayMerge`, `test/stop.test.ts:130` title "is undone". Compare `src/orchestrator.ts:428` "merge aborted" and `src/orchestrator.ts:995` "catch-up aborted". The spec also says "aborted". Write `abortMergeInProgress` and "merge aborted".

**One word for two things: "group"** (a for-each, and a check group in `src/flow.ts:56`)
- `src/orchestrator.ts:132` `groupFailed`. It also holds a reason string, not a boolean, which breaks rule 5. Write `forEachFailure`.
- `src/orchestrator.ts:178` `quarantinedGroups`: write `forEachesWithQuarantine`.
- Test titles `test/for-each.test.ts:147` "the group fails", `test/grid.test.ts:94` "⏸ on the group" and `test/grid.test.ts:201` "in-flight group": write "for-each".

**One concept, two names in two layers**
- `src/views.ts:142` `GridNode` re-declares the flow model. Reuse `TopNode`, `FlowNode` and `LockBlock` from `src/flow.ts`.
- `test/test-repo.ts:29` `alive` and `test/agent.test.ts:217` `alive` copy `src/supervisor.ts:33` `isAlive`. Write `isAlive`.
- "Flow error": `test/dry-run.test.ts:223` says "validation error" and `src/cli.ts:23` / `src/orchestrator.ts:212` say "is not a valid flow", while other titles say "flow error". "Validation" is the GLOSSARY *Avoid* word for Gate. Write "flow error" everywhere.
- `test/for-each.test.ts:103` "has finished its whole body" and `src/git.ts:32` "a finished item's worktree": "finished" is a run status, and an item ends `done`. Write "is done".

**One word for two things: "live"**
- `src/supervisor.ts:25` `Live` (a running child), `src/cli.ts:28` `live` and `src/cli.ts:147` `LiveGrid`. GLOSSARY *Live run* means a run whose orchestrator is alive. Write `RunningChild`, `isRedrawn` and `RedrawnGrid`.

**Name does not match its value or body (rule 5)**
- `src/views.ts:10` `EXIT_CODES.stopped = 130`: a stopped run also exits 75 or 1. The keys also mix statuses with a reason (`'usage-limit'`). Write `stoppedByUser`, `stoppedByUsageLimit` and `crashed`.
- `src/orchestrator.ts:1083` `runExists` returns error lines: write `buildRunExistsErrors`.
- `src/orchestrator.ts:1094` `liveOrchestrator` returns a pid: write `readLiveOrchestratorPid`.
- `src/flow.ts:101` `SUPPORTED` equals `PAYLOAD_KEYS`, yet its comment says "the others are refused for now" and the error at `:225` "not supported yet" can never fire. Remove it, or write the comment to match.
- `src/cli.ts:31` and `src/orchestrator.ts:27,278` `agents` hold one `AgentRunner`: write `agentRunner`.
- `src/orchestrator.ts:27,126` `onEvent` also carries dry-run trace lines (`trace: onEvent`): write `onLinePrinted`.
- `src/store.ts:52` `holds` (wire) holds a lock name: write `heldLock`.

**Booleans must start with `is` or `has`**
- Variables and fields:
  - `src/flow.ts:143` `inForEach`, `inLock`; `:418` `seesFailure` → `isInForEach`, `isInLock`, `isFailureVisible`
  - `src/shell.ts:5,25` and `src/supervisor.ts:18,95` and `src/agent.ts:83` `timedOut` → `hasTimedOut`
  - `src/supervisor.ts:82` `stopping` → `isStopping`
  - `src/supervisor.ts:25,133` `now` → `isImmediate`
  - `src/agent.ts:57` `loggedIn` → `isLoggedIn`
  - `src/agent.ts:100` `stopped` → `isStopped`
  - `src/agent.ts:148` and `src/orchestrator.ts:144` `ok` → `isSuccess`, `isDone`
  - `src/gate.ts:38` `filtered` → `isPathFiltered`
  - `src/orchestrator.ts:28,280` and `src/cli.ts:25` `dryRun` → `isDryRun`
  - `src/orchestrator.ts:348` `continuing` → `isContinuing`
  - `src/orchestrator.ts:588` `together` → `isParallel`
  - `src/orchestrator.ts:675` `stubbed` → `isStubbed`
  - `src/orchestrator.ts:684` `resuming` → `isResuming`
  - `src/orchestrator.ts:791` `stubItem` → `isStubItem`
  - `src/orchestrator.ts:826` `section.block` → `isBlock`
  - `src/orchestrator.ts:838` `green` → `isGreen`
  - `src/cli.ts:53` `acceptFlowChanges` → `isFlowChangeAccepted`
  - `src/cli.ts:88` `follow` → `isFollowing`
  - `src/cli.ts:140` and `src/views.ts:219,255` `color` → `hasColor`
  - `src/views.ts:265` `inFlight` → `isInFlight`
  - `src/store.ts:23` `NodeState.stubbed` → `isStubbed` (wire)
  - `test/fake-claude.ts:23,27,32` `overageRejected`, `hang`, `loggedOut` → `isOverageRejected`, `isHanging`, `isLoggedOut`
- Predicates:
  - `src/git.ts:48` `refExists` → `hasRef`
  - `src/git.ts:52` `branchExists` → `hasBranch`
  - `src/git.ts:64` `mergeInProgress` → `isMergeInProgress`
  - `src/gate.ts:14` `touches` → `isAnyFileMatched`
  - `src/orchestrator.ts:323` `stopping` → `isStopping`
  - `src/orchestrator.ts:583` `runsInDryRun` → `isRunInDryRun`
  - `src/orchestrator.ts:1017` `budgetLeft` → `hasBudgetLeft`
  - `src/cli.ts:116` `running` → `isRunLive`
  - `src/views.ts:312–313` `opens`, `closes` → `isSectionStart`, `isSectionEnd`

**Functions must start with their verb**
- `src/template.ts:16` `references` → `readReferences`
- `src/git.ts:7,13,18,57,113` `git`, `repoRoot`, `repoName`, `defaultBranch`, `changedFiles` → `runGit`, `readRepoRoot`, `readRepoName`, `readDefaultBranch`, `readChangedFiles`
- `src/agent.ts:37` `preamble` → `buildPreamble`
- `src/shell.ts:57` `tail` → `readLastLines`
- `src/store.ts:109` `logFolder` → `buildLogFolderPath`. It also shadows the `logFolder` string field in `src/agent.ts:13`.
- `src/store.ts:116` `Store.event` → `appendEvent`
- `src/orchestrator.ts`:
  - `:22` `runsRoot` → `buildRunsRoot`
  - `:248` `missingWorkspace` → `findMissingWorkspace`
  - `:268` `resumeAt` → `findResumeIndex`
  - `:599` `stubFields` → `buildStubFields`
  - `:612` `itemList` → `parseItemList`
  - `:1036` `dependencyCycles` → `findDependencyCycles`
  - `:1051` `nodeScope` → `buildNodeScope`
  - `:1063` `templateScope` → `buildTemplateScope`
- `src/cli.ts`:
  - `:85` `logs` → `printLogs`
  - `:128` `status` → `printStatus`
  - `:192` `runs` → `printRuns`
  - `:212` `help` → `printHelp`
  - `:140` `gridOf` → `readGrid`
  - `:206` `flowPath` → `resolveFlowPath`
  - `:257` `convert` → `parseInputValue`
- `src/views.ts`:
  - `:12` `exitCode` → `computeExitCode`
  - `:21` `exitSummary` → `buildExitSummary`
  - `:73` `runsTable` → `buildRunsTable`
  - `:122` `traceLine` → `formatTraceLine`
  - `:127` `dryRunExitCode` → `computeDryRunExitCode`
  - `:133` `dryRunSummary` → `buildDryRunSummary`
  - `:219` `runGrid` → `buildGrid`
  - `:296` `itemGrid` → `buildItemRows`
  - `:370` `itemNow` → `describeItemNow`
  - `:264` `topMark` → `computeTopMark`
  - `:413` `topDetail` → `describeTopNode`
  - `:427` `what` → `describeNode`
  - `:209` `nodeElapsed` → `formatNodeElapsed`
  - `:255` `recentLine` → `formatRecentLine`
  - `:275,284` `columnLabel(s)` → `buildColumnLabel(s)`
  - `:407` `runBadge` → `formatRunBadge`
  - `:95,114` `localDateTime`, `localTime` → `formatLocalDateTime`, `formatLocalTime`
  - `:436` `listLength` → `readListLength`
  - `:189` `visible` → `measureVisibleLength`
  - `:186` `uncolored` → `stripColor`
- Tests:
  - `state` in `test/for-each.test.ts:7`, `test/merge.test.ts:5`, `test/locks.test.ts:7`, `test/resume.test.ts:7` and `test/retries.test.ts:5` → `readState`
  - `test/gates.test.ts:9,141,300` `worktreeFile`, `runs`, `ranChecks` → `readWorktreeFile`, `readRunCount`, `readRanChecks`
  - `test/stop.test.ts:17` `sleeperPid` → `readSleeperPid`

**Events are a noun and a past-tense verb**
- `src/agent.ts:16` `onTool` → `onToolCalled`
- `src/gate.ts:30` `onSkip` → `onCheckSkipped`
- `src/store.ts:126` `onTrace` → `onTraced`
- `src/store.ts:147` `onEvent` → `onEventLogged`

**GLOSSARY *Avoid* words**
- `src/orchestrator.ts:516` `CONTINUE_HINT` says "An earlier session on this **task**" ("task" is avoided for Node). Write "on this work".
- `src/orchestrator.ts:727,739` the quarantine reason `blocked by <id>` (wire: `state.json` `reason` and `events.log`), asserted in `test/for-each.test.ts:175,177,198–200,223,250`, `test/grid.test.ts:111` and `test/stone.test.ts:277`. "Blocked" is avoided for Quarantined. The spec's own text says "blocked by X", so the glossary or the spec needs a decision. Write `depends on quarantined <id>`.
- `src/views.ts:384` `queued · after X`, asserted in `test/grid.test.ts:159`. "Queue" is avoided for Lock, and spec #72 uses "queued". Write `pending · after X`.
- "Execution" (avoided for Run): `src/orchestrator.ts:338` "records its execution", `src/store.ts:37` "its own execution of the body", and the title `test/for-each.test.ts:125` "this item's execution". Write "run".
- `test/resume.test.ts:306` "re-runs its node" ("rerun" is avoided): write "runs its node again".
- `test/start.test.ts:108` "stops the run waiting on you". A waiting run is not stopped. Write "leaves the run waiting on you".

### Should fix

- **Wire field names** (all `state.json`):
  - `src/store.ts:11` `SessionRecord.n` → `run`
  - `src/store.ts:17` `uncharged` → `unchargedRuns`
  - `src/store.ts:54` `catchingUpFor` → `catchUpTarget`
  - `src/store.ts:56` `waitingFor` → `awaitedLock`
  - `src/store.ts:62` `RunState.flow` → `flowName`
- **Log file names** (wire): `src/orchestrator.ts:418,494,498` `output.log` is combined output, while `src/agent.ts:150` `output.txt` is the result text. Write `combined.log` for the first.
- **New `events.log` mark** (wire): `src/store.ts:85` `tool`. The spec lists only `start`, `ok`, `fail`, `wait`, `skip` and `stop`, and `test/run-home.test.ts:17` omits it. Add it to the spec and GLOSSARY.
- **"Mark" means three things**: `src/store.ts:85` `Mark` (`events.log`), `src/views.ts:166` `GridMark` and `src/views.ts:365` `ITEM_MARKS`. Write `EventMark`, `CellMark` and `ItemMark`.
- **Grid mark keys that don't say what they mean**: `src/views.ts:173,178,179` `stale` (legend "will run again"), `onfail` and `lock`. Write `willRunAgain`, `handlerRunning` and `waitingForLock`.
- **"Runner"** is avoided for Orchestrator:
  - `src/agent.ts:30` `AgentRunner` is the spec's (#4) name. Write `SessionLauncher`, or record it as an exception in the glossary.
  - `src/shell.ts:1` "Shell runner": write "Shell command".
- **Two result types for one act**: `src/shell.ts:5` `ShellResult` and `src/supervisor.ts:13` `ChildResult`. Write one `CommandResult`.
- **`KILL_AFTER_MS` is declared twice**: `src/supervisor.ts:8` and `src/agent.ts:51`. Import the one in the supervisor.
- **One event-line concept, two names**: `src/store.ts:87` `RunEvent` and `src/store.ts:97` `LoggedEvent`. Write `RunEvent` and `ParsedRunEvent`.
- **Gate result names**:
  - `src/gate.ts:8` `GateResult.check` → `checkId`
  - `src/gate.ts:29` `changed` → `changedFiles`
  - `src/gate.ts:43` `skipAll` → `writeSkippedLogs`
- **`checkNode` is two functions in one file**: `src/flow.ts:188` (shape) and `src/flow.ts:463` (templates). Write `checkNodeShape` and `checkNodeTemplates`.
- **Other names in `src/flow.ts`**:
  - `:380` `spec` collides with the domain's Spec: write `declaration`.
  - `:111` `flatten` → `flattenLockBlocks`
  - `:51` `TopNode` → `TopLevelNode`
  - `:98` `CHECK_ID` and `:509` `DURATION` hold regexes: write `CHECK_ID_PATTERN` and `DURATION_PATTERN`.
- **Names in `src/orchestrator.ts`**:
  - `:342,376` `validate` and `invalid`. "Validation" is a Gate *Avoid* word, and the hook checks a node's output. Write `checkOutput` and `outputError`.
  - `:154` `sources` → `forEachesOverNode`
  - `:829` `red` → `failedNodes`
  - `:831` `leave` → `leaveLockedSection`
  - `:127,287` `resuming` (a Set) → `resumingForEaches`
  - `:126,281` `trace` → `printTrace`
  - `:1135` `Resolved` → `ResolveResult`
  - `:200` and `src/cli.ts:52,86` `given` → `runArg`
- **Names in `src/agent.ts`**:
  - `:22` `AgentResult.result` → `outcome`
  - `:32` `checkLogin()` returns a reason → `readLoginProblem`
  - `:107` `final` → `resultEvent`
  - `:108` `rejection` → `usageLimit`
  - `:165` `summariseTool` → `summariseToolCall`
- **Names in `src/cli.ts`**:
  - `:36` `started` is a `StartResult` here but a timestamp in `src/orchestrator.ts:30`: write `startResult`.
  - `:237` `negated` → `negatedInput`
  - `:160` `changed()` → `scheduleRedraw`
  - `:149` `drawn` → `drawnLineCount`
  - `:1` the header comment lists only start, stop, logs and runs. Add resume and status.
- **Names in `src/views.ts`**: `:341,345` `handler` and `caller` hold an id and a column index. Write `runningHandlerId` and `callerColumn`.
- **Names in `src/supervisor.ts`**: `:138` `record()` → `recordChildren`.
- **Names in `src/git.ts`**: `:33` `removeItemWorktree` also deletes the branch. Write `removeItemWorktreeAndBranch`.
- **"Dir" next to the glossary's "folder"**: `src/names.ts:8` `flowsDir` → `flowsFolder`.
- **The product name, in one constant**:
  - `src/names.ts:9` `envPrefix: 'PROJECT_FLOW_'` doesn't derive from `product`, so a rename takes two lines. Derive it.
  - Tests hard-code the product name: `test/test-repo.ts:45` `pf-test-`, `.project-flow/scripts/` in `test/stone.test.ts`, and the `pf/` branches in `test/inputs.test.ts`.
- **Test vocabulary**:
  - `test/stone.test.ts:11,16,39` call fixture prompts "stub". In GLOSSARY, Stub is a dry-run term. Write "sample".
  - `test/test-repo.ts:81` `claudeCalls()` and `test/fake-claude.ts:36` `FakeCall` record sessions, while `FakeSession` is the script. Write `claudeSessions()` and `RecordedSession`.
  - `test/stop.test.ts:28,68,76` say "process tree" where the code says "process group". Write "process group".
  - Fixture ids `units` and `unit` across the tests: "Unit" is the *Avoid* stem for item branch and worktree. Use `items` outside the Stone-shaped flows.
  - Helpers named for their value, not their action:
    - Flow builders `test/catch-up.test.ts:16,66`, `test/gates.test.ts:70,138,283`, `test/merge.test.ts:38`, `test/grid.test.ts:40` and `test/resume.test.ts:47`: write `buildXFlow`.
    - `test/flow-errors.test.ts:8` `refuses` and `test/inputs.test.ts:48` `refusesToStart` → `assertRefused`
    - `test/catch-up.test.ts:8` and `test/locks.test.ts:10` `until` → `waitForEventCommand`
    - `test/grid.test.ts:9` and `test/stone.test.ts:207` `lines` mean two different things → `splitStatusLines` and `readLines`
    - `test/grid.test.ts:348` `plain` → `stripTerminalCodes`
- **New concepts with no GLOSSARY term**:
  - **Item** (a for-each item, with its fields, `depends_on` and status)
  - **Body** (a for-each's nodes)
  - **Top-level node**
  - **Place**: `src/orchestrator.ts:331`, the spec's "caller's context", so call it **Caller**.
  - **Event** and **`events.log`**, with their marks
  - **Exit summary**
  - **Flow error** and **refused** (exit 2)
  - **Budget** and charged / uncharged runs
  - **Reason**, for both the run and the quarantine
  - **Lock holder**
  - **Discovery**
  - **Flow snapshot**
  - **Tool call summary**, the `now` column's `▸`
  - **Workspace**, the git module

---

Built by `spec-run`. Every Unit passed its gate before it merged, and the full gate passed
again on `spec/19-spec-project-flow-v1-replace-spec-run-wi` after every merge. Each Unit issue was closed at its own merge.
