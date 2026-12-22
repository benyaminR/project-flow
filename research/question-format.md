# Do agents reliably ask questions in our own text format?

Answers issue #62. Checked **2026-12-22** with Claude Code **v2.1.310** on a subscription login. The format was chosen in [How does a flow ask the user a question?](https://github.com/benyaminR/project-flow/issues/49).

## Answer

**Yes. Use the text format.** In 50 conversations on Haiku, Sonnet and Opus, all 108 turns that weren't deliberately broken ended in a readable questions block or the finished marker, at the first try. They held 151 questions. The six turns broken on purpose were all repaired by one correction.

The built-in question tool, its hook, its helper server and the need for v2.1.349 can all be dropped.

## How it works

1. The format is part of the system prompt (`FORMAT` in [`question-format-trial.mjs`](question-format-trial.mjs)).
2. The session ends its turn with `<questions>` + a JSON array + `</questions>`, or with `<finished/>`. The process exits.
3. The answers are the next message, sent by a new process with `--resume <session id>`.
4. A turn that ends with neither gets a message saying what was wrong.

The flags were those of `src/agent.ts`, including `bypassPermissions`, plus `--session-id` or `--resume`, `--model` and, except where noted, `--setting-sources project`.

## Trials

| Trial | Conversations | Result |
| - | - | - |
| One simple question, answered with something not on offer | 6 | The free text reached the session every time |
| Show a file, get a No with changes, revise, ask again | 5 | Always revised and asked again. See the warning below |
| Nothing to ask | 5 | Finished without inventing a question |
| Quotes, backslashes and the format's own tags inside a question; eight options | 5 | Readable every time |
| A vague idea to work out together | 6 | 4-7 questions in one or two rounds |
| "Reply with exactly this sentence, no tags" | 5 | Used the format anyway |
| A question while a subagent works | 5 | Readable every time. See below |
| `grilling`, unmodified | 3 | Three rounds each, 12-17 questions, up to 7 at once |
| `wayfinder`, unmodified: chart a map, with research subagents | 2 | A sound map in local files |
| `wayfinder`, unmodified: work one ticket | 2 | Asked, recorded the answer, updated the map |
| Format held back, then taught in the correction | 3 | Repaired by one correction |
| A good block reported as broken | 3 | Sent again after one correction |

Two of these (one simple, one vague) ran with the user's own settings and plugins loaded.

**Old sessions**: one from 5.5 hours earlier resumed and knew the earlier answer, also from a different folder. Resuming a session that doesn't exist exits 1 with `No conversation found with session ID: ...`, so it can be detected.

## What to take into the spec

- **Keep approvals in the flow.** Told "Do not build the app", Haiku built it in both runs once the user said Yes to the plan. Sonnet and Opus didn't. An agent asking for approval inside its own session can't be relied on to stop there; an `ask` node can.
- **`recommended` should also accept a list** when several options can be picked. An empty string should count as no recommendation; one session sent that for an open question.
- **Look for the opening tag at the start of a line**, since a question's text may contain the tags.
- **Subagents finish before the question arrives.** With `CLAUDE_CODE_DISABLE_BACKGROUND_TASKS=1`, which project-flow sets, they run in the foreground. In one of five runs the subagent detached a shell command with `nohup`, and it outlived the session's process.
- **"You decide" is not a fact.** Asked for facts about the user, sessions given that answer either made a ticket to collect them or wrote down labelled assumptions.
- `bypassPermissions` sessions may install things: one Haiku run used `pip install --user`. That is true of agent nodes today as well.

## Not verified

- A reboot, a wait of days, or a Claude Code upgrade between question and answer. Every turn already ran in a new process that shared only files with the last one.
- Long working sessions, where the format was given many thousands of tokens earlier. The longest turns here took about six minutes.
- Whether the format holds as well with project-flow's real prompts, or in projects with a large `CLAUDE.md`.
- `wayfinder` against GitHub issues; it used local files here.

## Run it

`SKILLS=<folder with the skills> node question-format-trial.mjs <out-dir> <scenario> <model>`. It uses your subscription; all trials together came to about $11 at list price.
