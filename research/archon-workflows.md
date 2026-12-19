# How Archon models workflows

Research for issue #3. It answers: how does Archon (coleam00/Archon) define and run workflows, and what should project-flow v1 borrow or avoid?

**Source snapshot:** Archon `dev` branch at commit [`99f1610`](https://github.com/coleam00/Archon/tree/99f1610d0d0f981afcd390064d66c866912dc61b) (2026-12-19), package version 0.20.2. All links below are pinned to that commit. Abbreviations used in citations:

- **[WL]** [`reference/workflow-language.md`](https://github.com/coleam00/Archon/blob/99f1610d0d0f981afcd390064d66c866912dc61b/packages/docs-web/src/content/docs/reference/workflow-language.md), the full language reference
- **[FW]** [`getting-started/first-workflow.md`](https://github.com/coleam00/Archon/blob/99f1610d0d0f981afcd390064d66c866912dc61b/packages/docs-web/src/content/docs/getting-started/first-workflow.md), the tutorial
- **[LOOP]** [`guides/loop-nodes.md`](https://github.com/coleam00/Archon/blob/99f1610d0d0f981afcd390064d66c866912dc61b/packages/docs-web/src/content/docs/guides/loop-nodes.md)
- **[CONST]** [`.archon/workflow-language-constitution.md`](https://github.com/coleam00/Archon/blob/99f1610d0d0f981afcd390064d66c866912dc61b/.archon/workflow-language-constitution.md)
- **[CLI]** [`reference/cli.md`](https://github.com/coleam00/Archon/blob/99f1610d0d0f981afcd390064d66c866912dc61b/packages/docs-web/src/content/docs/reference/cli.md)
- **[DB]** [`reference/database.md`](https://github.com/coleam00/Archon/blob/99f1610d0d0f981afcd390064d66c866912dc61b/packages/docs-web/src/content/docs/reference/database.md)
- **[CLAUDE]** [`packages/providers/src/claude/provider.ts`](https://github.com/coleam00/Archon/blob/99f1610d0d0f981afcd390064d66c866912dc61b/packages/providers/src/claude/provider.ts)

A note on scale. Archon is now a large product: the `packages/workflows/src` engine alone is about 130k lines of non-test TypeScript, and the language reference runs to 4,670 lines. It covers multiple providers, packs, triggers, an item/attention queue, containers, budgets, metrics, a web console and Slack. Most of that is out of scope for project-flow. The core model underneath is small, though, and it's described below.

## 1. Core idea

Archon states the design rule as **"YAML coordinates. Code computes. Agents judge."** [CONST, FW]. The YAML holds only what the engine has to see to govern a run: ordering, gating, retrying, joining, pausing, sessions, artifacts. Any computation lives inside a node body (`bash:`, `script:` or `prompt:`). The constitution explicitly rejects growing the YAML into an expression language: no parentheses in conditions, no data transforms, no user-defined abstractions. Anything like that goes in a script node [CONST].

A workflow is a **DAG of nodes**. Nodes declare `depends_on`, and nodes with no dependency between them run concurrently [WL "Execution order"]. The old sequential `steps:` format is retired and no longer loads [WL "Workflow fields"].

## 2. YAML schema

Workflows live under `.archon/workflows/<pack>/<workflow>/<workflow>.yaml`. Each one has its own `commands/` (markdown prompts), `scripts/` and `fixtures/` folders, and shared ones sit in `<pack>/.shared/` [WL "File Location", FW].

Required top-level fields are `name`, `description` and `nodes`. Optional ones include `provider`/`model`, `inputs`/`returns` (the workflow's signature), `worktree.enabled`, `mutates_checkout`, `budget`, `resource` (concurrency slot), `persist_sessions` and `requires` [WL "Workflow fields"].

A representative workflow, trimmed from the tutorial [FW]:

```yaml
name: build-change
description: Plan a change, wait for approval, implement, test, fix if red.
inputs:
  test_command: { default: npm test }
nodes:
  - id: plan
    prompt: |
      Write an implementation plan to $ARTIFACTS_DIR/plan.md.
      Brief: $ARGUMENTS
    output_format:
      type: object
      properties: { summary: { type: string } }
      required: [summary]

  - id: approve-plan
    depends_on: [plan]
    wait:
      attention: "$plan.output.summary"
      form: approval

  - id: stop
    depends_on: [approve-plan]
    when: "$approve-plan.output.decision == 'reject'"
    cancel: The plan was rejected.

  - id: implement
    depends_on: [approve-plan]
    when: "$approve-plan.output.decision == 'approve'"
    prompt: Implement the plan in $ARTIFACTS_DIR/plan.md. Notes: $approve-plan.output.text

  - id: test
    depends_on: [implement]
    runtime: bun
    script: |
      const r = Bun.spawnSync(['sh','-c', process.env.INPUTS_TEST_COMMAND ?? '']);
      console.log(JSON.stringify({ passed: r.exitCode === 0, output: r.stdout.toString() }));
    output_format: { type: object, properties: { passed: { type: boolean }, output: { type: string } } }

  - id: fix
    depends_on: [test]
    when: "$test.output.passed == false"
    command: fix-tests          # loads commands/fix-tests.md
    context: fresh
    with: { test_output: $test.output.output }
```

Validation happens at load time and is strict. `archon validate workflows` reports misspelt keys, `when:` references to fields the producer doesn't declare, missing command files, and fields that don't apply to a node type (e.g. `timeout:` on a prompt node) [FW "Validate it"]. Unknown keys get a warning, not a rejection [WL "Unknown Keys Are Reported, Not Rejected"].

## 3. Node types

Each node sets **exactly one** type field [WL "Node Fields"]:

| Field | What it does |
|---|---|
| `prompt` | Inline prompt run by an AI agent session |
| `command` | Agent node whose prompt comes from a markdown command file (`commands/<name>.md`), with `with:` binding named `$INPUTS` |
| `bash` | Shell script, no AI. stdout becomes `$id.output`. Optional `timeout`; never auto-retried |
| `script` | TS/JS via `bun` or Python via `uv`, inline or a named file. stdout becomes `$id.output` |
| `loop` | Repeats one AI prompt until `until_bash` exits 0 or the structured `until_field` is true. Bounded by `max_iterations` |
| `loop_group` | Repeats a sealed sub-DAG (e.g. implement → test → review) until a completion condition holds |
| `wait` | Durable pause: duration, timestamp, external event (with deadline), or an `attention` question for a human |
| `cancel` | Ends the run with a reason string |
| `include` | Inlines another workflow's nodes at load time as a namespaced sub-DAG (composition, one run record) |
| `workflow` | Starts another workflow as a governed child run with its own record, artifacts and cost. This is where `fan_out` lives |

Common fields on every node: `id`, `depends_on`, `when`, `trigger_rule`, `context`, `retry`, `idle_timeout`, `always_run`, `output_type`, `mutates_checkout` [WL "Common fields"]. AI nodes also take `provider`, `model`, `output_format`, `allowed_tools`/`denied_tools`, `mcp`, `skills`, `plugins`, `hooks`, `agents`, `effort`, `maxBudgetUsd`, `systemPrompt` and `settingSources` [WL "AI node options"].

## 4. Data passing between nodes

- **Output references.** `$nodeId.output` is a node's full output string, and `$nodeId.output.field.sub` reads a JSON field when the producer declared `output_format`. References resolve in one pass with no re-scanning, so an output that happens to contain `$x.output` arrives unchanged [WL "`$node_id.output` Substitution"].
- **Structured output.** `output_format` is a JSON Schema, enforced through the Claude SDK's structured output. If a node declares it and returns nothing schema-valid, the node **fails** rather than passing prose along [WL "AI node options", "`output_format` for Structured JSON"]. Archon's guidance is that any decision a later node branches on has to come from a typed field. Comparing a whole free-text AI output in `when:` is **rejected at load** [WL "`when:` Condition Syntax"].
- **Named inputs.** `with:` binds values into a command's or child workflow's `$INPUTS.<name>`. Inside `bash:`/`script:` they arrive as env vars (`INPUTS_TEST_COMMAND`) [WL "Binding Values into Command and Script Nodes", "`$INPUTS` in `bash:`/`script:` nodes"].
- **Shell safety.** In `bash:` bodies, outputs get single-quoted inline. Anything over 32k chars spills to a file under `$ARTIFACTS_DIR` and is injected as `$(cat …)`. The documented idiom is "assign, then quote the variable" [WL caution box].
- **Artifacts.** Each run gets `$ARTIFACTS_DIR`, outside the repo, for files like `plan.md`. `$STATE_DIR` holds state across runs, with no locking [WL "The Artifact Chain", "Cross-Run State"].
- **Built-in variables.** `$ARGUMENTS`/`$USER_MESSAGE` (the run's message), `$WORKFLOW_ID`, `$ARTIFACTS_DIR`, `$LOOP_PREV.<id>.output` (previous loop iteration) [WL, [variables.md](https://github.com/coleam00/Archon/blob/99f1610d0d0f981afcd390064d66c866912dc61b/packages/docs-web/src/content/docs/reference/variables.md)].
- **Agent session context.** `context: fresh` starts a new Claude session, `shared` inherits the prior one in a sequential layer, `same` continues this node's own previous session, and `{ resume: node-id }` forks a named upstream node's session [WL "Common fields"].

## 5. Conditions, joins and loops

**`when:`** is a deliberately tiny expression grammar: `==`, `!=`, numeric `< > <= >=`, `&&`, `||` (with `&&` binding tighter), and **no parentheses**. Only the left-hand side may reference `$node.output[.field]` or `$INPUTS.x`. A non-numeric value given to a numeric operator skips the node (fail-closed). A false `when:` skips the node, and the skip propagates to its dependants [WL "`when:` Condition Syntax"].

**`trigger_rule`** decides whether a node with several upstreams runs: `all_success` (default), `one_success`, `none_failed_min_one_success`, `all_done` [WL "`trigger_rule` Values"]. A node skipped by its own `when:` counts as neither success nor failure, which is how optional gates get joined.

**Loops** come in two kinds, and both keep the outer graph acyclic by wrapping the cycle inside a single node [LOOP]:

```yaml
- id: implement
  loop:
    prompt: Implement the next unfinished story...
    until_bash: "bun run test"   # exit 0 = done (deterministic)
    # or until_field: done       # schema-validated boolean from output_format
    max_iterations: 10           # required; exhausting it fails the node
    fresh_context: true          # new session each iteration ("Ralph" pattern)

- id: fix-loop
  loop_group:
    until_bash: 'r=$test.output; [ "$r" = green ]'
    max_iterations: 5
    nodes:                       # sealed body: depends_on only on siblings
      - id: implement
        prompt: "Last test output: $LOOP_PREV.test.output. Fix what failed."
      - id: test
        bash: 'bun test && printf green || printf red'
        depends_on: [implement]
```

Archon removed the old prose `until: COMPLETE` signal, where the model printed a magic word. Only `until_bash` (a deterministic check) and `until_field` (a typed boolean) remain [LOOP "How It Works"]. That matches project-flow's **Gate** concept: an agent never decides its own success.

**Retry.** AI nodes automatically retry *transient* errors (2 retries, 3 s exponential backoff). `bash:`/`script:` nodes **never** auto-retry, so side effects aren't silently repeated, unless they declare `retry:`. `on_error` can be `transient`, `all` or `schema_unmet` [WL "Retry Configuration"].

## 6. Parallelism and fan-out

- **Implicit parallelism.** Nodes in the same topological layer run at the same time [WL "Execution order"].
- **`fan_out:`** goes on a `workflow:` node (one governed child run per item) or an `include:` node (one composed block per item inside the same run) [WL "Fanning out over a list with `fan_out:`", "Fanning out a composed block"]:

```yaml
- id: pick-files
  bash: git diff --name-only origin/main | jq -R -s -c 'split("\n")|map(select(length>0))'
- id: review-each
  workflow: review-one-file
  depends_on: [pick-files]
  fan_out:
    items: "$pick-files.output"   # must resolve to a JSON array
    as: file                      # child reads $INPUTS.file (also $ARGUMENTS)
    max_parallel: 3               # sliding window, not a count cap
    join: all_done                # default; or all_success
```

- **Output** is a JSON array in *item order*. Failed children appear as `{ archon_failed: true, error, status }` slots [WL "Join semantics"].
- **Independence rule.** Siblings are independent by default. A failing child never cancels its siblings, there is no racing `first_success` join (it's a load error), and isolation is never inferred [CONST "The independence rule", WL "Why there is no racing join"]. With no `isolation: worktree`, children **share the parent checkout** and "agents own coordination of their edits" [WL "Sharing a checkout or choosing isolation"].
- **No dependency graph inside a fan-out.** `items` is a flat list, and nothing lets item B wait for item A within one fan-out. Archon models dependencies **between work items across runs** instead. An item (e.g. `issue-123`) can carry a `depends_on` link to another item, and while the blocker is open, the dependent item's standing is `waiting` and its starts are held ([`item-depends-on.ts`](https://github.com/coleam00/Archon/blob/99f1610d0d0f981afcd390064d66c866912dc61b/packages/workflows/src/item-depends-on.ts)). Triggers and bindings then start the next workflow when an item's state changes.

**Merge queue in Archon** is not an engine primitive. It's a workflow in the (now deprecated) SDLC pack, [`archon-merge-queue.yaml`](https://github.com/coleam00/Archon/blob/99f1610d0d0f981afcd390064d66c866912dc61b/.archon/workflows/sdlc/merge-queue/archon-merge-queue.yaml). A `facts` script gathers PR/CI state, a `judge` agent returns a typed decision (`merge | wait | return | ask`), and a deterministic script merges only if the gate holds: verdict Ready at that head, CI green, head contains base. Serialization comes from the engine admitting **one merge run per item** [[sdlc-operations.md](https://github.com/coleam00/Archon/blob/99f1610d0d0f981afcd390064d66c866912dc61b/packages/docs-web/src/content/docs/guides/sdlc-operations.md)]. PRs are opened through a forge plugin (`archon forge`, e.g. `plugins/forge-github`), not a built-in node [[sdlc README](https://github.com/coleam00/Archon/blob/99f1610d0d0f981afcd390064d66c866912dc61b/.archon/workflows/sdlc/README.md)]. The SDLC pack README says it's being replaced by an external "software factory" plugin.

## 7. Human approval

Approval is a **durable `wait:` node with `attention:`** [WL "Durable waits", "Attention waits"]:

```yaml
- id: approve-plan
  wait:
    attention: "$plan.output.summary"
    form: approval        # message | approval | select | multi_select
```

- The run goes to `paused`, gives up its worker slot and holds no process, so it can be answered minutes or days later and survives restarts.
- The answer comes back as an output: `approval` produces `{ decision: approve|reject, text }`, and `select` produces `{ decision, text, value? }`. **A rejection is an answer, not a cancellation.** The workflow wires `cancel:` with `when: "$gate.output.decision == 'reject'"` if a rejection should end the run.
- Answering goes through `archon workflow answer --ref <run-id>:<occurrence> --choose approve --text "..."` (or the HTTP API, Slack, or the web console). Answering only records the answer. Something else continues the run: a server, `archon workflow wake`, or `archon workflow resume --run <id>` [FW "Run it with a real brief"].
- Other wait kinds: `duration_ms`, `until` (timestamp), and `event` (needs `deadline_ms`, signalled via `POST /api/wait/signal`).

## 8. How Claude Code is invoked

Archon runs Claude through the **Claude Agent SDK** (`@anthropic-ai/claude-agent-sdk`, `query({ prompt, options })`) [CLAUDE; [providers/package.json](https://github.com/coleam00/Archon/blob/99f1610d0d0f981afcd390064d66c866912dc61b/packages/providers/package.json)]:

- The SDK spawns the Claude Code binary. In dev it uses the SDK's bundled native binary, and compiled builds resolve `pathToClaudeCodeExecutable` from `CLAUDE_BIN_PATH` or config [CLAUDE header; [binary-resolver.ts](https://github.com/coleam00/Archon/blob/99f1610d0d0f981afcd390064d66c866912dc61b/packages/providers/src/claude/binary-resolver.ts)].
- **Auth:** the provider accepts `subscription` and `api_key` credential kinds, checking `CLAUDE_CODE_OAUTH_TOKEN`, `ANTHROPIC_API_KEY` and `CLAUDE_API_KEY` [[descriptor.ts](https://github.com/coleam00/Archon/blob/99f1610d0d0f981afcd390064d66c866912dc61b/packages/providers/src/claude/descriptor.ts), CLAUDE]. A claude.ai subscription login is detected from the account info [[native-auth.ts](https://github.com/coleam00/Archon/blob/99f1610d0d0f981afcd390064d66c866912dc61b/packages/providers/src/claude/native-auth.ts)]. So subscription use works through the same SDK path.
- Options passed per node: `cwd` (the run's worktree), `model`, `permissionMode: 'bypassPermissions'`, `systemPrompt` (defaults to the `claude_code` preset), `settingSources` (`project`/`user`, which controls CLAUDE.md, skills and commands), `outputFormat` (from `output_format`), `allowedTools`/`disallowedTools`, `mcpServers`, hooks, and session resume for `context:` [CLAUDE lines ~300–380; [node-config.ts](https://github.com/coleam00/Archon/blob/99f1610d0d0f981afcd390064d66c866912dc61b/packages/providers/src/claude/node-config.ts)].
- The SDK refuses `bypassPermissions` as root, and Archon surfaces that error [CLAUDE].
- **Isolation:** by default each run works in its own **git worktree** on the branch you pass (`--branch feat/x`), so edits stay out of your checkout [FW; [worktrees guide](https://github.com/coleam00/Archon/blob/99f1610d0d0f981afcd390064d66c866912dc61b/packages/docs-web/src/content/docs/guides/worktrees.md)].

## 9. Dry run

`archon workflow dry-run <name>` **simulates the DAG with caller-supplied stub outputs**. It creates no run, worktree, session or provider request [CLI "`workflow dry-run <name>`"; [dry-run.ts](https://github.com/coleam00/Archon/blob/99f1610d0d0f981afcd390064d66c866912dc61b/packages/workflows/src/dry-run.ts)].

- `--stubs stubs.yaml` maps node ids to outputs (scalar or structured, validated against `output_format`). `--stubs-init` scaffolds the file, and `--default-stubs` fills schema-valid placeholders.
- A stub on a `wait` node stands in for the human's answer. With no stub, the simulation stops at `PAUSED`.
- `--exec-code` opts in to running real `bash:`/`script:` bodies and `until_bash` probes while agents stay stubbed.
- Output is a trace per node, `STUBBED | COMPLETED | SKIPPED (reason) | PAUSED | FAILED`, plus each agent node's resolved prompt and model. `--json` gives a pipeable document.
- **Fixtures:** stub files with a `fixture: { expect: completed|failed|paused|cancelled, reached: [...], resolved-text-contains: {...} }` block live in `fixtures/`. `archon workflow test` replays them, as a free regression suite for routing that can run in CI. If a node is reached without a stub, the fixture fails, which is how a test proves a branch stays skipped [FW "Keep the routes as fixtures"].

## 10. Run state and resume

- **Storage:** SQLite by default, Postgres via `DATABASE_URL`, or a pure-file store (`store: files`) with `runs/<id>/log.jsonl` (an append-only event log) plus a derived `run.json` snapshot. Writes use a store-wide lock and an intent file for crash recovery [DB "File storage for CLI workflows"].
- **Lifecycle:** `running → paused | completed | failed | cancelled`. `archon workflow runs`, `get <id> --verbose`, `cancel`, `abandon`, `resume` and `cleanup --days` [WL "DAG Resume on Failure", CLI].
- **Resume is explicit.** `archon workflow resume --run <id>` loads the `node_completed` events, **skips completed nodes and feeds their cached outputs downstream**, and re-runs failed and not-yet-run nodes. `always_run: true` opts a node out of that cache. Plain `run` never resumes implicitly. Crashed `running` rows are not auto-failed [WL "DAG Resume on Failure"].
- **Unknown outcomes.** A failure that may have had a side effect (`outcome_unknown`) blocks any automatic continuation until an operator checks it and resumes or abandons [WL "A failure whose outcome is unknown"].
- **Captured source.** A run captures the workflow and command source it started with, so resume isn't broken by later edits [WL "Choosing between `include:` and `workflow:`"].

## Borrow / avoid for project-flow v1

### Borrow

1. **The rule "YAML coordinates, code computes, agents judge"** and the admissibility test for new YAML features [CONST]. It's the cleanest guard for "deterministic and simple".
2. **A DAG of nodes with `id` / `depends_on`**, implicit parallelism per layer, and exactly one type key per node. Load-time validation that catches unknown fields, bad references and missing prompt files before any tokens are spent.
3. **A small node set:** `agent` (prompt or prompt file), `shell`, `loop` (deterministic `until` check plus `max_iterations`), `approval` (durable pause whose answer is an output), `cancel`. Archon's `bash`/`prompt`/`command`/`loop`/`wait`/`cancel` map onto these directly.
4. **Typed agent outputs via JSON Schema (`output_format`)**, with branching allowed *only* on typed fields, and a node that fails when the schema isn't met. Use the Agent SDK's `outputFormat`.
5. **Loops that only end on a deterministic check (`until_bash`) or a typed boolean**, never on a magic word. Fresh session per iteration as an option. Wrap the cycle in one node so the graph stays acyclic.
6. **Gate as data:** a shell node emits JSON (`{passed, output}`), and `when:` routes on it. That's exactly project-flow's Gate.
7. **Retry asymmetry:** auto-retry transient agent errors, never auto-retry shell or side-effecting nodes unless declared.
8. **Approval = durable pause + answer-as-output.** Rejection is data, and the flow decides whether to `cancel`. Answer via CLI with a ref.
9. **Dry run = stub outputs keyed by node id**, with a trace of STUBBED/SKIPPED/PAUSED and resolved prompts. A stub on an approval node answers it. Optionally run shell nodes for real. Fixtures with `expect`/`reached` turn this into a test suite almost for free.
10. **Resume by replaying an append-only per-run JSONL event log**: skip completed nodes, reuse cached outputs. The file store layout (`runs/<id>/log.jsonl` plus snapshot) needs no database, which suits a v1 CLI.
11. **Invoke Claude via `@anthropic-ai/claude-agent-sdk` `query()`** with `cwd` = a per-run git worktree, `settingSources: ['project','user']` so the repo's CLAUDE.md and skills apply, and subscription auth via the user's existing Claude Code login.
12. **Fan-out over a JSON array from an upstream node**, with `max_parallel` as a sliding window, item-ordered results, and failures as marked slots (`all_done` default).

### Avoid (for v1)

1. **The size.** Multi-provider support, packs and pack settings, bindings and triggers, the item/attention queue, containers, budgets, metrics, the web console, Slack, `include` vs `workflow` composition, session forking (`context: { resume }`), `trigger_rule` variants beyond the default, typed artifacts, `$STATE_DIR`. All of these are later TODOs at most.
2. **Two composition mechanisms** (`include:` and `workflow:` child runs, each with its own fan-out semantics). Pick one, probably none in v1.
3. **Unlocked shared checkouts in fan-out.** Archon lets parallel children write to one checkout and leaves coordination to the agents. That contradicts project-flow's determinism. Give each fan-out item its own worktree and branch.
4. **Bypass permissions by default without saying so.** Archon hard-codes `permissionMode: 'bypassPermissions'`. If project-flow does the same, make it explicit in the flow or config and document it.
5. **A shell-injection-prone substitution model.** Archon needs quoting rules and spill files for `$node.output` inside bash. Prefer passing values to shell nodes as env vars or files only, never by text-splicing into the script.

### Gaps project-flow must fill itself

Archon doesn't give us these as engine primitives, but the v1 scope (and the spec-run replacement) needs them:

- **A dependency graph *within* a fan-out.** Archon's fan-out is a flat list. Its dependency ordering lives between work items across runs (`item-depends-on.ts` plus triggers). project-flow needs `fan_out` over items with per-item `depends_on`, so an item starts when its deps have *merged*, in one run. That's a project-flow-specific node design.
- **Merge queue as a first-class, serialized step.** Archon builds it from a workflow, a forge plugin and per-item run admission. project-flow v1 should have a built-in serialized merge step (rebase on base, re-run the gate, merge, one at a time) feeding back into the dependency scheduler.
- **Opening a PR.** In Archon this goes through a forge plugin. A v1 `pr` node can just shell out to `gh pr create`.
