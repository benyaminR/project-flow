// Shell node executor: runs one command and captures stdout and the combined output.
import { spawn } from 'node:child_process'

export interface ShellResult { exitCode: number, stdout: string, combined: string, timedOut?: boolean }

/** How long a killed process group gets after TERM before it is sent KILL. */
const KILL_AFTER_MS = 5000

/** Runs `command` in its own process group, so a timeout kills everything it started. */
export function runShell(command: string, cwd: string, env: Record<string, string> = {}, timeoutMs?: number): Promise<ShellResult> {
  return new Promise((resolve, reject) => {
    const child = spawn('sh', ['-c', command], { cwd, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'], detached: true })
    let stdout = ''
    let combined = ''
    let timedOut = false
    const killGroup = (signal: NodeJS.Signals): void => {
      try {
        process.kill(-child.pid!, signal)
      } catch {
        // the group has already gone
      }
    }
    const timer = timeoutMs === undefined ? undefined : setTimeout(() => {
      timedOut = true
      killGroup('SIGTERM')
      setTimeout(() => killGroup('SIGKILL'), KILL_AFTER_MS).unref()
    }, timeoutMs)
    child.stdout.setEncoding('utf8').on('data', (d: string) => { stdout += d; combined += d })
    child.stderr.setEncoding('utf8').on('data', (d: string) => { combined += d })
    child.on('error', reject)
    child.on('close', (code) => {
      clearTimeout(timer)
      resolve({ exitCode: code ?? 1, stdout, combined, ...(timedOut && { timedOut }) })
    })
  })
}

/** The last lines of combined output: what a failure records. */
export function tail(text: string, lines = 20): string {
  return text.trimEnd().split('\n').slice(-lines).join('\n')
}
