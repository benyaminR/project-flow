// Throwaway proof for issue #41: a `claude -p` session asks a structured question, its process ends,
// and a later process supplies the answer and the same session carries on.
//
//   node interactive-sessions-proof.mjs ask    <dir> [prompt]   start a session, stop at its first question
//   node interactive-sessions-proof.mjs answer <dir> [text]     answer the pending question, run to the next one or the end
//
// The two commands share only the files in <dir> and the transcript Claude Code keeps. Use a folder outside any
// repo. Skills in <dir>/.claude/skills are available. Needs a logged-in `claude`; uses its subscription.
// Environment: MODEL (default haiku), PLAIN=1 to leave out the instruction to use AskUserQuestion.
//
// `hook` and `host` are not for you: Claude Code starts them (see `flags`).
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'

const SELF = fileURLToPath(import.meta.url)
const TIMEOUT_MS = 180_000
const ASK_WITH_TOOL = 'The user sees only what you send through the AskUserQuestion tool. Put every question to them with it, never in plain text.'
const DEFAULT_PROMPT = 'Ask me one question: which codename to use, with the options "Falcon" and "Heron". Then reply with exactly: CODENAME=<my answer>.'

const [command, dirArg, text] = process.argv.slice(2)
const dir = dirArg && resolve(dirArg)
const readJson = (name) => JSON.parse(readFileSync(join(dir, name), 'utf8'))
const writeJson = (name, value) => writeFileSync(join(dir, name), JSON.stringify(value, null, 2))

/** PreToolUse hook: allow the call if the app has stored an answer for it, else defer it, which ends the turn. */
async function hook() {
  let raw = ''
  for await (const chunk of process.stdin) raw += chunk
  const { tool_use_id, tool_input } = JSON.parse(raw)
  const stored = existsSync(join(dir, 'answer.json')) ? readJson('answer.json') : null
  const decision = stored?.toolUseId === tool_use_id
    ? { permissionDecision: 'allow', updatedInput: { ...tool_input, answers: stored.answers } }
    : { permissionDecision: 'defer' }
  console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', ...decision } }))
}

/** Permission host: `-p` offers AskUserQuestion only when one exists. This one denies whatever reaches it. */
function host() {
  const tool = { name: 'decide', description: 'Answers permission prompts', inputSchema: { type: 'object' } }
  createInterface({ input: process.stdin }).on('line', (line) => {
    const { id, method, params } = JSON.parse(line)
    if (id === undefined) return
    const result = method === 'initialize'
      ? { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'host', version: '0' } }
      : method === 'tools/list' ? { tools: [tool] }
      : method === 'tools/call' ? { content: [{ type: 'text', text: JSON.stringify({ behavior: 'deny', message: 'Not allowed in this trial.' }) }] }
      : {}
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\n')
  })
}

function flags() {
  const quote = (s) => `'${s.replaceAll("'", `'\\''`)}'`
  const settings = {
    hooks: { PreToolUse: [{ matcher: 'AskUserQuestion', hooks: [{ type: 'command', command: [process.execPath, SELF, 'hook', dir].map(quote).join(' ') }] }] },
  }
  return [
    '-p', '--output-format', 'stream-json', '--verbose',
    '--model', process.env.MODEL ?? 'haiku',
    '--permission-mode', 'manual',
    '--tools', 'AskUserQuestion,Skill',
    '--setting-sources', 'project',
    '--settings', JSON.stringify(settings),
    '--strict-mcp-config', '--mcp-config', JSON.stringify({ mcpServers: { host: { command: process.execPath, args: [SELF, 'host', dir] } } }),
    '--permission-prompt-tool', 'mcp__host__decide',
    ...(process.env.PLAIN ? [] : ['--append-system-prompt', ASK_WITH_TOOL]),
  ]
}

function claude(extraFlags, prompt) {
  // Inherited Claude settings (an API key, or those of a session that started this script) must not reach the child.
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(CLAUDE|ANTHROPIC_)/.test(k)))
  return new Promise((done, fail) => {
    const child = spawn('claude', [...flags(), ...extraFlags], { cwd: dir, env, timeout: TIMEOUT_MS, stdio: ['pipe', 'pipe', 'inherit'] })
    const events = []
    createInterface({ input: child.stdout }).on('line', (line) => { if (line.startsWith('{')) events.push(JSON.parse(line)) })
    child.on('error', fail)
    child.on('close', (exitCode) => done({ exitCode, pid: child.pid, events }))
    child.stdin.end(prompt)
  })
}

function report({ exitCode, pid, events }) {
  const init = events.find((e) => e.type === 'system' && e.subtype === 'init')
  const result = events.findLast((e) => e.type === 'result')
  const pending = result?.deferred_tool_use ?? null
  writeJson('events.json', events)
  writeJson('pending.json', pending)
  console.log(JSON.stringify({
    pid, exitCode,
    cli: init?.claude_code_version, apiKeySource: init?.apiKeySource, tools: init?.tools,
    toolCalls: events.filter((e) => e.type === 'assistant').flatMap((e) => e.message.content).filter((b) => b.type === 'tool_use').map((b) => b.name),
    sameSession: result?.session_id === readJson('session.json').id,
    stopReason: result?.stop_reason, isError: result?.is_error, turns: result?.num_turns, listPriceUsd: result?.total_cost_usd,
    permissionDenials: result?.permission_denials?.length,
    pendingQuestions: pending?.input.questions ?? null,
    text: result?.result,
  }, null, 2))
}

if (command === 'hook') await hook()
else if (command === 'host') host()
else if (command === 'ask' && dir) {
  mkdirSync(dir, { recursive: true })
  const id = randomUUID()
  writeJson('session.json', { id })
  report(await claude(['--session-id', id], text ?? DEFAULT_PROMPT))
} else if (command === 'answer' && dir) {
  const pending = readJson('pending.json')
  if (!pending) throw new Error('no question is pending')
  // With no text, take each question's last option.
  const answers = Object.fromEntries(pending.input.questions.map((q) => [q.question, text ?? q.options.at(-1).label]))
  writeJson('answer.json', { toolUseId: pending.id, answers })
  // No prompt: the pending call is what the session carries on from.
  report(await claude(['--resume', readJson('session.json').id], ''))
} else {
  console.error('usage: interactive-sessions-proof.mjs ask|answer <dir> [text]')
  process.exitCode = 2
}
