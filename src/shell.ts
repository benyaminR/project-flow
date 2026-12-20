// Shell runner for gate checks (nodes run through the supervisor), and the failure tail of output.
import { spawn } from 'node:child_process'
import { KILL_AFTER_MS } from './supervisor.ts'

export interface ShellResult { exitCode: number, stdout: string, combined: string, timedOut?: boolean }

export interface ShellOptions {
  /** Extra environment on top of this process's. */
  env?: Record<string, string>
  /** Kill the command after this long; the result is then marked `timedOut`. */
  timeoutMs?: number
  /** Aborting this kills the command. */
  signal?: AbortSignal
}

/**
 * Runs `command` in its own process group, so that a timeout or aborting `signal` kills the
 * command and everything it started: TERM first, KILL after a grace period.
 */
export function runShell(command: string, cwd: string, { env = {}, timeoutMs, signal }: ShellOptions = {}): Promise<ShellResult> {
  return new Promise((resolve, reject) => {
    const child = spawn('sh', ['-c', command], { cwd, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'], detached: true })
    let stdout = ''
    let combined = ''
    let timedOut = false
    let killTimer: NodeJS.Timeout | undefined
    const killGroup = (sig: NodeJS.Signals): void => {
      try {
        process.kill(-child.pid!, sig)
      } catch {
        // the group has already gone
      }
    }
    const kill = (): void => {
      killGroup('SIGTERM')
      killTimer ??= setTimeout(() => killGroup('SIGKILL'), KILL_AFTER_MS)
    }
    const timer = timeoutMs === undefined ? undefined : setTimeout(() => {
      timedOut = true
      kill()
    }, timeoutMs)
    if (signal?.aborted) kill()
    else signal?.addEventListener('abort', kill, { once: true })
    child.stdout.setEncoding('utf8').on('data', (d: string) => { stdout += d; combined += d })
    child.stderr.setEncoding('utf8').on('data', (d: string) => { combined += d })
    child.on('error', reject)
    child.on('close', (code) => {
      signal?.removeEventListener('abort', kill)
      clearTimeout(timer)
      clearTimeout(killTimer)
      resolve({ exitCode: code ?? 1, stdout, combined, ...(timedOut && { timedOut }) })
    })
  })
}

/** The last lines of combined output: what a failure records. */
export function tail(text: string, lines = 20): string {
  return text.trimEnd().split('\n').slice(-lines).join('\n')
}
