// Orchestrator: runs a flow's top-level nodes in list order in the run worktree.
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { Flow } from './flow.ts'
import { addRunWorktree, commitIfChanged, defaultBranch, repoName } from './git.ts'
import { NAMES } from './names.ts'
import { runGate } from './gate.ts'
import { runShell, tail } from './shell.ts'
import { RUN_ITEM, RunStore, type RunState } from './store.ts'
import { formatDuration } from './views.ts'

export interface RunResult { state: RunState, runHome: string, elapsedMs: number }

export type StartResult = { ok: true, run: RunResult } | { ok: false, errors: string[] }

export async function startRun(flow: Flow, repo: string, onEvent?: (line: string) => void): Promise<StartResult> {
  const started = Date.now()
  const runId = flow.name
  const runHome = join(homedir(), NAMES.runHome, repoName(repo), runId)
  const earlier = readState(runHome)
  if (earlier) return { ok: false, errors: runExists(earlier, runHome) }

  const state: RunState = {
    id: runId,
    flow: flow.name,
    status: 'running',
    base: flow.base ?? defaultBranch(repo),
    branch: flow.runBranch ?? `${NAMES.product}/${runId}`,
    worktree: join(runHome, 'run'),
    nodes: Object.fromEntries(flow.nodes.map((n) => [n.id, { status: 'pending', runs: 0 }])),
  }
  addRunWorktree(repo, state.worktree, state.branch, state.base)
  const store = new RunStore(runHome, onEvent)
  store.snapshotFlow(flow.source)
  store.writeState(state)
  store.event({ item: RUN_ITEM, mark: 'start', text: `run ${runId} on ${state.branch} from ${state.base}` })

  const finish = (): StartResult => {
    store.writeState(state)
    return { ok: true, run: { state, runHome, elapsedMs: Date.now() - started } }
  }

  for (const node of flow.nodes) {
    const nodeState = state.nodes[node.id]
    nodeState.status = 'running'
    nodeState.runs += 1
    const n = nodeState.runs
    store.writeState(state)
    const logFolder = store.makeLogFolder(RUN_ITEM, node.id, n)
    const fail = (text: string, failure: string): StartResult => {
      nodeState.status = 'failed'
      nodeState.failure = failure
      store.event({ item: RUN_ITEM, node: node.id, n, mark: 'fail', text })
      state.status = 'waiting'
      state.reason = 'needs-you'
      store.event({ item: RUN_ITEM, mark: 'wait', text: `run waiting · needs-you · ${node.id} failed` })
      return finish()
    }
    if ('gate' in node) {
      store.event({ item: RUN_ITEM, node: node.id, n, mark: 'start', text: `gate ${node.gate}` })
      const result = await runGate(flow.gates[node.gate], state.worktree, logFolder)
      if (!result.ok) return fail(`check ${result.check} failed`, `check ${result.check} failed\n${result.failure}`)
      nodeState.status = 'done'
      store.event({ item: RUN_ITEM, node: node.id, n, mark: 'ok', text: `gate ${node.gate} passed` })
      store.writeState(state)
      continue
    }
    writeFileSync(join(logFolder, 'command.sh'), node.shell + '\n')
    store.event({ item: RUN_ITEM, node: node.id, n, mark: 'start', text: `$ ${node.shell}` })
    const result = await runShell(node.shell, state.worktree)
    writeFileSync(join(logFolder, 'output.log'), result.combined)
    const sha = commitIfChanged(state.worktree, `${node.id}: ${runId}`)
    const committed = sha ? ` · committed ${sha.slice(0, 7)}` : ''
    if (result.exitCode !== 0) {
      const failure = tail(result.combined)
      return fail(`exit ${result.exitCode}${committed} · ${failure.split('\n').at(-1) ?? ''}`, failure)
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

function readState(runHome: string): RunState | null {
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
