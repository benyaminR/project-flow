// Orchestrator: runs a flow's top-level nodes in list order in the run worktree.
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'
import { parseDuration, type Flow } from './flow.ts'
import { undoHalfwayMerge, addRunWorktree, commitIfChanged, defaultBranch, repoName } from './git.ts'
import { NAMES } from './names.ts'
import { tail } from './shell.ts'
import { RUN_ITEM, RunStore, type RunState } from './store.ts'
import { isAlive, killStrays, readRunProcesses, Supervisor } from './supervisor.ts'
import { formatDuration } from './views.ts'

export interface RunResult { state: RunState, runHome: string, elapsedMs: number }

export type StartResult = { ok: true, run: RunResult } | { ok: false, errors: string[] }

/** The folder holding every run home of this repo. */
export function runsRoot(repo: string): string {
  return join(homedir(), NAMES.runHome, repoName(repo))
}

export async function startRun(flow: Flow, repo: string, onEvent?: (line: string) => void): Promise<StartResult> {
  const started = Date.now()
  const runId = flow.name
  const runHome = join(runsRoot(repo), runId)
  const earlier = readState(runHome)
  if (earlier) {
    const pid = liveOrchestrator(runHome, earlier)
    if (pid !== null) return { ok: false, errors: [`${NAMES.cli}: run "${runId}" is live (pid ${pid}); stop it with ${NAMES.cli} stop ${runId}`] }
    reconcileCrashed(runHome, earlier)
    return { ok: false, errors: runExists(earlier, runHome) }
  }

  const state: RunState = {
    id: runId,
    flow: flow.name,
    status: 'running',
    base: flow.base ?? defaultBranch(repo),
    branch: flow.runBranch ?? `${NAMES.product}/${runId}`,
    worktree: join(runHome, 'run'),
    nodes: Object.fromEntries(flow.nodes.map((n) => [n.id, { status: 'pending', runs: 0 }])),
  }
  const store = new RunStore(runHome, onEvent)
  const supervisor = new Supervisor(runHome)
  // Ctrl-C and `stop` (which sends TERM) do the same thing; a second one kills at once.
  // Listening before the worktree exists means an early stop is still a stop, not a crash.
  const onSignal = (): void => supervisor.stopAll(supervisor.stopping)
  process.on('SIGINT', onSignal)
  process.on('SIGTERM', onSignal)
  addRunWorktree(repo, state.worktree, state.branch, state.base)
  store.snapshotFlow(flow.source)
  store.writeState(state)
  store.event({ item: RUN_ITEM, mark: 'start', text: `run ${runId} on ${state.branch} from ${state.base}` })

  const finish = (): StartResult => {
    process.off('SIGINT', onSignal)
    process.off('SIGTERM', onSignal)
    store.writeState(state)
    return { ok: true, run: { state, runHome, elapsedMs: Date.now() - started } }
  }
  const stop = (): StartResult => {
    const undone = undoHalfwayMerge(state.worktree) ? ' · merge undone' : ''
    state.status = 'stopped'
    state.reason = 'user'
    store.event({ item: RUN_ITEM, mark: 'stop', text: `run stopped · user${undone}` })
    return finish()
  }

  for (const node of flow.nodes) {
    if (supervisor.stopping) return stop()
    const nodeState = state.nodes[node.id]
    nodeState.status = 'running'
    nodeState.runs += 1
    const n = nodeState.runs
    store.writeState(state)
    const logFolder = store.makeLogFolder(RUN_ITEM, node.id, n)
    writeFileSync(join(logFolder, 'command.sh'), node.shell + '\n')
    store.event({ item: RUN_ITEM, node: node.id, n, mark: 'start', text: `$ ${node.shell}` })
    const timeoutMs = parseDuration(node.timeout) ?? undefined
    const result = await supervisor.run(node.shell, { cwd: state.worktree, item: RUN_ITEM, node: node.id, timeoutMs })
    writeFileSync(join(logFolder, 'output.log'), result.combined)
    if (result.stopped) {
      // in-flight changes stay uncommitted in the worktree for resume
      nodeState.status = 'interrupted'
      store.event({ item: RUN_ITEM, node: node.id, n, mark: 'stop', text: 'interrupted' })
      return stop()
    }
    const sha = commitIfChanged(state.worktree, `${node.id}: ${runId}`)
    const committed = sha ? ` · committed ${sha.slice(0, 7)}` : ''
    if (result.exitCode !== 0) {
      nodeState.status = 'failed'
      nodeState.failure = result.timedOut ? `${tail(result.combined)}\ntimed out after ${node.timeout}`.trimStart() : tail(result.combined)
      const lastLine = nodeState.failure.split('\n').at(-1) ?? ''
      store.event({ item: RUN_ITEM, node: node.id, n, mark: 'fail', text: `exit ${result.exitCode}${committed} · ${lastLine}` })
      state.status = 'waiting'
      state.reason = 'needs-you'
      store.event({ item: RUN_ITEM, mark: 'wait', text: `run waiting · needs-you · ${node.id} failed` })
      return finish()
    }
    nodeState.status = 'done'
    nodeState.output = result.stdout.trim()
    store.event({ item: RUN_ITEM, node: node.id, n, mark: 'ok', text: `exit 0${committed}` })
    store.writeState(state)
  }
  state.status = 'finished'
  store.event({ item: RUN_ITEM, mark: 'ok', text: `run finished in ${formatDuration(Date.now() - started)}` })
  return finish()
}

export function readState(runHome: string): RunState | null {
  const path = join(runHome, 'state.json')
  return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) as RunState : null
}

/** A run with this id already has a run home: never clobber it, say how to clean it up. */
function runExists(earlier: RunState, runHome: string): string[] {
  return [
    `${NAMES.cli}: a run "${earlier.id}" already exists (${earlier.status}${earlier.reason ? ` · ${earlier.reason}` : ''})`,
    '  to start over, remove it first:',
    `    git worktree remove --force ${earlier.worktree}`,
    `    git branch -D ${earlier.branch}`,
    `    rm -rf ${runHome}`,
  ]
}

/** The pid of the orchestrator driving this run, if it is alive. */
export function liveOrchestrator(runHome: string, state: RunState): number | null {
  const pid = readRunProcesses(runHome)?.pid
  return state.status === 'running' && pid !== undefined && isAlive(pid) ? pid : null
}

/**
 * A run still marked `running` whose orchestrator is dead has crashed: kill the strays it left
 * behind and record it as `stopped / crashed`, so that resuming it is enough.
 */
export function reconcileCrashed(runHome: string, state: RunState): void {
  if (state.status !== 'running' || liveOrchestrator(runHome, state) !== null) return
  const killed = killStrays(runHome)
  state.status = 'stopped'
  state.reason = 'crashed'
  const store = new RunStore(runHome)
  store.writeState(state)
  const strays = killed.length ? ` · killed ${killed.length} stray process group${killed.length > 1 ? 's' : ''}` : ''
  store.event({ item: RUN_ITEM, mark: 'stop', text: `run stopped · crashed${strays}` })
}

export type Resolved = { ok: true, runHome: string, state: RunState } | { ok: false, errors: string[] }

/** `<run>` is optional when the repo has exactly one unfinished run. */
export function resolveRun(repo: string, given?: string): Resolved {
  const root = runsRoot(repo)
  const read = (id: string): { runHome: string, state: RunState | null } => {
    const runHome = join(root, id)
    const state = readState(runHome)
    if (state) reconcileCrashed(runHome, state)
    return { runHome, state }
  }
  if (given) {
    if (given !== basename(given) || given.startsWith('.')) return { ok: false, errors: [`${NAMES.cli}: "${given}" is not a run id`] }
    const { runHome, state } = read(given)
    return state ? { ok: true, runHome, state } : { ok: false, errors: [`${NAMES.cli}: no run "${given}"`] }
  }
  const unfinished = (existsSync(root) ? readdirSync(root) : [])
    .map(read)
    .filter((r): r is { runHome: string, state: RunState } => r.state !== null && r.state.status !== 'finished')
  if (unfinished.length === 1) return { ok: true, ...unfinished[0] }
  if (unfinished.length === 0) return { ok: false, errors: [`${NAMES.cli}: no unfinished run in this repo`] }
  return { ok: false, errors: [`${NAMES.cli}: more than one unfinished run, name one:`, ...unfinished.map((r) => `  ${r.state.id}`)] }
}
