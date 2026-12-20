// Shell node executor: runs one command and captures stdout and the combined output.
import { spawn } from 'node:child_process'

export interface ShellResult { exitCode: number, stdout: string, combined: string }

/** How long a killed child gets after TERM before it is sent KILL. */
const KILL_GRACE_MS = 5000

/**
 * Runs `command` in its own process group, so that aborting `signal` kills the command
 * and everything it started: TERM first, KILL after a grace period.
 */
export function runShell(command: string, cwd: string, signal?: AbortSignal): Promise<ShellResult> {
  return new Promise((resolve, reject) => {
    const child = spawn('sh', ['-c', command], { cwd, stdio: ['ignore', 'pipe', 'pipe'], detached: true })
    let stdout = ''
    let combined = ''
    let killTimer: NodeJS.Timeout | undefined
    const killGroup = (sig: NodeJS.Signals): void => {
      try { process.kill(-child.pid!, sig) } catch { /* already gone */ }
    }
    const onAbort = (): void => {
      killGroup('SIGTERM')
      killTimer = setTimeout(() => killGroup('SIGKILL'), KILL_GRACE_MS)
    }
    if (signal?.aborted) onAbort()
    else signal?.addEventListener('abort', onAbort, { once: true })
    child.stdout.setEncoding('utf8').on('data', (d: string) => { stdout += d; combined += d })
    child.stderr.setEncoding('utf8').on('data', (d: string) => { combined += d })
    child.on('error', reject)
    child.on('close', (code) => {
      signal?.removeEventListener('abort', onAbort)
      clearTimeout(killTimer)
      resolve({ exitCode: code ?? 1, stdout, combined })
    })
  })
}

/** The last lines of combined output: what a failure records. */
export function tail(text: string, lines = 20): string {
  return text.trimEnd().split('\n').slice(-lines).join('\n')
}
