// Agent sessions: one session of the user's own `claude` CLI each time an agent node runs.
import { spawn, spawnSync } from 'node:child_process'
import { createWriteStream, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export interface AgentRequest {
  prompt: string
  /** The worktree the session works in. */
  cwd: string
  /** Extra environment for the session, on top of this process's. */
  env?: Record<string, string>
  /** The log folder of this run of the node: `prompt.md`, `transcript.jsonl`, `stderr.txt` and `output.txt` go here. */
  logFolder: string
  timeoutMs?: number
  /** Called with a one-line summary of each tool call the session makes, as in `Read src/x.ts`. */
  onTool?: (summary: string) => void
  /** Aborted when the run stops: the session's process group gets TERM, then KILL after 5 s. */
  signal?: AbortSignal
}

export type AgentResult = {
  result: 'success' | 'failure' | 'timeout' | 'usage-limit'
  /** When the usage limit resets, if the session said; only with `usage-limit`. */
  resetsAt?: Date
  output: string
  turns: number | null
  durationMs: number
}

export interface AgentRunner {
  /** Null if the user is logged in, else why not. */
  checkLogin(): string | null
  run(request: AgentRequest): Promise<AgentResult>
}

/** Appended to every session's system prompt, so no flow can forget or remove it. */
export function preamble(worktree: string): string {
  return [
    'You are running non-interactively, driven by an orchestrator: nobody will answer a question, so never ask one.',
    'Do not commit: the orchestrator commits whatever you change.',
    'Do not push, and do not open pull requests.',
    'Do not defer work to the background: finish all of it before you end, because nothing runs after you exit.',
    `Your worktree is ${worktree}. Work only in it.`,
  ].join('\n')
}

/** A Bash command a session runs is killed after this long, unless the user's or the node's env sets its own. */
const BASH_DEFAULT_TIMEOUT_MS = '300000'

/** How long a killed process group gets after TERM before it is sent KILL. */
const KILL_AFTER_MS = 5000

export class ClaudeCli implements AgentRunner {
  checkLogin(): string | null {
    const r = spawnSync('claude', ['auth', 'status'], { encoding: 'utf8', timeout: 30_000 })
    if (r.error) return `could not run claude auth status: ${r.error.message}`
    let loggedIn = false
    try {
      loggedIn = JSON.parse(r.stdout).loggedIn === true
    } catch {
      // not JSON: not logged in as far as we can tell
    }
    return r.status === 0 && loggedIn ? null : 'claude is not logged in: run `claude auth login`, then start again'
  }

  run({ prompt, cwd, env: extraEnv = {}, logFolder, timeoutMs, onTool, signal }: AgentRequest): Promise<AgentResult> {
    writeFileSync(join(logFolder, 'prompt.md'), prompt)
    const started = Date.now()
    const args = [
      '-p', '--output-format', 'stream-json', '--verbose',
      '--permission-mode', 'bypassPermissions',
      '--strict-mcp-config',
      '--append-system-prompt', preamble(cwd),
    ]
    // Under -p, a command that runs long is moved to the background and its result never arrives.
    const env = { BASH_DEFAULT_TIMEOUT_MS, ...process.env, ...extraEnv, CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: '1' }
    return new Promise((resolve, reject) => {
      const child = spawn('claude', args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'], detached: true })
      const transcript = createWriteStream(join(logFolder, 'transcript.jsonl'))
      // A CLI that dies before its first stream-json line says why only here.
      const stderr = createWriteStream(join(logFolder, 'stderr.txt'))
      let buffer = ''
      let timedOut = false
      let killTimer: NodeJS.Timeout | undefined
      const killGroup = (sig: NodeJS.Signals): void => {
        try {
          process.kill(-child.pid!, sig)
        } catch {
          // the group has already gone
        }
      }
      const timer = timeoutMs === undefined ? undefined : setTimeout(() => {
        timedOut = true
        killGroup('SIGTERM')
        killTimer = setTimeout(() => killGroup('SIGKILL'), KILL_AFTER_MS)
      }, timeoutMs)
      let stopped = false
      const onAbort = (): void => {
        stopped = true
        killGroup('SIGTERM')
        killTimer = setTimeout(() => killGroup('SIGKILL'), KILL_AFTER_MS)
      }
      if (signal?.aborted) onAbort()
      else signal?.addEventListener('abort', onAbort, { once: true })
      let final: Record<string, unknown> | undefined
      let rejection: { resetsAt?: Date } | undefined
      const onLine = (line: string): void => {
        if (!line.trim().startsWith('{')) return
        let event: Record<string, unknown>
        try {
          event = JSON.parse(line)
        } catch {
          return
        }
        if (event.type === 'result') final = event
        // Only the limit itself being rejected stops a session; a rejected overage (with the
        // limit still allowed) is not a usage limit.
        if (event.type === 'rate_limit_event') {
          const info = (event.rate_limit_info ?? {}) as { status?: unknown, resetsAt?: unknown }
          if (info.status === 'rejected') rejection = { resetsAt: typeof info.resetsAt === 'number' ? new Date(info.resetsAt * 1000) : undefined }
        }
        if (event.type === 'assistant' && onTool) {
          const content = (event.message as { content?: unknown } | undefined)?.content
          for (const block of Array.isArray(content) ? content : []) {
            if (block?.type === 'tool_use') onTool(summariseTool(String(block.name), block.input ?? {}, cwd))
          }
        }
      }
      child.stdout.setEncoding('utf8').on('data', (d: string) => {
        transcript.write(d)
        buffer += d
        const lines = buffer.split('\n')
        buffer = lines.pop()!
        for (const line of lines) onLine(line)
      })
      child.stderr.pipe(stderr)
      child.on('error', reject)
      child.on('close', (code) => {
        clearTimeout(timer)
        clearTimeout(killTimer)
        signal?.removeEventListener('abort', onAbort)
        // The session's own children may outlive it; the group goes with the session.
        if (timedOut || stopped) killGroup('SIGKILL')
        onLine(buffer)
        transcript.end()
        const ok = code === 0 && final !== undefined && final.is_error !== true
        const output = typeof final?.result === 'string' ? final.result : ''
        writeFileSync(join(logFolder, 'output.txt'), output)
        resolve({
          result: timedOut ? 'timeout' : ok ? 'success' : rejection ? 'usage-limit' : 'failure',
          ...(!ok && rejection?.resetsAt && { resetsAt: rejection.resetsAt }),
          output,
          turns: typeof final?.num_turns === 'number' ? final.num_turns : null,
          durationMs: Date.now() - started,
        })
      })
      child.stdin.end(prompt)
    })
  }
}

/** `Read GLOSSARY.md`, `Bash npm test`, `Grep Session src/`: the tool and what it works on, on one line. */
export function summariseTool(name: string, input: Record<string, unknown>, cwd: string): string {
  const strings = (...keys: string[]): string[] => keys.map((k) => input[k]).filter((v): v is string => typeof v === 'string' && v !== '')
  const target = strings('file_path', 'notebook_path', 'command', 'pattern', 'path', 'url', 'query', 'description', 'prompt')
    .slice(0, name === 'Grep' || name === 'Glob' ? 2 : 1)
    .map((v) => v.startsWith(cwd + '/') ? v.slice(cwd.length + 1) : v)
    .join(' ')
  const line = `${name}${target ? ` ${target}` : ''}`.replace(/\s+/g, ' ')
  return line.length > 100 ? `${line.slice(0, 99)}…` : line
}
