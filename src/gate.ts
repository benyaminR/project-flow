// Gate checks: runs one named gate's check tree in a worktree, one log file per check.
// The first failing check fails the gate and kills every check still running.
import { existsSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { parseDuration, type Gate, type CheckOrGroup } from './flow.ts'
import { runShell, tail } from './shell.ts'

export type GateResult = { ok: true } | { ok: false, check: string, failure: string }

/** Aborting `signal` (the run stopping) kills every check still running, as a failure does. */
export async function runGate(gate: Gate, cwd: string, logFolder: string, signal?: AbortSignal): Promise<GateResult> {
  const abort = new AbortController()
  const stop = (): void => abort.abort()
  if (signal?.aborted) stop()
  else signal?.addEventListener('abort', stop, { once: true })
  let firstFailure: GateResult | undefined

  const runCheckOrGroup = async (check: CheckOrGroup): Promise<void> => {
    if ('parallel' in check) {
      await Promise.all(check.parallel.map(runCheckOrGroup))
      return
    }
    if ('checks' in check) return runInOrder(check.checks)
    const retryPattern = check.retry_on ?? gate.retry_on
    const retryOn = retryPattern === undefined ? undefined : new RegExp(retryPattern)
    const timeout = check.timeout ?? gate.timeout
    const timeoutMs = timeout === undefined ? undefined : parseDuration(timeout)!
    const checkCwd = check.cwd === undefined ? cwd : resolve(cwd, check.cwd)
    const run = async (): Promise<{ exitCode: number, combined: string }> => {
      if (!existsSync(checkCwd)) return { exitCode: 1, combined: `cwd ${check.cwd} does not exist\n` }
      if (timeoutMs === undefined) return runShell(check.run, checkCwd, { signal: abort.signal })
      const timer = AbortSignal.timeout(timeoutMs)
      const result = await runShell(check.run, checkCwd, { signal: AbortSignal.any([abort.signal, timer]) })
      if (!timer.aborted) return result
      return { exitCode: result.exitCode || 1, combined: `${result.combined}timed out after ${timeout}\n` }
    }
    let result = await run()
    let log = `$ ${check.run}\n${result.combined}`
    if (result.exitCode !== 0 && !abort.signal.aborted && retryOn?.test(result.combined)) {
      result = await run()
      log += `\n--- output matched retry_on, running again ---\n$ ${check.run}\n${result.combined}`
    }
    writeFileSync(join(logFolder, `${check.id}.log`), log)
    if (result.exitCode !== 0 && !firstFailure) {
      firstFailure = { ok: false, check: check.id, failure: tail(result.combined) }
      abort.abort()
    }
  }
  const runInOrder = async (list: CheckOrGroup[]): Promise<void> => {
    for (const entry of list) {
      if (abort.signal.aborted) return
      await runCheckOrGroup(entry)
    }
  }
  await runInOrder(gate.checks)
  signal?.removeEventListener('abort', stop)
  return firstFailure ?? { ok: true }
}
