// Shell node executor: runs one command and captures stdout and the combined output.
import { spawn } from 'node:child_process'

export interface ShellResult { exitCode: number, stdout: string, combined: string }

export function runShell(command: string, cwd: string): Promise<ShellResult> {
  return new Promise((resolve, reject) => {
    const child = spawn('sh', ['-c', command], { cwd, stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = ''
    let combined = ''
    child.stdout.setEncoding('utf8').on('data', (d: string) => { stdout += d; combined += d })
    child.stderr.setEncoding('utf8').on('data', (d: string) => { combined += d })
    child.on('error', reject)
    child.on('close', (code) => resolve({ exitCode: code ?? 1, stdout, combined }))
  })
}

/** The last lines of combined output: what a failure records. */
export function tail(text: string, lines = 20): string {
  return text.trimEnd().split('\n').slice(-lines).join('\n')
}
