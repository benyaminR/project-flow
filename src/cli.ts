// CLI: `project-flow start <flow|path>`, `resume [run]`, `stop [run]`, `status [run]`, `logs [run]` and `runs`.
import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { ClaudeCli } from './agent.ts'
import { loadFlow, parseFlow, type Flow, type Input, type InputValue } from './flow.ts'
import { readRepoRoot } from './git.ts'
import { NAMES } from './names.ts'
import { listRuns, readLiveOrchestratorPid, readState, resolveRun, resumeRun, startRun } from './orchestrator.ts'
import { isAlive, KILL_AFTER_MS } from './supervisor.ts'
import { parseEvent, type RunState } from './store.ts'
import { computeDryRunExitCode, buildDryRunSummary, EXIT_CODES, computeExitCode, buildExitSummary, fitLine, formatEventForTty, buildGrid, buildRunsTable } from './views.ts'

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
  // `--plain` (or a stdout that is no terminal) gets the plain stream instead of the live grid.
  // A dry run writes no run home for the grid to read: it always prints its trace.
  const isRedrawn = process.stdout.isTTY === true && !args.includes('--plain') && !isDryRun
  const inputs = parseInputs(loaded.flow.inputs, args.filter((a) => a !== '--dry-run' && a !== '--plain'))
  if (!inputs.ok) return refuse(inputs.errors.map((e) => `${NAMES.cli}: ${e}`))
  const sessionLauncher = new ClaudeCli()
  // A dry run never calls Claude, so it doesn't need a login either.
  const loginError = isDryRun ? null : sessionLauncher.readLoginProblem()
  if (loginError) return refuse([`${NAMES.cli}: ${loginError}`])
  const view = isRedrawn ? new RedrawnGrid() : undefined
  const startResult = await startRun(loaded.flow, repo, inputs.values, sessionLauncher,
    (line) => view ? view.scheduleRedraw() : console.log(line), { isDryRun, onStarted: (runHome) => view?.watch(runHome) })
  if (!startResult.ok) return refuse(startResult.errors)
  const { state, runHome, elapsedMs } = startResult.run
  view?.end(readGrid(runHome, state, true))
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

/** `logs [run] [--item X] [--follow]`: the run's events.log, or only one item's lines; `--follow` keeps printing until the run ends. */
async function printLogs(args: string[]): Promise<void> {
  let runArg: string | undefined
  let item: string | undefined
  let isFollowing = false
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--item' && args[i + 1] !== undefined) item = args[++i]
    else if (args[i] === '--follow') isFollowing = true
    else if (!args[i].startsWith('--') && runArg === undefined) runArg = args[i]
    else return refuse([`usage: ${NAMES.cli} logs [run] [--item X] [--follow]`])
  }
  const repo = readRepoRoot(process.cwd())
  const resolved = resolveRun(repo, runArg)
  if (!resolved.ok) return refuse(resolved.errors)
  const { runHome } = resolved
  const path = join(runHome, 'events.log')
  let printed = 0
  /** Prints the complete lines written since the last call. */
  const printNew = (): void => {
    if (!existsSync(path)) return
    const text = readFileSync(path, 'utf8')
    const end = text.lastIndexOf('\n') + 1
    for (const line of text.slice(printed, end).split('\n')) {
      if (!line) continue
      const event = parseEvent(line)
      if (item !== undefined && event?.item !== item) continue
      console.log(process.stdout.isTTY && event ? formatEventForTty(event) : line)
    }
    printed = end
  }
  printNew()
  if (!isFollowing) return
  const isRunLive = (): boolean => {
    const state = readState(runHome)
    return state !== null && readLiveOrchestratorPid(runHome, state) !== null
  }
  while (isRunLive()) {
    await new Promise((r) => setTimeout(r, 200))
    printNew()
  }
  printNew()
}

/** `status [run]`: the run as an item × node grid, printed once. */
function printStatus(runArg?: string): void {
  const repo = readRepoRoot(process.cwd())
  const resolved = resolveRun(repo, runArg)
  if (!resolved.ok) return refuse(resolved.errors)
  const { runHome, state } = resolved
  for (const line of readGrid(runHome, state, process.stdout.isTTY === true)) console.log(line)
  if (state.status === 'running') return
  console.log('')
  for (const line of buildExitSummary(state, runHome, Date.parse(state.endedAt ?? state.startedAt) - Date.parse(state.startedAt))) console.log(line)
}

/** The grid of a run read from its run home: its state, flow-file snapshot and events.log. */
function readGrid(runHome: string, state: RunState, hasColor: boolean): string[] {
  const path = join(runHome, 'events.log')
  const events = existsSync(path) ? readFileSync(path, 'utf8').split('\n').map(parseEvent).filter((e) => e !== null) : []
  // The snapshot passed the loader when the run started; its prompt files are not needed to draw it.
  const flow = parseFlow(readFileSync(join(runHome, 'flow.yaml'), 'utf8'), state.flowPath ?? join(runHome, 'flow.yaml'), { isPromptFileRead: false })
  if (!flow.ok) return [`${NAMES.cli}: the run's flow snapshot has flow errors:`, ...flow.errors.map((e) => `  ${e}`)]
  return buildGrid(state, flow.flow, events, hasColor)
}

/** The live `start` view: the grid, redrawn in place whenever the run changes and once a second for the clocks. */
class RedrawnGrid {
  private runHome?: string
  private drawnLineCount = 0
  private pending?: NodeJS.Timeout
  // Unref'd, so a run that never starts or crashes doesn't keep the process alive.
  private readonly ticker = setInterval(() => this.draw(), 1000).unref()

  watch(runHome: string): void {
    this.runHome = runHome
    this.draw()
  }

  /** Redraws soon: many events in a burst make one redraw. */
  scheduleRedraw(): void {
    this.pending ??= setTimeout(() => {
      this.pending = undefined
      this.draw()
    }, 100).unref()
  }

  /** The last frame stays on screen, drawn from the run's final state. */
  end(frame: string[]): void {
    clearInterval(this.ticker)
    clearTimeout(this.pending)
    this.paint(frame)
    process.stdout.write('\n')
  }

  private draw(): void {
    if (this.runHome === undefined) return
    const state = readState(this.runHome)
    if (state) this.paint(readGrid(this.runHome, state, true))
  }

  /** Replaces the last frame; lines are cut to the terminal so none wraps, and the frame to its height. */
  private paint(frame: string[]): void {
    const { columns, rows } = process.stdout
    const fitted = (rows ? frame.slice(0, rows - 1) : frame).map((line) => columns ? fitLine(line, columns) : line)
    const up = this.drawnLineCount ? `\x1b[${this.drawnLineCount}F` : ''
    process.stdout.write(`${up}\x1b[J${fitted.join('\n')}\n`)
    this.drawnLineCount = fitted.length
  }
}

/** `runs`: this repo's runs, newest first. */
function printRuns(): void {
  const repo = readRepoRoot(process.cwd())
  const all = listRuns(repo).map(({ state }) => {
    const ended = state.endedAt === undefined ? Date.now() : Date.parse(state.endedAt)
    return { state, elapsedMs: ended - Date.parse(state.startedAt) }
  })
  if (!all.length) {
    console.log(`no runs in this repo yet`)
    return
  }
  for (const line of buildRunsTable(all)) console.log(line)
}

/** `start <name>` finds the flow in the flows folder; anything that looks like a path is a path. */
function resolveFlowPath(repo: string, target: string): string {
  if (target.includes('/') || /\.ya?ml$/.test(target)) return resolve(process.cwd(), target)
  return join(repo, NAMES.flowsFolder, `${target}.yaml`)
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
    const flag = /^--([^=]+)(?:=(.*))?$/.exec(arg)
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
  if (input.type === 'number') return /^-?\d+(?:\.\d+)?$/.test(raw) ? Number(raw) : undefined
  return raw === 'true' ? true : raw === 'false' ? false : undefined
}

const [command, target, ...rest] = process.argv.slice(2)

async function main(): Promise<void> {
  if (command === 'start' && target) return start(target, rest)
  if (command === 'resume') return resume(process.argv.slice(3))
  if (command === 'stop') return stop(target)
  if (command === 'status') return printStatus(target)
  if (command === 'runs' && !target) return printRuns()
  if (command === 'logs') return printLogs(process.argv.slice(3))
  refuse([`usage: ${NAMES.cli} start <flow|path> [--<input> …] | resume [run] [--accept-flow-changes] | stop [run] | status [run] | logs [run] [--item X] [--follow] | runs`])
}

try {
  await main()
} catch (err) {
  console.error(`${NAMES.cli}: crashed: ${(err as Error).message}`)
  process.exitCode = EXIT_CODES.crashed
}
