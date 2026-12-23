// The debug command: `project-flow start <flow|path>` (plain event lines), `resume [run]` and `stop [run]`.
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { ClaudeCli } from './agent.ts'
import { loadFlow, type Flow, type Input, type InputValue } from './flow.ts'
import { readRepoRoot } from './git.ts'
import { NAMES } from './names.ts'
import { findFlowPath } from './shipped.ts'
import { readLiveOrchestratorPid, resolveRun, resumeRun, startRun } from './orchestrator.ts'
import { isAlive, KILL_AFTER_MS } from './supervisor.ts'
import { computeDryRunExitCode, buildDryRunSummary, EXIT_CODES, computeExitCode, buildExitSummary } from './views.ts'

function refuse(lines: string[]): void {
  for (const line of lines) console.error(line)
  process.exitCode = EXIT_CODES.refused
}

async function start(target: string, args: string[]): Promise<void> {
  const repo = readRepoRoot(process.cwd())
  const path = resolveFlowPath(repo, target)
  if (!existsSync(path)) return refuse([`${NAMES.cli}: no flow "${target}" (looked for ${path})`])
  const loaded = loadFlow(path)
  if (!loaded.ok) return refuse([`${NAMES.cli}: ${path} has flow errors:`, ...loaded.errors.map((e) => `  - ${e}`)])
  if (args.includes('--help')) return printHelp(loaded.flow)
  const isDryRun = args.includes('--dry-run')
  const inputs = parseInputs(loaded.flow.inputs, args.filter((a) => a !== '--dry-run'))
  if (!inputs.ok) return refuse(inputs.errors.map((e) => `${NAMES.cli}: ${e}`))
  const sessionLauncher = new ClaudeCli()
  // A dry run never calls Claude, so it doesn't need a login either.
  const loginError = isDryRun ? null : sessionLauncher.readLoginProblem()
  if (loginError) return refuse([`${NAMES.cli}: ${loginError}`])
  const startResult = await startRun(loaded.flow, repo, inputs.values, sessionLauncher, (line) => console.log(line), { isDryRun })
  if (!startResult.ok) return refuse(startResult.errors)
  const { state, runHome, elapsedMs } = startResult.run
  if (isDryRun) {
    for (const line of buildDryRunSummary(state)) console.log(line)
    process.exitCode = computeDryRunExitCode(state)
    return
  }
  for (const line of buildExitSummary(state, runHome, elapsedMs)) console.log(line)
  process.exitCode = computeExitCode(state)
}

/** `resume [run] [--accept-flow-changes]`: continues an unfinished run from where it stopped. */
async function resume(args: string[]): Promise<void> {
  let runArg: string | undefined
  let isFlowChangeAccepted = false
  for (const arg of args) {
    if (arg === '--accept-flow-changes') isFlowChangeAccepted = true
    else if (!arg.startsWith('--') && runArg === undefined) runArg = arg
    else return refuse([`usage: ${NAMES.cli} resume [run] [--accept-flow-changes]`])
  }
  const repo = readRepoRoot(process.cwd())
  const resumed = await resumeRun(repo, runArg, isFlowChangeAccepted, new ClaudeCli(), (line) => console.log(line))
  if (!resumed.ok) return refuse(resumed.errors)
  const { state, runHome, elapsedMs } = resumed.run
  for (const line of buildExitSummary(state, runHome, elapsedMs)) console.log(line)
  process.exitCode = computeExitCode(state)
}

/** `stop [run]`: asks the live orchestrator to stop, as Ctrl-C would, and waits until it has. */
async function stop(runArg?: string): Promise<void> {
  const repo = readRepoRoot(process.cwd())
  const resolved = resolveRun(repo, runArg)
  if (!resolved.ok) return refuse(resolved.errors)
  const { state, runHome } = resolved
  const pid = readLiveOrchestratorPid(runHome, state)
  if (pid === null) {
    return refuse([`${NAMES.cli}: run "${state.id}" is not running (${state.status}${state.reason ? ` · ${state.reason}` : ''})`])
  }
  process.kill(pid, 'SIGTERM')
  const deadline = Date.now() + KILL_AFTER_MS + 10_000
  while (isAlive(pid) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 100))
  if (isAlive(pid)) return refuse([`${NAMES.cli}: run "${state.id}" (pid ${pid}) did not stop`])
  console.log(`stopped ${state.id}`)
}

/** `start <name>` finds the flow in the flows folder, and `guided` is project-flow's own; anything that looks like a path is a path. */
function resolveFlowPath(repo: string, target: string): string {
  if (target.includes('/') || /\.ya?ml$/.test(target)) return resolve(process.cwd(), target)
  return findFlowPath(repo, target)
}

/** `start <flow> --help`: the flow's inputs as flags, with their descriptions. */
function printHelp(flow: Flow): void {
  console.log(`usage: ${NAMES.cli} start ${flow.name}${flow.inputs.length ? ' [inputs]' : ''}`)
  if (!flow.inputs.length) return
  console.log('')
  console.log('inputs:')
  const flags = flow.inputs.map((i) => i.type === 'boolean' ? `--${i.name}, --no-${i.name}` : `--${i.name} <${i.type}>`)
  const width = Math.max(...flags.map((f) => f.length))
  for (const [n, input] of flow.inputs.entries()) {
    const notes = [input.description, input.default === undefined ? '(required)' : `(default: ${input.default})`]
    console.log(`  ${flags[n].padEnd(width)}  ${notes.filter(Boolean).join(' ')}`)
  }
}

type ParsedInputs = { ok: true, values: Record<string, InputValue> } | { ok: false, errors: string[] }

/** The flow's inputs as flags: `--name value` (or `--name=value`), and `--x` / `--no-x` for booleans. */
function parseInputs(inputs: Input[], args: string[]): ParsedInputs {
  const errors: string[] = []
  const values: Record<string, InputValue> = {}
  const byName = new Map(inputs.map((i) => [i.name, i]))
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    const flag = /^--([^=]+)(?:=(.*))?$/s.exec(arg)
    if (!flag) { errors.push(`unexpected argument "${arg}"`); continue }
    const [, name, inline] = flag
    const negatedInput = name.startsWith('no-') ? byName.get(name.slice(3)) : undefined
    if (negatedInput?.type === 'boolean' && inline === undefined) { values[negatedInput.name] = false; continue }
    const input = byName.get(name)
    if (!input) { errors.push(`unknown flag "--${name}"`); continue }
    if (input.type === 'boolean' && inline === undefined) { values[name] = true; continue }
    // The next argument is the value, unless it is another flag.
    const raw = inline ?? (args[i + 1]?.startsWith('--') ? undefined : args[++i])
    if (raw === undefined) { errors.push(`--${name} needs a value`); continue }
    const value = parseInputValue(input, raw)
    if (value === undefined) errors.push(`--${name} must be a ${input.type}, got "${raw}"`)
    else values[name] = value
  }
  for (const input of inputs) {
    if (values[input.name] !== undefined) continue
    if (input.default === undefined) errors.push(`missing required input --${input.name}`)
    else values[input.name] = input.default
  }
  return errors.length ? { ok: false, errors } : { ok: true, values }
}

function parseInputValue(input: Input, raw: string): InputValue | undefined {
  if (input.type === 'string') return raw
  // A run works in a worktree of its own, where a relative path would lead nowhere.
  if (input.type === 'files') return raw.split('\n').map((f) => f.trim()).filter(Boolean).map((f) => /^https?:\/\//.test(f) ? f : resolve(f)).join('\n')
  if (input.type === 'number') return /^-?\d+(?:\.\d+)?$/.test(raw) ? Number(raw) : undefined
  return raw === 'true' ? true : raw === 'false' ? false : undefined
}

const [command, target, ...rest] = process.argv.slice(2)

async function main(): Promise<void> {
  if (command === 'start' && target) return start(target, rest)
  if (command === 'resume') return resume(process.argv.slice(3))
  if (command === 'stop') return stop(target)
  refuse([`usage: ${NAMES.cli} start <flow|path> [--dry-run] [--<input> …] | resume [run] [--accept-flow-changes] | stop [run]`])
}

try {
  await main()
} catch (err) {
  console.error(`${NAMES.cli}: crashed: ${(err as Error).message}`)
  process.exitCode = EXIT_CODES.crashed
}
