// A scripted stand-in for the user's `claude` CLI, put first on PATH by `TestRepo`.
// It reads its script from `$FAKE_CLAUDE_DIR/script.json` and appends every session it is asked
// to run (argv, cwd, prompt, the env it cares about) to `$FAKE_CLAUDE_DIR/calls.jsonl`.
// The nth session plays `sessions[n]`; past the end of the list it plays the last one.
// A session started with `--resume <id>` plays the next entry too, under the session id it resumes.
import { spawn, spawnSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

export interface FakeSession {
  /** Files to write in the session's working directory, path → content. */
  writes?: Record<string, string>
  /** Tool calls to report, as stream-json `tool_use` blocks; `__WORKTREE__` in an input becomes the session's cwd. */
  tools?: { name: string, input: Record<string, unknown> }[]
  /** The final result: `success` by default. */
  result?: 'success' | 'failure'
  /** The final result text. */
  text?: string
  /** The number of turns the result reports. */
  turns?: number
  /** Report a rejected usage limit that resets at this time (epoch seconds), then fail. */
  usageLimit?: { resetsAt: number }
  /** Report the overage as rejected while the usage limit itself still allows the session. */
  isOverageRejected?: boolean
  /** A shell command to run in the session's cwd, with the prompt in `$FAKE_CLAUDE_PROMPT`: its stdout is the result text, and a non-zero exit a failure result. */
  run?: string
  /** Hang until killed, with a child process in the same group (its pid goes to `hang-<n>.pid`). */
  isHanging?: boolean
  /** With `hang`: ignore TERM, so only KILL ends the session. */
  isTermIgnored?: boolean
  /** Started with `--resume`: the session it continues no longer exists, as `claude` says of a lost one. */
  isSessionLost?: boolean
}

export interface FakeScript {
  /** `claude auth status` reports logged out. */
  isLoggedOut?: boolean
  sessions?: FakeSession[]
}

export interface RecordedSession { argv: string[], cwd: string, prompt: string, env: Record<string, string | undefined> }

const dir = process.env.FAKE_CLAUDE_DIR
if (!dir) throw new Error('fake claude: FAKE_CLAUDE_DIR is not set')
const scriptPath = join(dir, 'script.json')
const script: FakeScript = existsSync(scriptPath) ? JSON.parse(readFileSync(scriptPath, 'utf8')) : {}
const argv = process.argv.slice(2)

if (argv[0] === 'auth' && argv[1] === 'status') {
  console.log(JSON.stringify({ loggedIn: !script.isLoggedOut, authMethod: script.isLoggedOut ? 'none' : 'claude.ai' }, null, 2))
  process.exit(script.isLoggedOut ? 1 : 0)
}

const callsPath = join(dir, 'calls.jsonl')
const n = existsSync(callsPath) ? readFileSync(callsPath, 'utf8').split('\n').filter(Boolean).length : 0
const prompt = readFileSync(0, 'utf8')
const call: RecordedSession = {
  argv,
  cwd: process.cwd(),
  prompt,
  env: { ...process.env },
}
appendFileSync(callsPath, JSON.stringify(call) + '\n')

const sessions = script.sessions?.length ? script.sessions : [{}]
const session = sessions[Math.min(n, sessions.length - 1)]
const emit = (event: Record<string, unknown>): void => { process.stdout.write(JSON.stringify(event) + '\n') }

/** Runs the PreToolUse hooks of `--settings` for a tool call, as `claude` does; returns the reason when one denies it. */
function runHooks(name: string, input: unknown): string | undefined {
  const settings = argv.includes('--settings') ? JSON.parse(argv[argv.indexOf('--settings') + 1]) : {}
  for (const { matcher, hooks } of settings.hooks?.PreToolUse ?? []) {
    if (matcher !== name) continue
    for (const { command } of hooks) {
      const { stdout } = spawnSync('sh', ['-c', command], { input: JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: name, tool_input: input }), encoding: 'utf8' })
      const decision = stdout ? JSON.parse(stdout).hookSpecificOutput : undefined
      if (decision?.permissionDecision === 'deny') return decision.permissionDecisionReason
    }
  }
  return undefined
}

const resumed = argv.includes('--resume') ? argv[argv.indexOf('--resume') + 1] : undefined
if (resumed !== undefined && session.isSessionLost) {
  process.stderr.write(`No conversation found with session ID: ${resumed}\n`)
  process.exit(1)
}
emit({ type: 'system', subtype: 'init', cwd: process.cwd(), session_id: resumed ?? `fake-${n}`, tools: ['Bash', 'Read', 'Edit', 'Write'] })
for (const [i, tool] of (session.tools ?? []).entries()) {
  const input = JSON.parse(JSON.stringify(tool.input).replaceAll('__WORKTREE__', process.cwd()))
  emit({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: `tool-${i}`, name: tool.name, input }] } })
  emit({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: `tool-${i}`, content: runHooks(tool.name, input) ?? 'ok' }] } })
}
for (const [path, content] of Object.entries(session.writes ?? {})) {
  mkdirSync(dirname(join(process.cwd(), path)), { recursive: true })
  writeFileSync(join(process.cwd(), path), content)
}
if (session.isOverageRejected) {
  emit({ type: 'rate_limit_event', rate_limit_info: { status: 'allowed', rateLimitType: 'five_hour', overageStatus: 'rejected', overageDisabledReason: 'org_level_disabled' } })
}
if (session.isHanging) {
  if (session.isTermIgnored) process.on('SIGTERM', () => {})
  const child = spawn('sleep', ['600'], { stdio: 'ignore' })
  writeFileSync(join(dir, `hang-${n}.pid`), String(child.pid))
  setInterval(() => {}, 1000)
} else if (session.usageLimit) {
  emit({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', rateLimitType: 'five_hour', resetsAt: session.usageLimit.resetsAt } })
  emit({ type: 'result', subtype: 'success', is_error: true, result: 'Claude AI usage limit reached', num_turns: session.turns ?? 1, duration_ms: 10 })
  process.exit(1)
} else {
  let ok = session.result !== 'failure'
  let text = session.text ?? 'done'
  if (session.run !== undefined) {
    const r = spawnSync('sh', ['-c', session.run], { encoding: 'utf8', env: { ...process.env, FAKE_CLAUDE_PROMPT: prompt }, stdio: ['ignore', 'pipe', 'inherit'] })
    ok = r.status === 0
    text = session.text ?? r.stdout.trim()
  }
  emit({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] } })
  emit({
    type: 'result',
    subtype: ok ? 'success' : 'error_during_execution',
    is_error: !ok,
    result: text,
    num_turns: session.turns ?? 1,
    duration_ms: 10,
    total_cost_usd: 0.42,
  })
  process.exitCode = ok ? 0 : 1 // not process.exit: a long result would be cut before stdout drains
}
