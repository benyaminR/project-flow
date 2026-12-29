// Agent sessions: one session of the user's own `claude` CLI each time an agent node runs.
import { spawnSync } from 'node:child_process'
import { createWriteStream, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { buildCheckSettings, listDenyRules, type BlockedCommands } from './blocked-commands.ts'
import type { Supervisor } from './supervisor.ts'
import { CAN_ASK_FORMAT, QUESTIONS_FORMAT } from './questions.ts'

export interface AgentRequest {
  prompt: string
  /** The worktree the session works in. */
  cwd: string
  /** Extra environment for the session, on top of this process's. */
  env?: Record<string, string>
  /** The log folder of this run of the node: `prompt.md`, `transcript.jsonl`, `stderr.txt`, `output.txt` and `refused-commands.jsonl` go here. */
  logFolder: string
  timeoutMs?: number
  /** Called with a one-line summary of each tool call the session makes, as in `Read src/x.ts`. */
  onToolCalled?: (summary: string) => void
  /** Fires when the run stops: the session's process group gets TERM, then KILL after 5 s. */
  signal?: AbortSignal
  /** Starts the session, so that it is recorded and killed like every other child of the run. */
  supervisor: Supervisor
  /** The item and node the session runs for, as recorded in run.json. */
  item: string
  node: string
  /** The session ends its turn with a list of questions, so its preamble teaches the format. */
  writesQuestions?: boolean
  /** The agent may ask rounds of questions while it works, so its preamble teaches the format and `<finished/>`. */
  canAsk?: boolean
  /** The earlier session that `prompt` is the next message of (`claude --resume`), instead of a new session. */
  continuedSessionId?: string
  /** Bash commands the session is refused. */
  blockedCommands?: BlockedCommands[]
  /** Claude Code's rules for the files the session may not change. */
  lockRules?: string[]
  /** Called with a line on each command that was refused, or that went through because the check broke. */
  onCommandRefused?: (text: string) => void
}

export type AgentResult = {
  outcome: 'success' | 'failure' | 'timeout' | 'usage-limit'
  /** When the usage limit resets, if the session said; only with `usage-limit`. */
  resetsAt?: Date
  output: string
  turns: number | null
  durationMs: number
  /** The session's id, which a later request can continue. */
  sessionId?: string
  /** The earlier session it was to continue no longer exists (`No conversation found`). */
  isSessionLost?: boolean
}

/** Starts one agent session and returns its result; the orchestrator holds one for the whole run. */
export interface SessionLauncher {
  /** Null if the user is logged in, else why not. */
  readLoginProblem(): string | null
  run(request: AgentRequest): Promise<AgentResult>
}

/** Appended to every session's system prompt, so no flow can forget or remove it. */
export function buildPreamble(worktree: string, { writesQuestions = false, canAsk = false }: { writesQuestions?: boolean, canAsk?: boolean } = {}): string {
  return [
    canAsk
      ? 'You are running non-interactively, driven by an orchestrator: never use a tool to ask a question. You ask the user only by ending your turn with a round of questions, as below.'
      : writesQuestions
      ? 'You are running non-interactively, driven by an orchestrator: nobody will answer a question while you work, so never use a tool to ask one. Your questions go only in the list that ends your turn.'
      : 'You are running non-interactively, driven by an orchestrator: nobody will answer a question, so never ask one.',
    'Do not commit: the orchestrator commits whatever you change.',
    'Do not push, and do not open pull requests.',
    'Do not defer work to the background: finish all of it before you end, because nothing runs after you exit.',
    `Your worktree is ${worktree}. Work only in it.`,
    'Other sessions and checks run on this machine at the same time. Stop only processes you started, by their process id: `pkill` and `killall` match the others\' too.',
    ...writesQuestions ? ['', QUESTIONS_FORMAT] : [],
    ...canAsk ? ['', CAN_ASK_FORMAT] : [],
  ].join('\n')
}

/** A Bash command a session runs is killed after this long, unless the user's or the node's env sets its own. */
const BASH_DEFAULT_TIMEOUT_MS = '300000'

/**
 * An environment for the `claude` CLI: `env` without `ANTHROPIC_API_KEY`, as a key in the developer's
 * shell would bill the API instead of their Claude subscription. Shells, gates and merges keep it.
 */
export function buildSessionEnv<Env extends NodeJS.ProcessEnv>(env: Env = process.env as Env): Env {
  const sessionEnv = { ...env }
  delete sessionEnv.ANTHROPIC_API_KEY
  return sessionEnv
}

export class ClaudeCli implements SessionLauncher {
  readLoginProblem(): string | null {
    const r = spawnSync('claude', ['auth', 'status'], { encoding: 'utf8', timeout: 30_000, env: buildSessionEnv() })
    if (r.error) return `could not run claude auth status: ${r.error.message}`
    let isLoggedIn = false
    try {
      isLoggedIn = JSON.parse(r.stdout).loggedIn === true
    } catch {
      // not JSON: not logged in as far as we can tell
    }
    return r.status === 0 && isLoggedIn ? null : 'claude is not logged in: run `claude auth login`, then start again'
  }

  async run({ prompt, cwd, env: extraEnv = {}, logFolder, timeoutMs, onToolCalled, signal, supervisor, item, node, writesQuestions, canAsk, continuedSessionId, blockedCommands = [], lockRules = [], onCommandRefused }: AgentRequest): Promise<AgentResult> {
    writeFileSync(join(logFolder, 'prompt.md'), prompt)
    const started = Date.now()
    const [blockedPath, refusedPath] = [join(logFolder, 'blocked-commands.json'), join(logFolder, 'refused-commands.jsonl')]
    if (blockedCommands.length) writeFileSync(blockedPath, JSON.stringify(blockedCommands, null, 2))
    rmSync(refusedPath, { force: true })
    const denyRules = [...listDenyRules(blockedCommands), ...lockRules]
    const args = [
      '-p', '--output-format', 'stream-json', '--verbose',
      '--permission-mode', 'bypassPermissions',
      ...blockedCommands.length ? ['--settings', buildCheckSettings(blockedPath, refusedPath)] : [],
      ...denyRules.length ? ['--disallowedTools', ...denyRules] : [],
      '--strict-mcp-config',
      '--append-system-prompt', buildPreamble(cwd, { writesQuestions, canAsk }),
      ...continuedSessionId === undefined ? [] : ['--resume', continuedSessionId],
    ]
    // Under -p, a command that runs long is moved to the background and its result never arrives.
    const env = { BASH_DEFAULT_TIMEOUT_MS, ...buildSessionEnv(), ...extraEnv, CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: '1' }
    const transcript = createWriteStream(join(logFolder, 'transcript.jsonl'))
    // A CLI that dies before its first stream-json line says why only here.
    const stderr = createWriteStream(join(logFolder, 'stderr.txt'))
    let stderrText = ''
    let buffer = ''
    let resultEvent: Record<string, unknown> | undefined
    let usageLimit: { resetsAt?: Date } | undefined
    let sessionId: string | undefined
    let refusedCount = 0
    /** The check runs in a process of its own, and leaves what it refused in the log folder. */
    const reportRefused = (): void => {
      if (!blockedCommands.length || !existsSync(refusedPath)) return
      const lines = readFileSync(refusedPath, 'utf8').split('\n').slice(0, -1)
      for (const line of lines.slice(refusedCount)) {
        const { id, command, error } = JSON.parse(line) as { id?: string, command?: string, error?: string }
        const text = error === undefined ? `refused · ${id} · ${command}` : `the check for blocked commands broke · the command went through · ${error}`
        onCommandRefused?.(shorten(text, 200))
      }
      refusedCount = lines.length
    }
    const onLine = (line: string): void => {
      if (!line.trim().startsWith('{')) return
      let event: Record<string, unknown>
      try {
        event = JSON.parse(line)
      } catch {
        return
      }
      if (event.type === 'result') resultEvent = event
      if (event.type === 'user') reportRefused()
      if (event.type === 'system' && event.subtype === 'init' && typeof event.session_id === 'string') sessionId = event.session_id
      // Only the limit itself being rejected stops a session; a rejected overage (with the
      // limit still allowed) is not a usage limit.
      if (event.type === 'rate_limit_event') {
        const info = (event.rate_limit_info ?? {}) as { status?: unknown, resetsAt?: unknown }
        if (info.status === 'rejected') usageLimit = { resetsAt: typeof info.resetsAt === 'number' ? new Date(info.resetsAt * 1000) : undefined }
      }
      if (event.type === 'assistant' && onToolCalled) {
        const content = (event.message as { content?: unknown } | undefined)?.content
        for (const block of Array.isArray(content) ? content : []) {
          if (block?.type === 'tool_use') onToolCalled(summariseToolCall(String(block.name), block.input ?? {}, cwd))
        }
      }
    }
    const child = await supervisor.spawn('claude', args, {
      cwd, env, item, node, timeoutMs, signal, stdin: prompt,
      onStdout: (d) => {
        transcript.write(d)
        buffer += d
        const lines = buffer.split('\n')
        buffer = lines.pop()!
        for (const line of lines) onLine(line)
      },
      onStderr: (d) => {
        stderr.write(d)
        stderrText += d
      },
    })
    onLine(buffer)
    reportRefused()
    transcript.end()
    stderr.end()
    const isSuccess = child.exitCode === 0 && resultEvent !== undefined && resultEvent.is_error !== true
    const output = typeof resultEvent?.result === 'string' ? resultEvent.result : ''
    writeFileSync(join(logFolder, 'output.txt'), output)
    return {
      outcome: child.hasTimedOut ? 'timeout' : isSuccess ? 'success' : usageLimit ? 'usage-limit' : 'failure',
      ...(!isSuccess && usageLimit?.resetsAt && { resetsAt: usageLimit.resetsAt }),
      output,
      turns: typeof resultEvent?.num_turns === 'number' ? resultEvent.num_turns : null,
      durationMs: Date.now() - started,
      ...sessionId !== undefined && { sessionId },
      ...!isSuccess && continuedSessionId !== undefined && /No conversation found/.test(`${stderrText}\n${output}`) && { isSessionLost: true },
    }
  }
}

/** `Read GLOSSARY.md`, `Bash npm test`, `Grep Session src/`: the tool and what it works on, on one line. */
export function summariseToolCall(name: string, input: Record<string, unknown>, cwd: string): string {
  const strings = (...keys: string[]): string[] => keys.map((k) => input[k]).filter((v): v is string => typeof v === 'string' && v !== '')
  const target = strings('file_path', 'notebook_path', 'command', 'pattern', 'path', 'url', 'query', 'description', 'prompt')
    .slice(0, name === 'Grep' || name === 'Glob' ? 2 : 1)
    .map((v) => v.startsWith(cwd + '/') ? v.slice(cwd.length + 1) : v)
    .join(' ')
  return shorten(`${name}${target ? ` ${target}` : ''}`, 100)
}

/** A text on one line, cut after `length` characters. */
function shorten(text: string, length: number): string {
  const line = text.replace(/\s+/g, ' ')
  return line.length > length ? `${line.slice(0, length - 1)}…` : line
}
