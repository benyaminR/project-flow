# How an agent node should invoke Claude on a subscription

Answers issue #4. Checked **2026-12-19** against Claude Code **v2.1.310** (local `claude --version`) and `@anthropic-ai/claude-agent-sdk` **0.3.353** (`npm view`). Everything about Claude Code changes quickly, so check again before you build on a detail below.

## Recommendation

**Spawn the developer's installed `claude` binary as a subprocess**, as spec-run does:

```
claude -p --output-format stream-json --verbose \
  --permission-mode bypassPermissions --permission-prompts none \
  --strict-mcp-config [--mcp-config <json>] \
  --model <m> --effort <e> --session-id <uuid> [--max-budget-usd <n>]
```

Put it behind a small `AgentRunner` interface (`run(spec, signal) -> events + result`) so the SDK can replace it later without touching the flow engine. Do **not** use the Agent SDK for the subscription path in v1.

Reasons, briefly:

1. **Terms.** Anthropic's docs explicitly allow an end user signing in to *the unmodified Claude Code binary with their own Claude subscription*. The same docs tell developers building on the Agent SDK to use API keys, and say third parties may not offer claude.ai login for agents built on the SDK. project-flow is a public tool other people will run, so the CLI path is the one the wording plainly covers. See [Terms](#1-subscription-auth-and-whether-it-is-allowed).
2. **No technical loss.** The TypeScript SDK *is* the CLI: it bundles a native Claude Code binary and drives it over the same stream-json protocol. Every field we need (`result`, `total_cost_usd`, `modelUsage`, `rate_limit_event`, `session_id`) arrives on the CLI's stdout too.
3. **Spec-run already works this way**, so porting it carries less risk.

What the SDK would add, and why v1 can skip it: a clean `interrupt()` (the CLI gets nearly the same result from SIGINT), typed messages (we can write the few types we read), and in-process hooks and `canUseTool` callbacks (v1 runs nodes in `bypassPermissions`, so it needs no callbacks).

## Comparison

| Concern | CLI subprocess (`claude -p`) | Agent SDK (`query()`) |
| - | - | - |
| Subscription auth works | Yes. Uses the keychain `/login` or `CLAUDE_CODE_OAUTH_TOKEN`. **Not** with `--bare`. | Yes, technically (it spawns the same binary, which reads the same credentials) |
| Subscription auth permitted for a distributed tool | Covered: "an end user signing in to the unmodified Claude Code binary with their own Claude subscription" | Docs say SDK developers "should use API key authentication" and that third parties may not offer claude.ai login "including agents built on the Claude Agent SDK" |
| Cancel / stop | SIGINT ends the turn cleanly. SIGTERM exits with code 143 and records no result. Kill the process group. | `AbortController`, `interrupt()` (streaming input only), `close()` |
| Result parsing | Last `type:"result"` line on stdout (same shape as `SDKResultMessage`) | Typed `SDKResultMessage` |
| Cost / usage | `total_cost_usd`, `usage`, `modelUsage` on the result (client-side estimate) | Same fields |
| Rate / usage limits | `rate_limit_event` lines, `system/api_retry`, `is_error` + `api_error_status` on the result | Same events, typed as `SDKRateLimitEvent` |
| Per-call model / effort | `--model`, `--effort`, `--fallback-model` | `model`, `effort` options, `setModel()` |
| MCP config | `--strict-mcp-config` + `--mcp-config <file-or-json>` | `strictMcpConfig`, `mcpServers` |
| Permission modes | `--permission-mode` (`acceptEdits`, `auto`, `bypassPermissions`, `manual`, `dontAsk`, `plan`), `--permission-prompts none` | `permissionMode` (`default`, `acceptEdits`, `bypassPermissions`, `plan`, `dontAsk`, `auto`), `canUseTool` |
| Session resume | `--session-id <uuid>`, `--resume <id>`, `--fork-session`; `session_id` on every event | `sessionId`, `resume`, `forkSession`, `continue` |
| Dependency | User's installed `claude` | npm package + per-platform binary (Node >= 18.14) |

## Findings

### 1. Subscription auth and whether it is allowed

- **How the CLI authenticates.** Precedence: cloud provider vars, then `ANTHROPIC_AUTH_TOKEN`, then `ANTHROPIC_API_KEY`, then `apiKeyHelper`, then `CLAUDE_CODE_OAUTH_TOKEN`, then Anthropic profiles, then the subscription `/login`. "In non-interactive mode (`-p`), the key is always used when present." ([Authentication: precedence](https://code.claude.com/docs/en/authentication#authentication-precedence))
  - **Consequence for project-flow:** if a stray `ANTHROPIC_API_KEY` is in the environment, every node silently bills the API. Check `apiKeySource` on the `system/init` event. It reads `"none"` for a claude.ai login (observed locally, and listed in the [SDK reference](https://code.claude.com/docs/en/agent-sdk/typescript)). Warn or refuse when it is anything else, or strip the variable from the child's env.
- **`--bare` cannot use a subscription.** "Claude Code doesn't use your claude.ai login, your Console login, or the `CLAUDE_CODE_OAUTH_TOKEN` variable." ([Headless: bare mode](https://code.claude.com/docs/en/headless#start-faster-with-bare-mode)) The docs say `--bare` "will become the default for `-p` in a future release". **Watch for this.** If it happens, project-flow must opt out of bare mode, or every node fails to authenticate.
- **Headless / CI tokens.** `claude setup-token` mints a one-year OAuth token for `CLAUDE_CODE_OAUTH_TOKEN`, "for CI pipelines, scripts, or other environments where interactive browser login isn't available". It "requires a Pro, Max, Ultra, Team, or Enterprise plan". ([Authentication: long-lived token](https://code.claude.com/docs/en/authentication#generate-a-long-lived-token)) This is Anthropic explicitly allowing scripted use of a subscription.
- **What the terms say:**
  - [Legal and compliance](https://code.claude.com/docs/en/legal-and-compliance#authentication-and-credential-use):
    - OAuth is "designed to support ordinary use of Claude Code and other native Anthropic applications".
    - Developers building products, "including those using the Agent SDK, should use API key authentication".
    - Anthropic does not permit third parties "to offer Claude.ai login into their own applications, or to route requests through Free, Pro, Max, or Ultra plan credentials on behalf of their users", nor to "collect, store, or intermediate Claude.ai credentials".
    - The same page says this does not prevent "an end user from signing in to the unmodified Claude Code binary with their own Claude subscription".
    - The binary "must not be modified" and its auth methods may not be removed.
  - [Agent SDK overview](https://code.claude.com/docs/en/agent-sdk/overview): "Unless previously approved, Anthropic does not allow third party developers to offer claude.ai login or rate limits for their products, including agents built on the Claude Agent SDK."
  - [Consumer Terms](https://www.anthropic.com/legal/consumer-terms) (effective 2025-10-08), section 3: no access "through automated or non-human means ... Except when you are accessing our Services via an Anthropic API Key or where we otherwise explicitly permit it". The documented `-p` mode and `setup-token` "for CI pipelines and scripts" are that explicit permission for Claude Code itself.
  - [Usage policy](https://code.claude.com/docs/en/legal-and-compliance#acceptable-use): "Advertised usage limits for Pro, Max, and Ultra plans assume ordinary, individual usage of Claude Code and the Agent SDK." Heavy parallel fan-out will hit limits sooner, and that is expected.
- **What this means for the design:**
  - project-flow should never read, store, or pass Claude credentials. It runs the user's own `claude`, which uses whatever login the user already has.
  - Don't ship or bundle a binary. Don't add a login flow.
  - The README should say each user runs project-flow with their own subscription, under Anthropic's terms.
  - This is a reading of the published wording, not legal advice. If project-flow ever becomes a hosted service, the answer changes to API keys.

### 2. Cancellation and stop

- **CLI** ([Headless: stop a run](https://code.claude.com/docs/en/headless#stop-a-run-with-sigterm)):
  - SIGTERM exits with code 143. It "leaves the turn that was in progress unfinished and records no result", kills the process trees of running Bash commands, and runs `SessionEnd` hooks.
  - "To end the turn instead, send SIGINT, or call the Agent SDK's `interrupt()`, before you stop the process."
  - Suggested stop sequence: SIGINT, wait a grace period (for example 10 s), then SIGTERM, then SIGKILL the process group. Spawn with `detached: true` so the whole group can be signalled.
  - An interrupted session can be resumed later. `CLAUDE_CODE_RESUME_INTERRUPTED_TURN=1` continues the interrupted turn on resume.
- **SDK** ([TypeScript reference](https://code.claude.com/docs/en/agent-sdk/typescript)):
  - `abortController` cancels.
  - `interrupt()` is "Only available in streaming input mode" and returns a receipt on CLIs at v2.1.205 or later.
  - `close()` "terminate[s] the underlying process".
  - An aborted assistant message carries `aborted: true`.
- **Background work keeps the process alive.** After a turn, `-p` may wait up to 10 min for background commands or subagents (`CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS`). ([Headless: background tasks at exit](https://code.claude.com/docs/en/headless#background-tasks-at-exit)) spec-run sets `CLAUDE_CODE_DISABLE_BACKGROUND_TASKS=1` and `BASH_DEFAULT_TIMEOUT_MS=300000` to avoid this. Keep both.

### 3. Result parsing

- **Result shape.** The `result` event matches `SDKResultMessage`:
  - `subtype`: `success`, `error_max_turns`, `error_during_execution`, `error_max_budget_usd`, or `error_max_structured_output_retries`.
  - Other fields: `is_error`, `api_error_status`, `result`, `num_turns`, `session_id`, `total_cost_usd`, `usage`, `modelUsage`, `permission_denials`, `terminal_reason`, `credential_expires_at`, and `errors[]` on error arms.
  - Source: [SDK reference: SDKResultMessage](https://code.claude.com/docs/en/agent-sdk/typescript)
- **Check `is_error`, not `subtype`.** "If an API error such as a failed sign-in or a rate limit ends the run, `is_error` is `true`. The `subtype` field is still `"success"`." ([Headless: structured output](https://code.claude.com/docs/en/headless#get-structured-output))
- **Take the last result, not the first.** "Find each `result` message by `type`, because a message such as a task notification can follow a result and start another turn." spec-run already scans backwards for the last one.
- **Structured outputs.** `--json-schema` puts the output in `structured_output`. This is useful for nodes that must return machine-readable output, such as a dependency graph from a planning node. It replaces spec-run's "read the last text block" heuristic (`lastText`). Check that the field is present first: it is missing when the model declines.
- **Failures before the run starts.** "Some failures inside the run, such as missing authentication, print as the result on stdout." An invalid flag goes to stderr instead, with a non-zero exit code.

### 4. Cost and usage events

- **What is reported.** `total_cost_usd` is cumulative for the session and includes earlier runs when you resume. `modelUsage[model].costUSD` and token counts are also reported.
- **Estimates only.** These are "client-side estimates, not authoritative billing data". ([Cost tracking](https://code.claude.com/docs/en/agent-sdk/cost-tracking))
- **Subscriptions.** On a subscription the dollar figure is the API list-price equivalent (`costBasis: "list"` observed locally), not money charged. Treat it as a relative "weight" of each node.
- **Budget caps.** `--max-budget-usd` checks against the same estimate, and spend "can pass the cap". ([CLI reference](https://code.claude.com/docs/en/cli-reference))
- **Plan usage rows.** `/usage` sent as a prompt returns a structured `usage_report` (`SDKUsageReport.rate_limits.limits`). A `setup-token` token can't fetch it, because it only has the `user:inference` scope. Not needed for v1.

### 5. Usage-limit and rate-limit signals

- **Documented shape.** `rate_limit_event`: `rate_limit_info.status` is `"allowed" | "allowed_warning" | "rejected"`, plus optional `resetsAt` (Unix seconds), `utilization`, `errorCode: "credits_required"`, and `overageEnabled`. ([SDK reference: SDKRateLimitEvent](https://code.claude.com/docs/en/agent-sdk/typescript))
- **Observed shape.** A local subscription run on 2026-12-19 also carried undocumented fields:

  ```json
  {"type":"rate_limit_event","rate_limit_info":{"status":"allowed","resetsAt":1797693000,
   "rateLimitType":"five_hour","overageStatus":"rejected","overageDisabledReason":"out_of_credits",
   "isUsingOverage":false,"unifiedWindows":{"five_hour":{"utilization":0.02,"resetsAt":...,"status":"allowed"},
   "seven_day":{"utilization":0.01,"resetsAt":...,"status":"allowed"}}}}
  ```

- **Spec-run bug to fix when porting.** `findRejection` treats `overageStatus === "rejected"` as a rejection. The event above has `overageStatus: "rejected"` on a run that was *allowed*: that only means "no usage credits available". So on accounts without overage credits, **any** failed node is mislabelled as rate-limited.
  - Fix: key on `status === "rejected"` only, which is the documented field.
  - Read `rateLimitType` and `unifiedWindows` only as optional extras, since they are undocumented.
- **Other signals:**
  - `system/api_retry` events, with `error` set to `rate_limit` / `overloaded` / `authentication_failed` / ..., and `usage_limit.resets_at` while waiting on a plan limit (needs `CLAUDE_CODE_RETRY_WATCHDOG`, v2.1.348+). ([Headless: handle API retries](https://code.claude.com/docs/en/headless#handle-api-retries))
  - The final result carries `is_error: true` and `api_error_status` (429 for quota).
  - `SDKAssistantMessageError` distinguishes `'rate_limit'` (429 quota) from `'overloaded'` (529).
- **Use for scheduling.** When a node is rejected, pause the scheduler until `resetsAt` (seconds, so multiply by 1000) instead of failing the node. `utilization` and `allowed_warning` can throttle fan-out before the limit hits.

### 6. Per-call model and effort

- `--model <alias|full name>` and `--effort low|medium|high|xhigh|max` (also `ultracode`) apply per process, so each node gets its own setting. Available levels depend on the model.
- `--fallback-model` takes a comma-separated list to use when the primary model is overloaded.
- Source: [CLI reference](https://code.claude.com/docs/en/cli-reference) and local `claude --help`
- The SDK equivalents are the `model` and `effort` options, plus `setModel()` mid-session.
- The init event reports the resolved `model`, which is worth logging per node.

### 7. MCP config

- `--strict-mcp-config` ignores user, project, plugin and claude.ai MCP servers. `--mcp-config` adds only what the node declares.
- spec-run notes each MCP server costs a session about 0.4 GB, which matters with fan-out. Keep strict mode as the default.
- With `--mcp-config` under `-p`, Claude Code waits up to `MCP_TIMEOUT` (30 s) for servers. Invalid entries are silently skipped and listed in `system/init.mcp_server_errors`, so **fail the node when that array is non-empty**. ([Headless: fail CI when an MCP server doesn't load](https://code.claude.com/docs/en/headless#fail-ci-when-a-plugin-or-mcp-server-doesnt-load))
- Without `--bare`, `-p` "runs the hooks in a project's `.claude/settings.json` and connects the MCP servers in its `.mcp.json`, even in a folder you've never trusted". `--strict-mcp-config` covers the MCP half. Hooks from the target repo will still run.

### 8. Permission modes

- **Default changed.** Since v2.1.302, `-p` starts in Manual mode when nothing sets a mode, and calls that need approval are denied. ([Headless: auto-approve tools](https://code.claude.com/docs/en/headless#auto-approve-tools)) An explicit mode is therefore required.
- **`bypassPermissions`** (spec-run's choice) is meant for "Isolated containers and VMs only". Deny rules still apply, "explicit ask rules still prompt", and some actions are never auto-approved. ([Permission modes](https://code.claude.com/docs/en/permission-modes))
- **Add `--permission-prompts none`** (v2.1.259+), so anything that would still prompt is denied instead of waiting for an answer that never comes. Denials show up in `permission_denials` on the result.
- **Safer options per node:**
  - `auto` (a classifier reviews actions)
  - `acceptEdits` + `--allowedTools`
  - `dontAsk`

  Expose mode as a node field, default `bypassPermissions` to match spec-run, and document the risk.

### 9. Session resume

- **Pre-assign the ID.** `--session-id <uuid>` lets project-flow store the session ID before the process starts. Every event also carries `session_id`.
- **Resume or fork.** `--resume <id>` continues a session, works from any directory on the machine, and also accepts a transcript path. `--fork-session` branches it. ([Headless: continue conversations](https://code.claude.com/docs/en/headless#continue-conversations))
- **Possible uses:** retrying a node after a usage-limit pause, or a fix-up node that continues the implementer's session.
- **Don't combine with `--no-session-persistence`.** That flag disables resume, so avoid it on agent nodes.

## Simplifications versus spec-run's `agent.mjs`

- **Prompt passing.** Keep passing the prompt on stdin. It is capped at 10 MB, so write larger prompts to a file.
- **Resume.** Add `--session-id` so a node can be resumed. Spec-run can't resume.
- **Result text.** Replace the "last assistant text" fallback with `--json-schema` + `structured_output` for nodes whose output is consumed programmatically.
- **Rate limits.** Fix the rate-limit check as described in [section 5](#5-usage-limit-and-rate-limit-signals).
- **Run checks.** Add an `apiKeySource` check, an `mcp_server_errors` check, and `--permission-prompts none`.
- **Stopping.** Use SIGINT first, then SIGTERM.

## Sources

- Local `claude --help`, `claude --version` (2.1.310), and one live `claude -p --output-format stream-json --model haiku` run, 2026-12-19
- https://code.claude.com/docs/en/headless
- https://code.claude.com/docs/en/cli-reference
- https://code.claude.com/docs/en/authentication
- https://code.claude.com/docs/en/legal-and-compliance
- https://code.claude.com/docs/en/agent-sdk/overview
- https://code.claude.com/docs/en/agent-sdk/typescript
- https://code.claude.com/docs/en/agent-sdk/cost-tracking
- https://code.claude.com/docs/en/permission-modes
- https://www.anthropic.com/legal/consumer-terms
- `npm view @anthropic-ai/claude-agent-sdk` (0.3.353, engines node >= 18.14.0, per-platform optional binaries)
- Prior art: `~/spec-run/lib/agent.mjs`, `~/spec-run/lib/stream.mjs`
