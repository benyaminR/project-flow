# How the app can hold an interactive planning session on a Claude subscription

Answers issue #41. Checked **2026-12-22** against Claude Code **v2.1.310** (installed) and the online docs, whose changelog is at v2.1.355. Builds on [`claude-invocation.md`](https://github.com/benyaminR/project-flow/blob/research/claude-invocation/research/claude-invocation.md) (issue #4).

Claims are marked **[ran]** (seen in a trial here) or **[docs]** (documented only). Unmarked statements are conclusions.

## Recommendation

**Let the session call Claude Code's own `AskUserQuestion` tool, and use a `PreToolUse` hook that answers `"defer"`.** Claude Code then ends the process and hands the question over as JSON. When the user has answered, start a new process with `--resume`; the same hook now answers `"allow"` with the answers filled in, and the session carries on.

- It fits "wait for hours, across an app restart": nothing runs while the user thinks. The app only has to remember a session ID and the pending question.
- It is still the user's own `claude -p` on their own login, so the terms reading from issue #4 is unchanged. No Agent SDK is needed.
- Anthropic documents it for this purpose: a custom UI that runs `claude -p`, with `AskUserQuestion` as "the typical case" ([Hooks: defer a tool call](https://code.claude.com/docs/en/hooks#defer-a-tool-call-for-later)).

**Require Claude Code v2.1.349 or later** for planning. Older versions handle several question calls in one reply badly (see [Limits](#limits-and-traps)). The installed v2.1.310 works when Claude makes one call at a time.

`grilling` runs this way today, unmodified, given one extra system-prompt line. `wayfinder` should too, but was not run (see [Skills](#can-grilling-and-wayfinder-run-this-way)).

## How it works

```
app: claude -p --session-id <uuid> ...        Claude calls AskUserQuestion
       hook finds no answer    -> "defer"
     process exits 0, last line: {"type":"result","stop_reason":"tool_deferred",
                                  "deferred_tool_use":{"id","name","input":{"questions":[...]}}}
app: saves session ID + deferred_tool_use, draws the questions
     ... hours, restart ...
app: stores the answers under the tool-use ID
     claude -p --resume <uuid> ...            same call, same ID, hook fires again
       hook finds the answer   -> "allow" + updatedInput {questions, answers}
     Claude continues, until its next question or the end
```

Flags needed beyond those `src/agent.ts` passes:

| Flag | Why |
| - | - |
| `--session-id <uuid>`, later `--resume <uuid>` | Continue the same conversation |
| `--settings '{"hooks":{"PreToolUse":[{"matcher":"AskUserQuestion",...}]}}'` | Adds the hook for this run only; no settings file is touched |
| `--permission-prompt-tool mcp__<server>__<tool>` with a matching `--mcp-config` | `-p` offers `AskUserQuestion` "only when it has a permission host" [docs]. The proof uses a 10-line stdio MCP server that denies everything it is asked |

On resume, send **no prompt**. If the answer isn't ready and a prompt is sent, Claude answers the prompt without the tool's result [docs]. Pass the same flags again: `-p --resume` does not restore the permission mode, apart from plan mode under conditions [docs].

## What the proof showed

[`interactive-sessions-proof.mjs`](interactive-sessions-proof.mjs), eight short processes on Haiku in a temporary folder, each with a 3-minute timeout. They had only the `AskUserQuestion` and `Skill` tools, `manual` permission mode, and no user settings. `apiKeySource` was `"none"`, meaning the subscription login. No trial was refused.

| Trial | Result [ran] |
| - | - |
| Ask, exit | Exit code 0, `stop_reason: "tool_deferred"`, question and options in `deferred_tool_use.input` |
| Answer from a new process | Same session. A free-text answer that wasn't among the options ("Kingfisher") reached Claude, which replied `CODENAME=Kingfisher` |
| `/grilling`, unmodified, no extra instruction | Asked its questions as **plain text** and ended normally: nothing for the app to draw |
| `/grilling`, unmodified, plus one system-prompt line | Two questions with options in one call, recommended option first, labelled "(Recommended)" |
| Answer that round | A second structured round that depended on the first round's answers |
| `/grill-me`, which calls `grilling` through the `Skill` tool | Structured question; the nested skill call needed no approval |
| Two `AskUserQuestion` calls in one reply, then answer (2 processes) | Only the last call was reported as pending. After its answer, Claude asked the first one again by itself, in the next process |

The system-prompt line was:

> The user sees only what you send through the AskUserQuestion tool. Put every question to them with it, never in plain text.

Run it yourself with `node interactive-sessions-proof.mjs ask <dir>`, then `... answer <dir> [text]`.

## The question data

From the [hook input reference](https://code.claude.com/docs/en/hooks#pretooluse-input) and [user input guide](https://code.claude.com/docs/en/agent-sdk/user-input#question-format) [docs]; the shape matched in every trial [ran]:

```json
{ "questions": [ { "question": "full text", "header": "max 12 chars", "multiSelect": false,
                   "options": [ { "label": "...", "description": "..." } ] } ] }
```

- One to four questions per call, two to four options each.
- Answers go back as `answers: { "<question text>": "<label or free text>" }`. The app adds its own "Other" box and sends the typed text as the value.
- `response` holds a general reply when the user would rather talk than pick, and replaces the per-question answers [docs]. This suits a "let me explain" box.
- There is no field for the recommendation. Putting it first with "(Recommended)" in the label is only a convention the model followed.
- Option previews (an HTML or Markdown mock per option) are documented only as an SDK setting. I found no CLI flag.

## Mechanisms compared

| Mechanism | Structured questions | Survives process exit | Verdict |
| - | - | - | - |
| **`AskUserQuestion` + `defer` + `--resume`** | Yes, built-in schema | Yes [ran] | **Use this** |
| Own MCP `ask` tool + the same `defer` hook | Yes, our schema | Should: `defer` isn't limited to built-in tools [docs] | The upgrade path if four options or the missing recommendation field gets in the way. Skills must name our tool |
| `--json-schema` + `--resume` with the answers as the next prompt | Yes, our schema, in `structured_output` | Yes [docs] | Runner-up: no hook or MCP server. But every turn must fit the schema, including the final one, and answers arrive as ordinary text |
| Plain text + `--resume` with a reply | No | Yes [docs] | Keep as the fallback, shown as a message with a reply box |
| `--permission-prompt-tool` that returns the answers itself | Yes | No, the process waits for the tool | Only for sessions held open |
| MCP tool that blocks until answered | Yes, our schema | No. A silent stdio call is aborted after 30 minutes unless [`CLAUDE_CODE_MCP_TOOL_IDLE_TIMEOUT`](https://code.claude.com/docs/en/env-vars) is changed [docs] | No |
| MCP elicitation | Yes, form fields | No, the server's call stays open | No |
| `--input-format stream-json` | No, it only carries the user's messages in | No | Useful for live chat. Not needed here |
| Agent SDK `canUseTool` | Yes | No; its docs also point to `defer` for long waits ([user input](https://code.claude.com/docs/en/agent-sdk/user-input)) | No, for the terms reasons in issue #4 |

## Can `grilling` and `wayfinder` run this way?

**`grilling`: yes [ran].** Its text prescribes a Markdown layout for questions, so without an instruction it writes text. Appending the instruction from project-flow is better than editing the skill, because it works for any skill a developer names in a flow. If the skill itself is ever adapted, the changes are:

- Ask each round in **one** `AskUserQuestion` call; split rounds larger than four questions over later turns.
- Give each question 2-4 options, recommendation first. Open-ended questions need plausible options, with "Other" for the real answer.
- Ask the closing "do we have a shared understanding?" through the tool too, so the app sees it as a question and not as the end.

**`wayfinder`: probably, not run.** It is user-invoked only, so the prompt must start with `/wayfinder`, which `-p` supports [docs]. It then calls `grilling` through the `Skill` tool, the pattern `/grill-me` proved. Beyond questions it needs:

- the `gh` commands for its issues, and a permission mode or allow rules that cover them
- research subagents to finish before the process ends. Subagents cannot use `AskUserQuestion` [docs], so only the main session asks

How a deferred question behaves while a background subagent is still running was not tested. `grilling` does this too when it looks up facts, so test it before relying on it.

## Limits and traps

- **Several question calls in one reply.** From v2.1.349 the first deferred call stays pending and Claude is told to repeat the others; that release also fixed a resumed call returning an error when the same reply had made other tool calls ([changelog](https://github.com/anthropics/claude-code/blob/main/CHANGELOG.md)) [docs]. On v2.1.310 the last one was kept and the other came back a turn later [ran].
- **`--permission-prompts none` removes `AskUserQuestion`** ([headless](https://code.claude.com/docs/en/headless#turn-off-permission-prompts-in-unattended-runs)) [docs]. Issue #4 recommended that flag for all nodes; leave it off nodes that may ask. The deny-everything permission host does the same job there.
- **Don't use `dontAsk` mode**, which denies `AskUserQuestion` [docs]. `bypassPermissions`, which `src/agent.ts` uses, does not auto-approve the tool [docs]; the combination with `defer` was not tried.
- **30-day limit.** There is no timeout on a deferred call, but the transcript is deleted after `cleanupPeriodDays`, 30 by default [docs]. The app should handle a session that no longer exists.
- **The system prompt is fixed at the first request.** By default a resume reuses the recorded prompt even if the flags differ (`claude --help`, `--system-prompt-snapshot`), so the instruction must be there from the start.
- **The hook and MCP server must exist on resume.** If a deferred tool is unavailable, the result is `tool_deferred_unavailable` [docs]. App updates must not break paths recorded for a waiting session: build them fresh on each launch, as the proof does.
- **Following the instruction is up to the model.** It did so in every trial that had it, but these were few and short. Hence the plain-text fallback.

## What changes in project-flow

- **`AgentResult` needs a "waiting for an answer" outcome** carrying the session ID and `deferred_tool_use`. Today a deferred run would count as `success` with empty output, because it exits 0 without an error.
- **`AgentRequest` needs** a session ID to start or resume, and whether the node may ask.
- **`buildPreamble` says "nobody will answer a question, so never ask one".** Nodes that may ask need the opposite line.
- **Store the pending question and the answer in the run's files,** keyed by tool-use ID. The hook only reads them, so repeating a resume with the same answer is safe up to the point where the call has run.
- **`timeoutMs` then measures only working time,** because no process runs while the user thinks.
- **It works for any flow:** a node's question is data on the run, not a screen tied to the guided flow.

## Not verified

- A real wait of hours, a reboot, or a Claude Code upgrade between question and answer. The trials resumed within minutes, though always from a new process with only files in common.
- v2.1.349 or later: the trials ran on v2.1.310.
- `bypassPermissions`, `wayfinder`, background subagents, and the own-MCP-tool and `--json-schema` variants.
- Larger models. All trials used Haiku.

## Sources

- Local `claude --help` and the trials above
- Claude Code docs: [hooks](https://code.claude.com/docs/en/hooks), [headless](https://code.claude.com/docs/en/headless), [CLI reference](https://code.claude.com/docs/en/cli-reference), [sessions](https://code.claude.com/docs/en/sessions), [permission modes](https://code.claude.com/docs/en/permission-modes), [environment variables](https://code.claude.com/docs/en/env-vars), [MCP](https://code.claude.com/docs/en/mcp), [subagents](https://code.claude.com/docs/en/sub-agents), [legal and compliance](https://code.claude.com/docs/en/legal-and-compliance)
- Agent SDK docs: [user input](https://code.claude.com/docs/en/agent-sdk/user-input), [TypeScript reference](https://code.claude.com/docs/en/agent-sdk/typescript)
- [Claude Code changelog](https://github.com/anthropics/claude-code/blob/main/CHANGELOG.md): v2.1.85 (hooks can answer `AskUserQuestion`), v2.1.89 (`defer`), v2.1.349 (several deferred calls)
- Skills: `grilling`, `grill-me` and `wayfinder` from mattpocock-skills v1.3.1
