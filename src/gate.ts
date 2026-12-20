// Gate checks: runs one named gate's check tree in a worktree, one log file per check.
// The first failing check fails the gate and kills every check still running.
import { existsSync, writeFileSync } from 'node:fs'
import { join, matchesGlob, resolve } from 'node:path'
import { parseDuration, type Gate, type CheckOrGroup } from './flow.ts'
import { readLastLines } from './shell.ts'
import type { Supervisor } from './supervisor.ts'

export type GateResult = { ok: true } | { ok: false, checkId: string, failure: string }

/**
 * Whether any of `files` (repo-relative) matches any of `globs`. A leading `./` in a glob is
 * ignored, and `*` and `**` also match names starting with a dot, so `src/**` covers `src/.env`.
 */
function isAnyFileMatched(globs: string[], files: string[]): boolean {
  const patterns = globs.map((glob) => glob.replace(/^\.\//, ''))
  return files.some((file) => {
    const undotted = file.replace(/(^|\/)\./g, '$1')
    return patterns.some((glob) => matchesGlob(file, glob) || matchesGlob(undotted, glob))
  })
}

export interface GateOptions {
  /** Starts every check, so that it is recorded and killed like every other child of the run. */
  supervisor: Supervisor
  /** The item and node the gate runs for, as recorded in run.json. */
  item: string
  node: string
  /** Extra environment for every check, on top of this process's. */
  env?: Record<string, string>
  /** Aborting this (the run stopping) kills every check still running, as a failure does. */
  signal?: AbortSignal
  /**
   * The files the item changed: with `changed_only`, a check or group whose `paths` match none
   * of them is skipped. Undefined or empty, every check runs.
   */
  changedFiles?: string[]
  /** Hears of each skip; each check skipped also gets a log file saying so. */
  onCheckSkipped?: (text: string) => void
}

export async function runGate(gate: Gate, cwd: string, logFolder: string, { supervisor, item, node, env = {}, signal, changedFiles, onCheckSkipped }: GateOptions): Promise<GateResult> {
  const abort = new AbortController()
  const stop = (): void => abort.abort()
  if (signal?.aborted) stop()
  else signal?.addEventListener('abort', stop, { once: true })
  let firstFailure: GateResult | undefined

  const isPathFiltered = gate.changed_only === true && changedFiles !== undefined && changedFiles.length > 0
  const runCheckOrGroup = async (check: CheckOrGroup): Promise<void> => {
    if (isPathFiltered && check.paths !== undefined && !isAnyFileMatched(check.paths, changedFiles)) {
      const why = `no changed file matches ${check.paths.join(', ')}`
      onCheckSkipped?.(`${'run' in check ? 'check' : 'group'} ${check.id} skipped · ${why}`)
      const skipAll = (entry: CheckOrGroup): void => {
        if ('run' in entry) writeFileSync(join(logFolder, `${entry.id}.log`), `skipped: ${why}\n`)
        else for (const child of 'parallel' in entry ? entry.parallel : entry.checks) skipAll(child)
      }
      skipAll(check)
      return
    }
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
      const result = await supervisor.run(check.run, {
        cwd: checkCwd, item, node, env: { ...process.env, ...env }, timeoutMs, signal: abort.signal,
      })
      if (!result.hasTimedOut) return result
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
      firstFailure = { ok: false, checkId: check.id, failure: readLastLines(result.combined) }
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
