// Process supervisor: every child runs in its own process group, its pid is recorded in run.json,
// and it is killed TERM-then-KILL (after 5 s) on stop and timeout. It also powers `stop`,
// the live-run guard and stray cleanup.
import { spawn } from 'node:child_process'
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export const KILL_AFTER_MS = 5_000

/** `run.json`: the orchestrator's pid and the process groups of the children it has running. */
export interface RunProcesses { pid: number, children: { pid: number, item: string, node: string }[] }

export interface ChildResult {
  exitCode: number
  stdout: string
  combined: string
  /** Set when the child was killed because it ran past its timeout. */
  timedOut: boolean
  /** Set when the child was killed because the run is stopping. */
  stopped: boolean
}

export interface SpawnOptions { cwd: string, item: string, node: string, timeoutMs?: number, env?: NodeJS.ProcessEnv }

interface Live { pid: number, item: string, node: string, stop: (now: boolean) => void }

export function readRunProcesses(runHome: string): RunProcesses | null {
  const path = join(runHome, 'run.json')
  return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) as RunProcesses : null
}

/** Whether a process (or, with a negative pid, a process group) is alive. */
export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM'
  }
}

function signalGroup(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(-pid, signal)
  } catch {
    // the group is already gone
  }
}

/**
 * TERM to a process group, then KILL if it is still there after 5 s. Resolves once the group is
 * gone, so a grandchild that ignores TERM can't outlive the orchestrator after its shell exits.
 */
async function terminateGroup(pid: number): Promise<void> {
  signalGroup(pid, 'SIGTERM')
  const deadline = Date.now() + KILL_AFTER_MS
  while (isAlive(-pid) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50))
  signalGroup(pid, 'SIGKILL')
}

/** Kills the children a dead orchestrator left behind, as recorded in its run.json. */
export function killStrays(runHome: string): number[] {
  const recorded = readRunProcesses(runHome)
  if (!recorded) return []
  const killed = recorded.children.filter((c) => isAlive(-c.pid)).map((c) => c.pid)
  for (const pid of killed) signalGroup(pid, 'SIGKILL')
  writeRunProcesses(runHome, { ...recorded, children: [] })
  return killed
}

function writeRunProcesses(runHome: string, processes: RunProcesses): void {
  const path = join(runHome, 'run.json')
  const tmp = `${path}.${process.pid}.tmp`
  writeFileSync(tmp, JSON.stringify(processes, null, 2) + '\n')
  renameSync(tmp, path)
}

export class Supervisor {
  /** Undefined in a dry run: nothing is recorded. */
  private readonly runHome: string | undefined
  private readonly live = new Set<Live>()
  stopping = false

  constructor(runHome?: string) {
    this.runHome = runHome
    this.record()
  }

  /** Runs `sh -c command` in its own process group until it exits, times out or the run stops. */
  run(command: string, opts: SpawnOptions): Promise<ChildResult> {
    return new Promise((resolve, reject) => {
      const child = spawn('sh', ['-c', command], { cwd: opts.cwd, env: opts.env ?? process.env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] })
      let stdout = ''
      let combined = ''
      let timedOut = false
      let stopped = false
      let terminating: Promise<void> = Promise.resolve()
      child.stdout.setEncoding('utf8').on('data', (d: string) => { stdout += d; combined += d })
      child.stderr.setEncoding('utf8').on('data', (d: string) => { combined += d })
      const pid = child.pid
      if (pid === undefined) {
        child.on('error', reject)
        return
      }
      const entry: Live = {
        pid, item: opts.item, node: opts.node,
        stop: (now) => {
          stopped = true
          if (now) signalGroup(pid, 'SIGKILL')
          else terminating = terminateGroup(pid)
        },
      }
      this.live.add(entry)
      this.record()
      const timer = opts.timeoutMs === undefined ? undefined : setTimeout(() => {
        timedOut = true
        terminating = terminateGroup(pid)
      }, opts.timeoutMs)
      child.on('error', reject)
      child.on('close', (code) => {
        clearTimeout(timer)
        void terminating.then(() => {
          this.live.delete(entry)
          this.record()
          resolve({ exitCode: code ?? 1, stdout, combined, timedOut, stopped })
        })
      })
      if (this.stopping) entry.stop(false)
    })
  }

  /** Stops every child: TERM then KILL after 5 s, or KILL at once when `now`. */
  stopAll(now: boolean): void {
    this.stopping = true
    for (const entry of this.live) entry.stop(now)
  }

  private record(): void {
    if (this.runHome === undefined) return
    writeRunProcesses(this.runHome, {
      pid: process.pid,
      children: [...this.live].map(({ pid, item, node }) => ({ pid, item, node })),
    })
  }
}
