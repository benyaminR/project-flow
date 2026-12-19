# What does spec-run actually do? — inventory

Resolves issue #2. Feeds the decision *What survives from spec-run?*

**Sources (all primary, read 2026-12-19):** the spec-run checkout — `run.mjs` (orchestrator, ~1,045 lines),
`lib/{agent,errors,gate,git,github,graph,log,precheck,proc,profile,public,resolve-hook,state,stream}.mjs`,
`steps/index.mjs`, `prompts/*.md`, `watch.mjs` + `watch/app.html`, `AGENTS.md`, `test/*` — and Stone's
`.spec-run/profile.mjs` (~870 lines). About 4,100 lines in total; Stone's Profile alone is about 20% of
that. Each row names the file that owns the behaviour. Behaviour is described in prose; nothing is
copied from the sources.

**Legend**

- **Verdict**: **keep** (project-flow needs it to replace spec-run), **simplify** (keep the idea, drop
  machinery), **cut** (leave it out of v1; a flow author can rebuild it, or it is not needed).
- **Cost**: what it costs to build and maintain in project-flow. **S** under a day, **M** a few days,
  **L** a week or more, or a source of ongoing subtle bugs.
- Words in *italics* are spec-run vocabulary. Mapping to project-flow's GLOSSARY: *Profile* → Flow,
  *Step* → Agent node, *Unit* → one fan-out item, *orchestrator* → Orchestrator, *gate* → Gate,
  *Run* → Run.

---

## 0. The shape in one paragraph

spec-run takes one *Spec* GitHub issue, discovers its open *Unit* issues (label + `## Parent` heading),
builds a dependency graph from their `## Blocked by` headings, and fans out: each Unit gets its own git
worktree and branch, runs the Profile's `units.issue` workflow (by default implement → gate → review →
gate, each Step a fresh `claude -p` session), and then queues to merge into one shared *spec branch*.
Merges are serial; each one runs the full gate on the spec branch and is reset if red. A failed Unit
gets up to 3 attempts, then is quarantined with everything downstream of it. After all issue Units,
*Profile Units* run (spec review, naming audit and so on; they produce reports only). Finally the
spec branch is pushed and one pull request is opened or updated, with the reports as its body. Note
that spec-run never merges the PR itself: its "merge queue" is the internal serial merge into the spec
branch.

---

## 1. Invocation and CLI

| Item | What it does | Verdict | Cost | Reason |
|---|---|---|---|---|
| Positional `<spec-issue>` (`run.mjs`) | A positive integer that must be an issue, not a PR | simplify | S | Becomes a flow input (`project-flow run spec-run --spec 262`); the flow, not the core, declares it |
| `--base <ref>` | What the spec branch is cut from; overrides `git.base` | keep | S | Every git-shaped flow needs a base; make it a generic flow input |
| `--concurrency <n>` | Max Units at once (min 1); overrides the Profile | keep | S | Fan-out needs a limit; generic engine option |
| `--effort <level>` | `low…max` for every session; overrides the Profile | simplify | S | Fold into node-level model/effort settings plus one global override |
| `--skip-baseline` | Do not gate the base before fanning out | simplify | S | If the baseline is just a node, skipping is "run from node X" or a flow input, not a core flag |
| `--no-pr` | Build and merge locally, never push or open a PR | simplify | S | A flow input that a `when` on the PR node reads; no special flag |
| `--watch` | Spawn the dashboard and open a browser | cut | S | Replaced by terminal `status` / `logs` (scope says "view from the terminal") |
| `--dry-run` | Print the plan, the resume picture, gate commands, run the precheck hook read-only | keep | M | Matches the "dry run" goal; generalize to "walk the flow, no Claude, no writes" |
| `--help` / usage text | Prints usage; wrong arg count exits 1 | keep | S | Trivial |
| `SPEC_RUN_HOME` env | Root for Run folders (default `~/.spec-run`) | keep | S | Rename to the tool's own home variable; keep the name in one constant (the name will change) |
| `watch.mjs [spec\|run-dir]`, `--work-dir`, `--port` (4310, tries 10 ports), `--open` | Standalone read-only HTTP dashboard with SSE, feed, log and report endpoints | cut | L | 330 lines plus an HTML app; terminal `status`/`logs` cover the stated scope; revisit later |
| No `stop` command | Stopping is Ctrl-C in the foreground process (see §8) | simplify | M | Scope asks for start/stop/view from the terminal; needs a real `stop <run>` that signals a pid file |

## 2. Profile loading and configuration

| Item | What it does | Verdict | Cost | Reason |
|---|---|---|---|---|
| `.spec-run/profile.mjs`, loaded from the checkout you start in (`lib/profile.mjs`) | A JS module, so a branch can carry its own Profile | simplify | M | Becomes a YAML flow file; keep "read from the current checkout" |
| Strict schema validation, all faults at once, unknown keys refused | — | keep | M | Cheap insurance; do it for YAML with a schema library and report every fault |
| `project` (required, `[a-z0-9-]+`) | Run folder key | simplify | S | Derive from the repo name or flow name; optional override |
| `gate(ctx)` (required, a JS function) | See §5 | simplify | L | Largest design question: YAML cannot hold arbitrary JS. See opportunities |
| `units` (`issue` workflow + named Profile Units with `waitsOn`, `when`, `allowedPaths`, `run`) | Per-item workflow and post-fan-out jobs | simplify | M | In a flow, "per Unit" is a fan-out node body and Profile Units are ordinary nodes after a join |
| `install` `{cmd, fallback, lockfile}` or `null`; default `npm ci` when `package-lock.json` exists | Installs dependencies per worktree | simplify | S | Just a shell node at the top of the per-Unit body; the lockfile-hash cache (§6) is an optimization |
| `models` (`default: opus`, per Step name) | Model per Step | simplify | S | Per-node model is a "later" item; v1 can keep one global model plus an optional node override |
| `effort` (default `medium`) | — | simplify | S | Same as models |
| `concurrency` (default 4) | — | keep | S | — |
| `attempts` (default 3) | Per Unit | keep | S | Retry with failure quoted back is core to "gets work done" |
| `timeouts` `{step 5400s, gate 3600s, limitWait 3600s}` | — | simplify | S | Keep a per-node timeout; `limitWait` goes with the rate-limit logic (§7) |
| `github.user` | Precheck asserts `gh` is signed in as this user | cut | S | A personal-machine guard; a flow can add a precheck shell node |
| `git.base` (default `origin/HEAD`), `git.unitBranch`, `git.specBranch` templates with `<project> <n> <id> <slug>` | Branch naming | simplify | S | Keep two templates; drop `<project>` (flow name suffices) |
| `tracker` `{unitLabel: ready-for-agent, parentHeading, blockedByHeading}` | How issues are discovered | keep | S | Needed to read the issue tree; make it inputs of a "discover issues" node |
| `precheck` `{commands, hook}` | Commands that must exit 0; a JS hook returning faults | simplify | M | Commands become shell/gate nodes before the fan-out; the JS hook does not survive YAML (see Stone) |
| Module resolve hook (`lib/resolve-hook.mjs`, `lib/public.mjs`) | Lets a Profile `import` spec-run without installing it | cut | S | Only needed because Profiles are JS; YAML needs no imports |
| Lazy defaults (`applyDefaults`) | Default issue workflow and a `spec review` Unit | simplify | S | Ship one example flow file instead of hidden defaults |

## 3. Discovery and planning (before anything is created)

| Item | What it does | Verdict | Cost | Reason |
|---|---|---|---|---|
| Resolve `owner/repo` from `origin` URL (`lib/github.mjs`) | GitHub only | keep | S | — |
| `gh api user` login check; warns if unauthenticated | — | keep | S | Fold into one precheck |
| Read the Spec issue; fail with an auth hint if unreadable | — | keep | S | — |
| Spec branch name from template + slug of title (40 chars) | — | keep | S | — |
| Discover Units: every open issue (paginated, up to 2,000) with the label and `## Parent #<spec>` (`lib/graph.mjs`) | — | keep | S | Core of replacing spec-run; could use search API instead of listing all open issues |
| Parse `## Blocked by` `#n` references | Builds `waitsOn` inside the run | keep | S | The dependency graph the user asked for |
| Blockers outside the run: fetch each; still-open ones mark the Unit *blocked* | Quarantined up front | keep | S | Prevents building on missing work; one line of logic |
| Re-add already-merged Units from state (closed issues are not discovered) | So reviews and PR body see them | keep | S | Needed for resume correctness |
| Fail if zero Units found | — | keep | S | — |
| Graph build: issue Units keyed by number, Profile Units by name; `waitsOn: "all"` | — | simplify | S | In a flow, "all" is just the join after the fan-out |
| Cycle detection (DFS), fail with the cycle path | — | keep | S | — |
| Levels (depth) for display; issue Units sort before Profile Units | Display only | simplify | S | Nice for `status` / dry run; small |
| Resume detection: a Unit with a recorded worktree whose `.git` and branch still exist resumes | — | keep | M | Resume is in scope (Run lifecycle); keep the rule, it is simple |
| Plan print: levels with ✓ done / ↻ resumes marks | — | keep | S | Same output serves dry run and `status` |
| Describe mode: call `gate` once with recording-only checks to list the commands the prompts show (`lib/gate.mjs`) | Keeps prompts and gate in sync | simplify | S | With a YAML gate the command list is static data; describe mode disappears |
| Live-run guard: `run.json` holds the orchestrator pid; refuse to start if alive | — | keep | S | Needed for `stop` and to avoid two runs on one spec |
| Stray-agent cleanup: kill agent pids left by a dead run (TERM, 3 s, KILL) | — | keep | S | Cheap; prevents zombie `claude` processes |

## 4. Precheck and setup

| Item | What it does | Verdict | Cost | Reason |
|---|---|---|---|---|
| `claude auth status` must say logged in (`lib/precheck.mjs`) | — | keep | S | The subscription is the only provider |
| `gh` user must equal `github.user` | — | cut | S | See §2 |
| Each `precheck.commands` must exit 0 | — | simplify | S | Ordinary shell nodes |
| `precheck.hook(ctx)` with `spec`, `units`, `exists(path)`/`read(path)` at a ref, `log`, `dryRun`; also runs in dry run | — | simplify | M | Generic need: "validate the issues before spending tokens". Could be an agent-free script node; Stone's version is very project-specific |
| Precheck runs on every start, resume too, before any branch is created; faults are all listed | — | keep | S | Good rule |
| Create spec branch at `base` if missing | — | keep | S | — |
| Integration worktree on the spec branch (`<run>/integration`) | Where merges and the full gate run | keep | M | The merge queue needs one place to merge |
| Install in the integration worktree; abort the run on failure | — | simplify | S | Shell node |
| Baseline full gate on the spec branch before fan-out; red aborts with a hint to `--skip-baseline` | — | keep | S | Cheap and it prevents blaming Units for a red base; make it a node |
| macOS notifications (`osascript`) on finish/stop | — | cut | S | Platform-specific nicety |

## 5. The gate

| Item | What it does | Verdict | Cost | Reason |
|---|---|---|---|---|
| Gate is ordinary async code; `ctx.check(name, cmd, {cwd, retryOn, about})` | Parallel via `Promise.all`, ordered via `await` | simplify | L | A YAML gate as a list of checks with optional `needs:` ordering gives the same parallel/ordered shape without JS |
| All red checks reported, not just the first; chained checks after a red do not start | — | keep | S | Good failure messages are what the retry quotes back |
| `retryOn` regex: a check whose output matches runs once more (flaky test hosts) | — | keep | S | Small, and Stone needs it |
| `about` annotation shown in prompts | — | cut | S | Cosmetic |
| `ctx.quick` (Unit gate) vs full (baseline and post-merge) | Stone skips integration tests in quick mode | keep | S | Two gate profiles are a real need; model as `quick: false` on a check, or two gate lists |
| `ctx.diff` (`range`, `files`, `touches(glob)`) for path-scoped checks; full gate's `touches` is always true | Stone runs only the areas a Unit touched | simplify | M | Express as a `paths:` glob list on each check; drop the diff object |
| Own glob matcher (`matchGlob`) | — | simplify | S | Use a standard library |
| One gate at a time machine-wide (gate mutex) | Shared-machine gates time out otherwise | keep | S | A hard-won rule (a recent commit); trivial to keep |
| Per-check log parts joined into one gate log | — | simplify | S | Keep one log per check; simpler |
| Gate crash (code threw) reported as a red `gate()` check | — | cut | S | Disappears with a declarative gate |
| Gate timeout (`timeouts.gate`) | — | keep | S | — |

## 6. Per-Unit fan-out and attempts

| Item | What it does | Verdict | Cost | Reason |
|---|---|---|---|---|
| Scheduler: start ready Units (all `waitsOn` finished) up to `concurrency`; `Promise.race` on completion | — | keep | M | The fan-out over a dependency graph; the core engine feature |
| Deadlock: nothing running and pending Units left → quarantine them "no blocker path can complete" | — | keep | S | — |
| Fresh worktree + branch per Unit, cut from the last *green* spec-branch SHA, not its tip | Never start from a merge still under its gate | keep | S | Subtle but cheap correctness rule |
| Install per worktree (lockfile hash cached only for the integration worktree) | — | simplify | S | Plain shell node; cache optional |
| Workflow = `units.issue(ctx)` for issue Units, `def.run(ctx)` for Profile Units | — | simplify | M | Fan-out node body defined in YAML |
| `ctx` API: `step`, `exec`, `gate`, `keep`, `report`, `log`, plus read-only `spec`, `unit`, `units`, `diff`, `failure`, `attempt`, `maxAttempts`, `gateCommands`, `outputs`, `repo`, `runDir` | — | simplify | M | Becomes node types (agent, shell, gate) and template variables; drop `keep` |
| `ctx.keep(path, {last})`: copy a worktree path into the Run folder, prune to newest N across Runs | Only the design review uses it | cut | S | Stone-only; a shell node can copy files |
| `ctx.report(md, {file})`: a section of the PR body, also written to the Run folder | — | keep | S | The PR body is assembled from node outputs |
| Diff base: an issue Unit sees its own commits; a Profile Unit sees the whole spec branch | — | simplify | S | Two template variables |
| Attempt loop, max `attempts`; each attempt continues in the same worktree | — | keep | M | Core value |
| A retry first merges the last green spec SHA into the Unit branch ("catch-up"); conflicts get a conflict session, else abort and fail the attempt | — | keep | M | Keeps late Units current with earlier merges |
| Failure (`stage`, `detail` up to 4,000 chars) quoted into the next attempt's prompt | — | keep | S | Single most useful retry feature |
| Resumed worktree from an earlier run: next prompt says "continue, read git log" | — | keep | S | — |
| After the workflow: commit leftovers, or with `allowedPaths` commit only matching paths and drop the rest | — | simplify | S | Keep "orchestrator commits"; `allowedPaths` is used by one Stone Unit only |
| Errors: `UnitFailure` (`step`), `GateRed` (`gate`), `RateLimited`; any other throw fails the attempt as "workflow threw" (`lib/errors.mjs`) | — | simplify | S | With YAML nodes, failure kinds are engine-internal; no user-facing error classes |
| A Profile may catch step/gate failures but must rethrow rate limits | — | cut | S | Only needed because workflows are JS |
| Exhausted attempts → status `quarantined`, worktree kept for the next run | — | keep | S | — |
| Quarantine cascades to all downstream Units ("blocked by quarantined X"); unrelated Units go on | — | keep | S | User asked for the dependency graph; this is its failure semantics |
| `when(ctx)` on Profile Units: false → `skipped`, counts as done; evaluated on the integration worktree with the whole spec diff | — | keep | S | Conditional nodes are a basic flow feature |
| Units with no commits merge as a no-op | — | keep | S | — |
| Orchestrator error inside a Unit is caught and quarantines that Unit only | — | keep | S | — |

## 7. Agent sessions (`lib/agent.mjs`, `lib/stream.mjs`)

| Item | What it does | Verdict | Cost | Reason |
|---|---|---|---|---|
| Each Step is a fresh `claude -p` with the prompt on stdin | — | keep | S | The agent node |
| Flags: `--permission-mode bypassPermissions`, `--output-format stream-json --verbose`, `--strict-mcp-config` (no MCP; each server ~0.4 GB), optional `--mcp-config`, `--model`, `--effort`, `--max-budget-usd` (unused) | — | keep | S | Keep; drop budget for v1 |
| Env: background tasks disabled and a 5-min default Bash timeout, because under `-p` a backgrounded command never wakes the session | — | keep | S | Hard-won; must carry over |
| Per-node `mcp` and `env` (Stone's design review uses a headless Chrome MCP) | — | simplify | S | Optional node fields; cheap |
| Prompt written to `<name>.prompt.md`, stream to `<name>.jsonl` | Debugging aid | keep | S | "Read the prompt to see why it did that" |
| Parse the `result` event: ok, subtype, text, cost, turns; last assistant text | — | keep | S | — |
| Session timeout (`timeouts.step`, TERM then KILL after 10 s, whole process group) | — | keep | S | — |
| Orchestrator commits after each Step (`commit: false` to skip); a session never commits | — | keep | S | Core rule (GLOSSARY: Orchestrator commits) |
| Template rendering `{{VARS}}`, unknown var is an error | — | keep | S | — |
| Usage-limit detection from `rate_limit_event` (rejected status) | — | keep | M | Subscription-only means limits will hit |
| Rate limit is not an attempt: one shared reset deadline (+15 s) across Units; wait in 60 s slices up to `limitWait`; unknown reset → give up; 3 rejections per Unit → give up; then stop the run as "usage limit", Units left `pending` | — | simplify | M | Keep "not an attempt" and "stop cleanly, resume later"; drop waiting in-process. Resume covers it |
| Cost and session totals in state | — | simplify | S | Subscription users do not pay per token; keep turns/time only, or keep cost as information |
| `lib/stream.mjs` event summariser (tool name + target) for the dashboard | — | simplify | S | Reuse for a terminal `logs --follow` |

## 8. Merge queue, integration and conflict handling

| Item | What it does | Verdict | Cost | Reason |
|---|---|---|---|---|
| Merge mutex: one Unit merges into the spec branch at a time | — | keep | S | The user's "merge queue" |
| `git merge --no-ff` of the Unit branch in the integration worktree | — | keep | S | — |
| Conflict → one conflict session (prompt: never abort, finish the merge, then run the gate); not retried; leftover merge or dirty tree → abort, reset to pre-merge, fail the attempt | — | keep | M | Without it parallel Units collide constantly |
| Reinstall in the integration worktree after each merge (skipped if lockfile hash unchanged) | — | simplify | S | Shell node; cache optional |
| Full gate on the spec branch after every merge; red → hard reset to the pre-merge SHA | "The spec branch is never left red" | keep | M | Core guarantee; but it serialises gates, see opportunities |
| `greenSha` advances only after a green full gate | New Units start from it | keep | S | — |
| On merge: record `merged` + SHA, remove the worktree, delete the Unit branch | — | keep | S | — |
| On merge: comment on the Unit issue and close it | Spec closes via `Closes #spec` in the PR | keep | S | Tracker hygiene |
| Comment/close failures only warn | — | keep | S | — |

## 9. Profile Units (post-fan-out reviews) and built-in Steps

| Item | What it does | Verdict | Cost | Reason |
|---|---|---|---|---|
| `implement` Step: TDD skill, seams only from the Spec's `## Testing Decisions`, no commits/push/branch changes, "no human to ask", fails if it made no commits (`steps/index.mjs`, `prompts/implement.md`) | — | keep | S | The main agent node; prompt becomes a reusable prompt file |
| `review` Step: code-review skill against the Unit's base, then fix; "don't run the gate, the gate wins over your reading"; retry note tells it its earlier fix is suspect | — | keep | S | Proven loop |
| `conflict` Step: core-only, `commit: false` | — | keep | S | See §8 |
| `specReview`: whole branch vs Spec, report only | Default Profile Unit | keep | S | Cheap, catches cross-Unit gaps |
| `architectureReview`: reads a skill file from a hard-coded local plugin-cache path; report only | — | cut | S | Machine-specific path; make it an optional example flow node |
| `namingAudit`: five naming checks against a rules file or GLOSSARY; report only | — | cut | S | Optional example node |
| Report-only wrapper: never fails the PR; failure becomes the section; tree reset and cleaned afterwards; report taken from its heading on | — | simplify | S | One node flag (`report: true` / `continueOnError`) |
| `notes` param per Step (project-specific text) and `READ_FIRST` (AGENTS.md / GLOSSARY.md if present) | — | keep | S | Prompt variables |
| Prompt rules repeated in every prompt: non-interactive, do not commit, stay on branch | — | simplify | S | One shared preamble included by every agent node |
| The four reviews run in parallel after the last merge | — | keep | S | Falls out of the graph |

## 10. Finish: PR and reporting

| Item | What it does | Verdict | Cost | Reason |
|---|---|---|---|---|
| End-of-run summary per Unit (✓ / reason) | — | keep | S | — |
| Outcome "usage limit": exit 1, "re-run after reset" | — | keep | S | — |
| Outcome "units need you": list quarantined Units with worktree and branch, exit 1, no PR | — | keep | S | — |
| `--no-pr`: stop after merges, exit 0 | — | simplify | S | See §1 |
| PR body: `Closes #spec`, Unit list, every report section in order, a footer | — | keep | S | — |
| Push spec branch with upstream | — | keep | S | — |
| Re-run after the PR opened updates the open PR's title and body instead of creating another | — | keep | S | Makes re-runs idempotent |
| Remove the integration worktree after the PR opens | — | keep | S | — |
| No auto-merge of the PR, no GitHub merge queue | — | keep | — | Human review stays the last gate; adding auto-merge is a separate decision |

## 11. Run state and files (`lib/state.mjs`, `lib/proc.mjs`)

| Item | What it does | Verdict | Cost | Reason |
|---|---|---|---|---|
| Run folder `<home>/<project>/<spec>/` with `integration/`, `worktrees/<unit>/`, `logs/`, `run.json`, `state.json`, `<unit>.md` reports, `kept/` | — | keep | S | Drop `kept/` |
| `state.json` atomic write (tmp + rename) under a write mutex | — | keep | S | — |
| State reset if `spec` differs | — | keep | S | — |
| Top-level fields: `spec`, `specBranch`, `startedAt`, `updatedAt`, `graph` (units, levels, after, models, concurrency...), `run` (`startedAt`, `finishedAt`, `outcome`, `baseline`), `totals` (`costUsd`, `sessions`), `final` (stage), `pullRequest`, unused `finalReview`, `finalSessions` | — | simplify | S | Drop `finalReview`/`finalSessions` (dead) and the dashboard-only `graph` copy; keep run/outcome/PR |
| Per-Unit record: `number`/`name`, `status` (`pending`, `running`, `merged`, `skipped`, `quarantined`), `attempts`, `title`, `stage` + `stageSince`, `worktree`, `branch`, `baseSha`, `mergeSha`, `lastFailure` (`stage`, `detail`, `attempt`), `reason`, `report`, `model`, `effort`, `startedAt`, `endedAt`, `history[]` (attempt, slot, model, effort, times, `ok`, `failedStage`, `rateLimited`, `sessions[]` with kind, model, ok, cost, turns, elapsed) | — | simplify | M | Status, attempts, worktree, branch, lastFailure, mergeSha are needed for resume; history is for display |
| `state.json` is the only record of done; only `merged`/`skipped` are skipped on re-run; quarantined Units get a full attempt budget again | — | keep | S | Simple resume rule |
| A closed issue leaves the Run; reopen to rebuild | — | keep | S | — |
| `run.json`: live orchestrator pid and every child pid with label, rewritten on each spawn/exit | — | keep | S | Powers `stop` and stray cleanup |
| Signals: first SIGINT/TERM/HUP sends TERM to all agents, 5 s later KILL and exit 130; second press kills now; children in their own process groups | — | keep | S | Basis for a `stop` command |
| Log naming `<unit>-<slot>-<step>[-n]` where slot is `a<attempt>[r<rejections>]` | — | simplify | S | One folder per node execution is easier to read |
| Coloured, timestamped console log with scopes | — | keep | S | — |

## 12. Failure paths (consolidated)

| Failure | Handling | Verdict | Cost |
|---|---|---|---|
| Profile missing or invalid | Exit 1 with all faults | keep | S |
| Spec issue unreadable / is a PR | Exit 1 with auth hint / error | keep | S |
| No Units found | Exit 1 | keep | S |
| Dependency cycle | Exit 1 with the cycle | keep | S |
| Open blocker outside the run | Unit and downstream quarantined up front | keep | S |
| Another run alive for this spec | Exit 1 (dry run only warns) | keep | S |
| Precheck faults | Exit 1, outcome recorded, nothing built | keep | S |
| Integration install fails | Exit 1 | keep | S |
| Baseline red | Exit 1, hint `--skip-baseline` | keep | S |
| Worktree install fails | Attempt fails at `install` | keep | S |
| Step non-zero exit / error result / timeout | Attempt fails, work committed first | keep | S |
| implement made no commits | Attempt fails | keep | S |
| Unit gate red | Attempt fails with every red check | keep | S |
| `exec` non-zero (unless `allowFail`) | Attempt fails | keep | S |
| Workflow throws anything else | Attempt fails "workflow threw" | simplify | S |
| Catch-up merge conflict unresolved | Merge aborted, attempt fails | keep | S |
| Merge conflict unresolved | Abort + reset to pre-merge, attempt fails | keep | S |
| Integration reinstall fails after merge | Reset to pre-merge, attempt fails | keep | S |
| Full gate red after merge | Reset to pre-merge, attempt fails | keep | S |
| Attempts exhausted | Quarantine + downstream | keep | S |
| Usage limit during any session (incl. conflict) | Not an attempt; work committed; wait or stop run as "usage limit" | simplify | M |
| Usage limit beyond `limitWait` / unknown reset / 3 rejections | Run stops, Units left pending | simplify | S |
| No runnable Units but some pending | Quarantine "no blocker path" | keep | S |
| Orchestrator bug inside a Unit | That Unit quarantined | keep | S |
| Report-only Step fails | Becomes its PR section; never blocks | keep | S |
| Comment/close/state-write failures | Warn only | keep | S |
| Ctrl-C | Agents TERM then KILL, exit 130; re-run resumes | keep | S |
| Unhandled error in `main` | Stack printed, exit 1 | keep | S |

## 13. Stone's Profile (what a real flow adds on top)

| Item | What it does | Verdict | Cost | Reason |
|---|---|---|---|---|
| Gate mirrors the CI workflows: three areas (backend, console, mobile) chosen by path regexes; naming + flaky-test checks; .NET restore → build (warnings to a log) → format + unit tests (+ integration tests only when not quick) → API-client drift checks; console and mobile lint/typecheck/tests; `retryOn` for aborted test hosts | — | simplify | M | Must be expressible: needs per-check `paths`, ordering, `quick`, `retryOn`. Nothing else |
| `.NET` binary located via an env var or home-dir fallback | — | cut | S | A project concern; set in the shell command |
| Precheck `docker info` | — | simplify | S | Shell node |
| Precheck hook "readiness": Spec must have certain sections; no issue may contain TBD/TODO-style markers; referenced prototype files must exist at the ref; every Unit must declare `## Screens` or "No screen change."; each screen's test flow must exist or be planned in the Spec; "Look" checkboxes must name an existing prototype component | — | simplify | M | Valuable idea (fail before spending tokens), but it is Stone's planning convention; a project script node, not core |
| Precheck hook, real runs only: Android SDK image present; a load-test fixture exists in cloud storage, checked by signing a request with locally stored credentials | — | cut | M | Project-specific and touches secrets; belongs in a project script, never in a shared flow |
| `simplify` after review: a complexity scan (ESLint JSON for TS, MSBuild warnings for C#, a fixed rule set) on changed files; up to 2 simplify sessions, each followed by the gate and a rescan; if not clean, reset to the pre-simplify SHA and merge the reviewed code. Never fails the Unit | — | simplify | M | Generalizes to a bounded "agent → gate → check" loop node with "revert on give-up". Worth having as a node pattern |
| Design review Profile Unit (`when` UI files changed or a Unit declares screens; `allowedPaths: docs/design-review/**`): kills other recording processes and simulators/emulators to take over devices; one session with a headless Chrome MCP and a 1-hour Bash timeout records screens on iOS and Android; commits pictures; `ctx.keep` the recordings; destroys the dev env; builds a coverage table; rewrites picture links to the commit | — | cut | L | ~300 lines of Stone- and macOS-specific device control; not something v1 should carry. Keep as a later example |
| Implement/review/naming notes (project vocabulary, seam hints, test filters) | — | keep | S | Just prompt variables in the flow |
| Spec review, naming audit, architecture review in parallel | — | keep | S | Falls out of the graph; two of three optional |

---

## Biggest simplification opportunities

1. **Make the flow declarative and drop the JS escape hatch.** About a third of spec-run exists because
   Profiles are code: the module resolve hook, describe mode, error classes a Profile must rethrow,
   the "workflow threw" path, the `ctx` object, and schema checks on functions. A YAML flow with four
   node types (agent, shell, gate, git/PR) plus `fan_out`, `needs`, `when`, `retries` covers every
   built-in behaviour. Stone's genuinely custom logic (readiness precheck, complexity scan) moves to
   project scripts called by shell nodes.
2. **The gate becomes data.** A list of checks with `run`, `cwd`, `paths` (globs), `needs` (ordering),
   `quick: false`, and `retry_on` reproduces Stone's whole gate, including path-scoped areas and
   parallel/serial structure. This removes `ctx.diff`, `touches`, the custom glob matcher, describe
   mode and gate-crash handling. The prompts read the command list straight from the YAML.
3. **Keep the hard-won rules, cut the machinery around them.** Keep: the orchestrator commits, only
   the gate decides, retries continue in the same worktree with the failure quoted, catch-up merge on
   retry, start from the last green SHA, one gate at a time, serial merge with full gate and reset on
   red, quarantine cascades downstream, rate limit is not an attempt, `-p` env workarounds. These are
   all S-cost; together they are most of spec-run's value.
4. **Replace in-process rate-limit waiting with stop-and-resume.** The shared deadline, 60 s polling,
   `limitWait` and rejection counter are M-cost and hard to test. Detect the rejection, commit, mark
   pending, stop the run with the reset time; `project-flow resume` (or a later run) picks up.
5. **Cut the dashboard.** `watch.mjs` plus `watch/app.html` (and the `graph`/history state that only
   it reads) is the largest piece with no role in the stated scope. `status` and `logs --follow` in
   the terminal, reusing the stream summariser, replace it. Add a real `stop <run>` built on `run.json`.
6. **Leave Stone-specific Units out of v1.** The design review (device takeover, Chrome MCP,
   recordings, `ctx.keep`), the architecture review's hard-coded skill path, and the cloud fixture
   check are L/M-cost and single-project. Ship the default flow as implement → gate → review → gate,
   then a spec review, then the PR. Offer simplify as an optional loop example.
7. **Question the full gate after every merge.** It is the main serialisation point (merge mutex plus
   gate mutex, up to an hour per check). Options worth a decision: gate the spec branch once per batch
   of merges and bisect on red, or trust the Unit gate when the merge was conflict-free and run the
   full gate once before the PR. Keeping it as-is is the safe default for v1.
8. **Trim state to what resume needs.** Per-Unit `status`, `attempts`, `worktree`, `branch`,
   `baseSha`, `mergeSha`, `lastFailure`, `reason`, `report`, plus run `outcome` and `pullRequest`.
   Attempt and session history is optional; `finalReview` and `finalSessions` are dead fields.
