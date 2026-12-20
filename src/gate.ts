// Gate runner: runs one named gate's check tree in a worktree, one log file per check.
// The first failing check fails the gate and kills every check still running.
import { existsSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { parseDuration, type Gate, type GateStep } from './flow.ts'
import { runShell, tail } from './shell.ts'

export type GateResult = { ok: true } | { ok: false, check: string, failure: string }

export async function runGate(gate: Gate, cwd: string, logFolder: string): Promise<GateResult> {
  const abort = new AbortController()
  let firstFailure: GateResult | undefined

  const runStep = async (step: GateStep): Promise<void> => {
    if ('parallel' in step) {
      await Promise.all(step.parallel.map(runStep))
      return
    }
    if ('checks' in step) return runInOrder(step.checks)
    const retryPattern = step.retry_on ?? gate.retry_on
    const retryOn = retryPattern === undefined ? undefined : new RegExp(retryPattern)
    const timeout = step.timeout ?? gate.timeout
    const timeoutMs = timeout === undefined ? undefined : parseDuration(timeout)!
    const checkCwd = step.cwd === undefined ? cwd : resolve(cwd, step.cwd)
    const run = async (): Promise<{ exitCode: number, combined: string }> => {
      if (!existsSync(checkCwd)) return { exitCode: 1, combined: `cwd ${step.cwd} does not exist\n` }
      if (timeoutMs === undefined) return runShell(step.run, checkCwd, abort.signal)
      const timer = AbortSignal.timeout(timeoutMs)
      const result = await runShell(step.run, checkCwd, AbortSignal.any([abort.signal, timer]))
      if (!timer.aborted) return result
      return { exitCode: result.exitCode || 1, combined: `${result.combined}timed out after ${timeout}\n` }
    }
    let result = await run()
    let log = `$ ${step.run}\n${result.combined}`
    if (result.exitCode !== 0 && !abort.signal.aborted && retryOn?.test(result.combined)) {
      result = await run()
      log += `\n--- output matched retry_on, running again ---\n$ ${step.run}\n${result.combined}`
    }
    writeFileSync(join(logFolder, `${step.id}.log`), log)
    if (result.exitCode !== 0 && !firstFailure) {
      firstFailure = { ok: false, check: step.id, failure: tail(result.combined) }
      abort.abort()
    }
  }
  const runInOrder = async (steps: GateStep[]): Promise<void> => {
    for (const step of steps) {
      if (abort.signal.aborted) return
      await runStep(step)
    }
  }
  await runInOrder(gate.checks)
  return firstFailure ?? { ok: true }
}
