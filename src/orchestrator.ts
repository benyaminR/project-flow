// Orchestrator: runs a flow's top-level nodes in list order in the run worktree.
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { basename } from 'node:path'
import type { Flow } from './flow.ts'
import { addRunWorktree, commitIfChanged, defaultBranch } from './git.ts'
import { NAMES } from './names.ts'
import { runShell, tail } from './shell.ts'
import { RunStore, type RunState } from './store.ts'

export interface RunResult { state: RunState, runHome: string, elapsedMs: number }

const ITEM = 'run'

export async function startRun(flow: Flow, repo: string, onEvent?: (line: string) => void): Promise<RunResult> {
  const started = Date.now()
  const runId = flow.name
  const runHome = join(homedir(), NAMES.runHome, basename(repo), runId)
  const store = new RunStore(runHome, onEvent)
  const state: RunState = {
    id: runId,
    flow: flow.name,
    status: 'running',
    base: flow.base ?? defaultBranch(repo),
    branch: flow.runBranch ?? `${NAMES.product}/${runId}`,
    worktree: join(runHome, 'run'),
    nodes: Object.fromEntries(flow.nodes.map((n) => [n.id, { status: 'pending', runs: 0 }])),
  }
  store.snapshotFlow(flow.source)
  store.writeState(state)
  addRunWorktree(repo, state.worktree, state.branch, state.base)
  store.event({ item: ITEM, mark: 'start', text: `run ${runId} on ${state.branch} from ${state.base}` })

  const finish = (): RunResult => {
    store.writeState(state)
    return { state, runHome, elapsedMs: Date.now() - started }
  }

  for (const node of flow.nodes) {
    const ns = state.nodes[node.id]
    ns.status = 'running'
    ns.runs += 1
    const n = ns.runs
    store.writeState(state)
    const logDir = store.executionDir(ITEM, node.id, n)
    writeFileSync(join(logDir, 'command.sh'), node.shell + '\n')
    store.event({ item: ITEM, node: node.id, n, mark: 'start', text: `$ ${node.shell}` })
    const result = await runShell(node.shell, state.worktree)
    writeFileSync(join(logDir, 'output.log'), result.combined)
    const sha = commitIfChanged(state.worktree, `${node.id}: ${runId}`)
    const committed = sha ? ` · committed ${sha.slice(0, 7)}` : ''
    if (result.exitCode !== 0) {
      ns.status = 'failed'
      ns.failure = tail(result.combined)
      const lastLine = ns.failure.split('\n').at(-1) ?? ''
      store.event({ item: ITEM, node: node.id, n, mark: 'fail', text: `exit ${result.exitCode}${committed} · ${lastLine}` })
      state.status = 'waiting'
      state.reason = 'needs-you'
      store.event({ item: ITEM, mark: 'wait', text: `run waiting · needs-you · ${node.id} failed` })
      return finish()
    }
    ns.status = 'done'
    ns.output = result.stdout.trim()
    store.event({ item: ITEM, node: node.id, n, mark: 'ok', text: `exit 0${committed}` })
    store.writeState(state)
  }
  state.status = 'finished'
  store.event({ item: ITEM, mark: 'ok', text: `run finished in ${formatDuration(Date.now() - started)}` })
  return finish()
}

export function formatDuration(ms: number): string {
  const s = Math.round(ms / 1000)
  if (s < 60) return `${s}s`
  const m = Math.floor(s / 60)
  if (m < 60) return `${m}m${String(s % 60).padStart(2, '0')}s`
  return `${Math.floor(m / 60)}h${String(m % 60).padStart(2, '0')}m`
}
