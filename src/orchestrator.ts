// Orchestrator: runs a flow's top-level nodes in list order in the run worktree.
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'
import { parseDuration, type Flow, type InputValue } from './flow.ts'
import type { AgentRunner } from './agent.ts'
import { undoHalfwayMerge, addRunWorktree, commitIfChanged, defaultBranch, git, repoName } from './git.ts'
import { NAMES } from './names.ts'
import { runGate } from './gate.ts'
import { tail } from './shell.ts'
import { RUN_ITEM, RunStore, type RunState } from './store.ts'
import { isAlive, killStrays, readRunProcesses, Supervisor, type ChildResult } from './supervisor.ts'
import { render } from './template.ts'
import { formatDuration } from './views.ts'

export interface RunResult { state: RunState, runHome: string, elapsedMs: number }

export type StartResult = { ok: true, run: RunResult } | { ok: false, errors: string[] }

/** The folder holding every run home of this repo. */
export function runsRoot(repo: string): string {
  return join(homedir(), NAMES.runHome, repoName(repo))
}

export async function startRun(
  flow: Flow, repo: string, inputs: Record<string, InputValue>, agents: AgentRunner, onEvent?: (line: string) => void,
): Promise<StartResult> {
  const started = Date.now()
  const runId = [flow.name, ...flow.inputs.filter((i) => i.default === undefined).map((i) => String(inputs[i.name]))].join('-')
  // The run id names the run home and the default run branch, so it must be one safe path segment.
  if (!/^[A-Za-z0-9._-]+$/.test(runId) || runId.includes('..')) {
    return { ok: false, errors: [`${NAMES.cli}: run id "${runId}" may only use letters, digits, ".", "_" and "-" (from the inputs without a default)`] }
  }
  const runHome = join(runsRoot(repo), runId)
  const earlier = readState(runHome)
  if (earlier) {
    const pid = liveOrchestrator(runHome, earlier)
    if (pid !== null) return { ok: false, errors: [`${NAMES.cli}: run "${runId}" is live (pid ${pid}); stop it with ${NAMES.cli} stop ${runId}`] }
    reconcileCrashed(runHome, earlier)
    return { ok: false, errors: runExists(earlier, runHome) }
  }

  const base = renderOrThrow(flow.base ?? defaultBranch(repo), { inputs, run: { id: runId } })
  const branch = renderOrThrow(flow.runBranch ?? `${NAMES.product}/${runId}`, { inputs, run: { id: runId, base } })
  const state: RunState = {
    id: runId,
    flow: flow.name,
    status: 'running',
    inputs,
    base,
    branch,
    worktree: join(runHome, 'run'),
    lastGreen: git(repo, 'rev-parse', `${base}^{commit}`),
    nodes: Object.fromEntries(flow.nodes.map((n) => [n.id, { status: 'pending', runs: 0 }])),
  }
  const store = new RunStore(runHome, onEvent)
  const supervisor = new Supervisor(runHome)
  // Ctrl-C and `stop` (which sends TERM) do the same thing; a second one kills at once.
  // Listening before the worktree exists means an early stop is still a stop, not a crash.
  // Gate checks run outside the supervisor; aborting `halt` kills them the same way.
  const halt = new AbortController()
  const onSignal = (): void => {
    supervisor.stopAll(supervisor.stopping)
    halt.abort()
  }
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
  /** Records the node as interrupted and the run as stopped; its changes stay uncommitted for resume. */
  const interrupt = (nodeId: string, n: number): StartResult => {
    state.nodes[nodeId].status = 'interrupted'
    store.event({ item: RUN_ITEM, node: nodeId, n, mark: 'stop', text: 'interrupted' })
    return stop()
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
    const scope = templateScope(state)
    const when = node.when === undefined ? { ok: true as const, text: 'true' } : render(node.when, scope)
    if (when.ok && when.text === 'false') {
      nodeState.status = 'skipped'
      store.event({ item: RUN_ITEM, node: node.id, n, mark: 'skip', text: `when ${node.when} is false` })
      store.writeState(state)
      continue
    }
    const logFolder = store.makeLogFolder(RUN_ITEM, node.id, n)
    /** Records the node's failure; null if the run carries on past it (`continue_on_error`). */
    const fail = (text: string, failure: string): StartResult | null => {
      nodeState.status = 'failed'
      nodeState.failure = failure
      store.event({ item: RUN_ITEM, node: node.id, n, mark: 'fail', text })
      if (node.continue_on_error) {
        store.writeState(state)
        return null
      }
      state.status = 'waiting'
      state.reason = 'needs-you'
      store.event({ item: RUN_ITEM, mark: 'wait', text: `run waiting · needs-you · ${node.id} failed` })
      return finish()
    }
    const whenError = !when.ok ? when.error
      : when.text !== 'true' ? `when must render true or false, got "${when.text}"`
      : undefined
    if ('gate' in node) {
      if (whenError !== undefined) {
        store.event({ item: RUN_ITEM, node: node.id, n, mark: 'start', text: `gate ${node.gate}` })
        const failed = fail(`not rendered · ${whenError}`, whenError)
        if (failed) return failed
        continue
      }
      store.event({ item: RUN_ITEM, node: node.id, n, mark: 'start', text: `gate ${node.gate}` })
      const result = await runGate(flow.gates[node.gate], state.worktree, logFolder, halt.signal)
      if (halt.signal.aborted) return interrupt(node.id, n)
      if (!result.ok) {
        const failed = fail(`check ${result.check} failed`, `check ${result.check} failed\n${result.failure}`)
        if (failed) return failed
        continue
      }
      nodeState.status = 'done'
      store.event({ item: RUN_ITEM, node: node.id, n, mark: 'ok', text: `gate ${node.gate} passed` })
      store.writeState(state)
      continue
    }
    if ('agent' in node) {
      let prompt = whenError !== undefined ? { ok: false as const, error: whenError } : render(node.prompt, scope)
      const env: Record<string, string> = {}
      for (const [name, value] of Object.entries(node.env ?? {})) {
        const rendered = render(value, scope)
        if (rendered.ok) env[name] = rendered.text
        else if (prompt.ok) prompt = rendered
      }
      if (!prompt.ok) {
        store.event({ item: RUN_ITEM, node: node.id, n, mark: 'start', text: 'agent' })
        const stop = fail(`not rendered · ${prompt.error}`, prompt.error)
        if (stop) return stop
        continue
      }
      store.event({ item: RUN_ITEM, node: node.id, n, mark: 'start', text: 'agent session' })
      const timeout = node.timeout ?? flow.defaults.timeout
      const timeoutMs = timeout === undefined ? undefined : parseDuration(timeout)!
      const session = await agents.run({ prompt: prompt.text, cwd: state.worktree, env, logFolder, timeoutMs,
        onTool: (summary) => store.event({ item: RUN_ITEM, node: node.id, n, mark: 'tool', text: summary }),
      })
      nodeState.sessions = [...nodeState.sessions ?? [], { n, turns: session.turns, durationMs: session.durationMs }]
      const sha = commitIfChanged(state.worktree, `${node.id}: ${runId}`)
      const committed = sha ? ` · committed ${sha.slice(0, 7)}` : ''
      // A usage limit never counts against a retry budget: the node is interrupted, not failed, and the run stops.
      if (session.result === 'usage-limit') {
        nodeState.status = 'interrupted'
        state.status = 'stopped'
        state.reason = 'usage-limit'
        if (session.resetsAt) state.resetsAt = session.resetsAt.toISOString()
        const resets = session.resetsAt ? `resets ${state.resetsAt}` : 'reset time unknown'
        store.event({ item: RUN_ITEM, node: node.id, n, mark: 'stop', text: `usage limit · ${resets}${committed}` })
        store.event({ item: RUN_ITEM, mark: 'stop', text: `run stopped · usage-limit · ${resets}` })
        return finish()
      }
      if (session.result !== 'success') {
        const failure = session.result === 'timeout' ? `timed out after ${timeout}`
          : `session ${session.result}${session.output ? `: ${session.output}` : ''}`
        const stop = fail(`${failure}${committed}`, failure)
        if (stop) return stop
        continue
      }
      nodeState.status = 'done'
      nodeState.output = session.output
      store.event({ item: RUN_ITEM, node: node.id, n, mark: 'ok', text: `session success${committed}` })
      store.writeState(state)
      continue
    }
    const env: Record<string, string> = {}
    let command = whenError !== undefined ? { ok: false as const, error: whenError } : render(node.shell, scope)
    for (const [name, value] of Object.entries(node.env ?? {})) {
      const rendered = render(value, scope)
      if (rendered.ok) env[name] = rendered.text
      else if (command.ok) command = rendered
    }
    // Set last: a node's env can't pretend this is a dry run.
    env[`${NAMES.envPrefix}DRY_RUN`] = '0'
    let result: ChildResult
    if (command.ok) {
      writeFileSync(join(logFolder, 'command.sh'), command.text + '\n')
      store.event({ item: RUN_ITEM, node: node.id, n, mark: 'start', text: `$ ${command.text}` })
      const timeout = node.timeout ?? flow.defaults.timeout
      result = await supervisor.run(command.text, {
        cwd: state.worktree, item: RUN_ITEM, node: node.id, env: { ...process.env, ...env },
        timeoutMs: timeout === undefined ? undefined : parseDuration(timeout)!,
      })
      if (result.stopped) {
        writeFileSync(join(logFolder, 'output.log'), result.combined)
        return interrupt(node.id, n)
      }
      if (result.timedOut) result.combined += `${result.combined && !result.combined.endsWith('\n') ? '\n' : ''}timed out after ${timeout}\n`
      writeFileSync(join(logFolder, 'output.log'), result.combined)
    } else {
      store.event({ item: RUN_ITEM, node: node.id, n, mark: 'start', text: node.shell })
      result = { exitCode: -1, stdout: '', combined: command.error, timedOut: false, stopped: false }
    }
    const sha = commitIfChanged(state.worktree, `${node.id}: ${runId}`)
    const committed = sha ? ` · committed ${sha.slice(0, 7)}` : ''
    // A timeout is a failure even if the command caught TERM and exited 0.
    if (result.exitCode !== 0 || result.timedOut) {
      const failure = tail(result.combined)
      const how = !command.ok ? 'not rendered' : result.timedOut ? 'timed out' : `exit ${result.exitCode}`
      const failed = fail(`${how}${committed} · ${failure.split('\n').at(-1) ?? ''}`, failure)
      if (failed) return failed
      continue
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

/** What templates can see: inputs, the run, and the status and output of every node that has run. */
function templateScope(state: RunState): Record<string, unknown> {
  const scope: Record<string, unknown> = {}
  for (const [id, node] of Object.entries(state.nodes)) {
    if (node.status === 'pending' || node.status === 'running') continue
    scope[id] = { status: node.status, output: node.status === 'done' ? node.output ?? '' : '' }
  }
  scope.inputs = state.inputs
  scope.run = { id: state.id, branch: state.branch, base: state.base, last_green: state.lastGreen, worktree: state.worktree }
  return scope
}

/** For templates the flow loader has already checked can always render. */
function renderOrThrow(text: string, scope: Record<string, unknown>): string {
  const rendered = render(text, scope)
  if (!rendered.ok) throw new Error(rendered.error)
  return rendered.text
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
