// Process supervisor: every child runs in its own process group, its pid is recorded in run.json,
// and it is killed TERM-then-KILL (after 5 s) on stop and timeout. It also powers `stop`,
// the live-run guard (the run claim) and stray cleanup.
import { spawn } from 'node:child_process'
import { existsSync, linkSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

export const KILL_AFTER_MS = 5_000

/** `run.json`: the orchestrator's pid and the process groups of the children it has running. */
export interface RunProcesses { pid: number, children: { pid: number, item: string, node: string }[] }

export interface CommandResult {
  exitCode: number
  /** Empty when the caller reads stdout itself through `onStdout`. */
  stdout: string
  /** Empty when the caller reads the output itself through `onStdout` or `onStderr`. */
  combined: string
  /** Set when the child was killed because it ran past its timeout. */
  hasTimedOut: boolean
  /** Set when the child was killed because the run is stopping, or its `signal` fired. */
  isInterrupted: boolean
}

export interface SpawnOptions {
  cwd: string, item: string, node: string, timeoutMs?: number, env?: NodeJS.ProcessEnv
  /** Aborting this stops the child as a stop does: TERM, then KILL after 5 s. */
  signal?: AbortSignal
  /** Written to the child's stdin, which is then closed. */
  stdin?: string
  onStdout?: (chunk: string) => void
  onStderr?: (chunk: string) => void
}

interface RunningChild { pid: number, item: string, node: string, stop: (isImmediate: boolean) => void }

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

/** The pid in the run's claim file, if that process is alive. */
export function readRunClaimPid(runHome: string): number | null {
  const pid = readClaimPid(join(runHome, 'claim'))
  return pid !== null && isAlive(pid) ? pid : null
}

function readClaimPid(path: string): number | null {
  try {
    const pid = Number(readFileSync(path, 'utf8'))
    return Number.isInteger(pid) && pid > 0 ? pid : null
  } catch {
    return null
  }
}

/**
 * Claims the run for this process, so that a run never has two orchestrators. The claim file
 * appears whole, with its pid, or not at all; a claim whose orchestrator is dead is taken over.
 */
export function claimRun(runHome: string): { ok: true } | { ok: false, pid: number } {
  return claimFile(join(runHome, 'claim'))
}

/**
 * Claims the file at `path` for this process: it appears whole, with its pid, or not at all; a claim
 * whose process is dead is taken over. Not ok, with the live claimant, if another process holds it.
 */
export function claimFile(path: string): { ok: true } | { ok: false, pid: number } {
  mkdirSync(dirname(path), { recursive: true })
  const mine = `${path}.${process.pid}.tmp`
  writeFileSync(mine, String(process.pid))
  try {
    for (;;) {
      try {
        linkSync(mine, path)
        return { ok: true }
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err
      }
      const claimant = readClaimPid(path)
      if (claimant !== null && isAlive(claimant)) return { ok: false, pid: claimant }
      removeDeadClaim(path)
    }
  } finally {
    unlinkSync(mine)
  }
}

/** Moves a dead orchestrator's claim aside; one that turns out to be live after all (just taken by another) is put back. */
function removeDeadClaim(path: string): void {
  const aside = `${path}.${process.pid}.stale`
  try {
    renameSync(path, aside)
  } catch {
    return // another process moved it first
  }
  const pid = readClaimPid(aside)
  if (pid !== null && isAlive(pid)) {
    try {
      linkSync(aside, path)
    } catch {
      // a third process claimed it now
    }
  }
  unlinkSync(aside)
}

/** Lets go of the run's claim, if this process holds it. */
export function releaseRunClaim(runHome: string): void {
  releaseClaim(join(runHome, 'claim'))
}

/** Lets go of the claim at `path`, if this process holds it. */
export function releaseClaim(path: string): void {
  if (readClaimPid(path) === process.pid) unlinkSync(path)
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
  private readonly live = new Set<RunningChild>()
  isStopping = false

  constructor(runHome?: string) {
    this.runHome = runHome
    this.recordChildren()
  }

  /** Runs `sh -c command` in its own process group until it exits, times out or the run stops. */
  run(command: string, opts: SpawnOptions): Promise<CommandResult> {
    return this.spawn('sh', ['-c', command], opts)
  }

  /**
   * Runs `file` in its own process group, its pid recorded in run.json, until it exits, times out,
   * its `signal` fires or the run stops. Every child process of a run starts here.
   */
  spawn(file: string, args: string[], opts: SpawnOptions): Promise<CommandResult> {
    return new Promise((resolve, reject) => {
      const child = spawn(file, args, {
        cwd: opts.cwd, env: opts.env ?? process.env, detached: true,
        stdio: [opts.stdin === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
      })
      const isOutputKept = opts.onStdout === undefined && opts.onStderr === undefined
      let stdout = ''
      let combined = ''
      let hasTimedOut = false
      let isInterrupted = false
      let terminating: Promise<void> = Promise.resolve()
      child.stdout!.setEncoding('utf8').on('data', (d: string) => {
        opts.onStdout?.(d)
        if (isOutputKept) { stdout += d; combined += d }
      })
      child.stderr!.setEncoding('utf8').on('data', (d: string) => {
        opts.onStderr?.(d)
        if (isOutputKept) combined += d
      })
      const pid = child.pid
      if (pid === undefined) {
        child.on('error', reject)
        return
      }
      if (opts.stdin !== undefined) {
        // A child that exits without reading its stdin must not crash the orchestrator.
        child.stdin!.on('error', () => {})
        child.stdin!.end(opts.stdin)
      }
      const entry: RunningChild = {
        pid, item: opts.item, node: opts.node,
        stop: (isImmediate) => {
          isInterrupted = true
          if (isImmediate) signalGroup(pid, 'SIGKILL')
          else terminating = terminateGroup(pid)
        },
      }
      this.live.add(entry)
      this.recordChildren()
      const timer = opts.timeoutMs === undefined ? undefined : setTimeout(() => {
        hasTimedOut = true
        terminating = terminateGroup(pid)
      }, opts.timeoutMs)
      const onAbort = (): void => entry.stop(false)
      if (opts.signal?.aborted) onAbort()
      else opts.signal?.addEventListener('abort', onAbort, { once: true })
      child.on('error', reject)
      child.on('close', (code) => {
        clearTimeout(timer)
        opts.signal?.removeEventListener('abort', onAbort)
        // A stopped or timed-out child is done only once its whole process group is gone.
        void terminating.then(() => {
          this.live.delete(entry)
          this.recordChildren()
          resolve({ exitCode: code ?? 1, stdout, combined, hasTimedOut, isInterrupted })
        })
      })
      if (this.isStopping) entry.stop(false)
    })
  }

  /** Stops every child: TERM then KILL after 5 s, or KILL at once when `now`. */
  stopAll(isImmediate: boolean): void {
    this.isStopping = true
    for (const entry of this.live) entry.stop(isImmediate)
  }

  private recordChildren(): void {
    if (this.runHome === undefined) return
    writeRunProcesses(this.runHome, {
      pid: process.pid,
      children: [...this.live].map(({ pid, item, node }) => ({ pid, item, node })),
    })
  }
}
