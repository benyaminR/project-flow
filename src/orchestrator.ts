// Orchestrator: runs a flow's top-level nodes in list order in the run worktree, and each
// for-each item's body in its own item worktree.
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, normalize, resolve } from 'node:path'
import { flattenLockBlocks, listSections, loadFlow, parseDuration, readGate, type AskNode, type CheckOrGroup, type Flow, type FlowNode, type ForEachBlock, type InputValue, type TopLevelNode } from './flow.ts'
import type { AgentResult, SessionLauncher } from './agent.ts'
import { listBlockedCommands } from './blocked-commands.ts'
import { addItemWorktree, addRunWorktree, readChangedFiles, commitIfChanged, concludeMerge, mergeBranch, removeItemWorktreeAndBranch, abortMergeInProgress, hasBranch, readDefaultBranch, runGit, readRepoKey, readRepoName } from './git.ts'
import { NAMES } from './names.ts'
import { runGate } from './gate.ts'
import { readLastLines } from './shell.ts'
import { buildChecklistGaps, buildPrTarget, keepChecklist, readPrUrl, type ChecklistGap } from './checklist.ts'
import { MAX_QUESTION_CORRECTIONS, buildCorrection, isKeptInRunHome, readQuestions, readTurn, type QuestionsRead, type TurnRead } from './questions.ts'
import { buildAnswerPath, buildDraftPath, buildListVersionPath, buildQuestionPath, DryRunStore, listOpenQuestions, RUN_ITEM, RunStore, type ListVersion, type OpenQuestion, type Store, type AgentRound, type ItemState, type NodeState, type RunState, type SentBack, STATE_VERSION } from './store.ts'
import { isAlive, killStrays, readRunClaimPid, readRunProcesses, releaseRunClaim, Supervisor, claimRun, type CommandResult } from './supervisor.ts'
import { readReferences, render, Stub, type RenderResult } from './template.ts'
import { formatDuration, formatTraceLine, type TraceTag } from './views.ts'
import { runTester, type TestReport } from './tester.ts'
import { isShipped } from './shipped.ts'

export interface RunResult { state: RunState, runHome: string, elapsedMs: number }

export type StartResult = { ok: true, run: RunResult } | { ok: false, errors: string[] }

/** The folder holding every run home of this repo. */
export function buildRunsRoot(repo: string): string {
  return join(buildHomeFolder(), readRepoKey(repo))
}

/**
 * The folder that held this repo's run homes before they were kept apart by repo key: the repo's
 * name alone. Its runs are still listed, looked up and resumed where they are; they are never moved,
 * since their worktrees live inside.
 */
function buildOlderRunsRoot(repo: string): string {
  return join(buildHomeFolder(), readRepoName(repo))
}

export async function startRun(
  flow: Flow, repo: string, inputs: Record<string, InputValue>, sessionLauncher: SessionLauncher, onLinePrinted: (line: string) => void = () => {},
  { isDryRun = false }: { isDryRun?: boolean } = {},
): Promise<StartResult> {
  const built = buildRunId(flow, inputs)
  if (!built.ok) return built
  const { runId } = built
  const runHome = join(buildRunsRoot(repo), runId)
  // A dry run writes nothing, so it can't clash with a run, live or not.
  if (isDryRun) return startClaimedRun(flow, repo, inputs, sessionLauncher, onLinePrinted, runId, runHome, isDryRun)
  const refusal = checkNoEarlierRun(join(buildOlderRunsRoot(repo), runId), runId) ?? checkNoEarlierRun(runHome, runId)
  if (refusal) return refusal
  const claim = claimRun(runHome)
  if (!claim.ok) return { ok: false, errors: [buildLiveError(runId, claim.pid)] }
  try {
    // Another start may have come and gone while this one looked.
    return checkNoEarlierRun(runHome, runId) ?? await startClaimedRun(flow, repo, inputs, sessionLauncher, onLinePrinted, runId, runHome, isDryRun)
  } finally {
    releaseRunClaim(runHome)
    // A start that ended before writing anything leaves no empty run home behind.
    try {
      rmdirSync(runHome)
    } catch {
      // the run home holds the run
    }
  }
}

/** The flow name, followed by the run's required input values, each shortened where it is long or unsafe in a path. */
export function buildRunId(flow: Flow, inputs: Record<string, InputValue>): { ok: true, runId: string } | { ok: false, errors: string[] } {
  const runId = [flow.name, ...flow.inputs.filter((i) => i.default === undefined).map((i) => shortenInputValue(String(inputs[i.name])))].join('-')
  // The run id names the run home and the default run branch, so it must be one safe path segment.
  if (!/^[A-Za-z0-9._-]+$/.test(runId) || runId.includes('..')) {
    return { ok: false, errors: [`${NAMES.cli}: run id "${runId}" may only use letters, digits, ".", "_" and "-" (from the flow's name)`] }
  }
  return { ok: true, runId }
}

/** How many characters of an input value's words a run id keeps. */
const RUN_ID_WORDS_LENGTH = 40

/**
 * An input value as it stands in a run id: as it is when it is short and safe in a path; otherwise,
 * such as an idea or a file's path, its first words in lower case, joined by "-", and a short hash
 * of the whole value, so that two values that start alike stay apart. A file's words are its name's.
 */
function shortenInputValue(value: string): string {
  if (value.length <= RUN_ID_WORDS_LENGTH && /^[A-Za-z0-9._-]+$/.test(value) && !value.includes('..')) return value
  const isPath = /^~?\//.test(value) && !value.includes('\n')
  const words = (isPath ? basename(value) : value).toLowerCase().split(/[^a-z0-9]+/).filter(Boolean)
  let kept = ''
  for (const word of words) {
    const next = kept ? `${kept}-${word}` : word
    if (next.length > RUN_ID_WORDS_LENGTH) break
    kept = next
  }
  if (!kept && words.length) kept = words[0].slice(0, RUN_ID_WORDS_LENGTH)
  const hash = createHash('sha256').update(value).digest('hex').slice(0, 6)
  return kept ? `${kept}-${hash}` : hash
}

function buildLiveError(runId: string, pid: number): string {
  return `${NAMES.cli}: run "${runId}" is live (pid ${pid}); stop it with ${NAMES.cli} stop ${runId}`
}

/** Refuses a run id that already has a run home: live, written by a newer project-flow, or simply there. */
function checkNoEarlierRun(runHome: string, runId: string): { ok: false, errors: string[] } | null {
  const checked = readCheckedState(runHome)
  if (checked?.ok === false) return checked
  const earlier = checked?.state
  if (!earlier) return null
  const pid = readLiveOrchestratorPid(runHome, earlier)
  if (pid !== null) return { ok: false, errors: [buildLiveError(runId, pid)] }
  reconcileCrashed(runHome, earlier)
  return { ok: false, errors: buildRunExistsErrors(earlier, runHome) }
}

async function startClaimedRun(
  flow: Flow, repo: string, inputs: Record<string, InputValue>, sessionLauncher: SessionLauncher, onLinePrinted: (line: string) => void,
  runId: string, runHome: string, isDryRun: boolean,
): Promise<StartResult> {
  const started = Date.now()

  const base = renderOrThrow(flow.base ?? readDefaultBranch(repo), { inputs, run: { id: runId } })
  const branch = renderOrThrow(flow.runBranch ?? `${NAMES.product}/${runId}`, { inputs, run: { id: runId, base } })
  const state: RunState = {
    id: runId,
    flowName: flow.name,
    flowPath: flow.path,
    repo,
    status: 'running',
    inputs,
    base,
    branch,
    worktree: join(runHome, 'run'),
    lastGreen: runGit(repo, 'rev-parse', `${base}^{commit}`),
    nodes: Object.fromEntries(flow.nodes.map((n) => [n.id, { status: 'pending', runs: 0 }])),
    startedAt: new Date(started).toISOString(),
  }
  return drive(flow, repo, runHome, state, sessionLauncher, onLinePrinted, started, isDryRun, (store) => {
    if (isDryRun) onLinePrinted(`DRY RUN · nothing written under ${runHome}, no worktrees, no branches, no Claude`)
    else addRunWorktree(repo, state.worktree, state.branch, state.base)
    store.snapshotFlow(flow.source)
    store.writeState(state)
    store.appendEvent({ item: RUN_ITEM, mark: 'start', text: `run ${runId} on ${state.branch} from ${state.base}` })
  })
}

/**
 * Keeps the Mac from sleeping while this orchestrator works: `caffeinate` waits for its pid, so the
 * Mac may sleep again once the run finishes, stops or waits, since the orchestrator then ends. Where
 * there is no `caffeinate`, nothing is kept awake.
 */
function keepAwake(): void {
  const child = spawn('caffeinate', ['-i', '-w', String(process.pid)], { detached: true, stdio: 'ignore' })
  child.on('error', () => { /* no caffeinate here */ })
  child.unref()
}

/**
 * Drives a run to its end, from wherever its state says it is: done nodes are skipped (their
 * outputs stay cached), everything from the first node that isn't done runs. `prepare` readies
 * the run home once Ctrl-C and `stop` are already being listened for.
 */
async function drive(
  flow: Flow, repo: string, runHome: string, state: RunState, sessionLauncher: SessionLauncher,
  onLinePrinted: (line: string) => void, started: number, isDryRun: boolean, prepare: (store: Store) => void,
): Promise<StartResult> {
  const store: Store = isDryRun
    ? new DryRunStore((e) => onLinePrinted(formatTraceLine(e.mark === 'skip' ? 'SKIPPED' : 'FAILED', e.item, e.node ?? '', e.text)))
    : new RunStore(runHome, onLinePrinted)
  const supervisor = new Supervisor(isDryRun ? undefined : runHome)
  // Ctrl-C and `stop` (which sends TERM) do the same thing; a second one kills at once.
  // Listening before the worktree exists means an early stop is still a stop, not a crash.
  // Every child runs under the supervisor, so a second signal reaches sessionLauncher and gate checks too.
  const runStop = new AbortController()
  const sessionStop = new AbortController()
  const onSignal = (): void => {
    supervisor.stopAll(supervisor.isStopping)
    runStop.abort()
    sessionStop.abort()
  }
  process.on('SIGINT', onSignal)
  process.on('SIGTERM', onSignal)
  prepare(store)
  if (!isDryRun) keepAwake()

  const finish = (): StartResult => {
    process.off('SIGINT', onSignal)
    process.off('SIGTERM', onSignal)
    state.endedAt = new Date().toISOString()
    store.writeState(state)
    return { ok: true, run: { state, runHome, elapsedMs: Date.now() - started } }
  }
  const stop = (): StartResult => {
    const aborted = !isDryRun && abortMergeInProgress(state.worktree) ? ' · merge aborted' : ''
    state.status = 'stopped'
    state.reason = 'user'
    store.appendEvent({ item: RUN_ITEM, mark: 'stop', text: `run stopped · user${aborted}` })
    return finish()
  }

  /** Something failed that only the user can move on. */
  const waitForUser = (why: string): StartResult => {
    state.status = 'waiting'
    state.reason = 'needs-you'
    store.appendEvent({ item: RUN_ITEM, mark: 'wait', text: `run waiting · needs-you · ${why}` })
    return finish()
  }

  /** Nothing else can run until the user answers: the run waits, and an answer resumes it. */
  const waitForAnswers = (): StartResult => {
    state.status = 'waiting'
    state.reason = 'question'
    store.appendEvent({ item: RUN_ITEM, mark: 'wait', text: `run waiting · question · ${listOpenQuestions(state).join(', ')}` })
    return finish()
  }

  /** Why the run must stop now, if it must: a user stop or a usage limit, from any node or item. */
  const finishIfStopping = (): StartResult | null => {
    if (run.usageLimit !== undefined) {
      const { resetsAt } = run.usageLimit
      state.status = 'stopped'
      state.reason = 'usage-limit'
      if (resetsAt) state.resetsAt = resetsAt.toISOString()
      store.appendEvent({ item: RUN_ITEM, mark: 'stop', text: `run stopped · usage-limit · ${resetsAt ? `resets ${state.resetsAt}` : 'reset time unknown'}` })
      return finish()
    }
    return supervisor.isStopping || runStop.signal.aborted ? stop() : null
  }
  const run: RunContext = { flow, repo, runHome, state, store, sessionLauncher, supervisor, stopSignal: runStop.signal, locks: new Map(), isDryRun, printTrace: onLinePrinted, sessionStop,
    resumingForEaches: new Set(flow.nodes.filter((node) => state.nodes[node.id].items !== undefined).map((node) => node.id)) }
  const topLevel: Caller = { item: RUN_ITEM, worktree: state.worktree, nodes: state.nodes, scope: () => buildTemplateScope(state, runHome) }

  try {
    /** Runs one top-level node that is no for-each. */
    const runTopLevelNode = (node: FlowNode, caller = topLevel): ReturnType<typeof runNode> => {
      const forEachesOverNode = flow.nodes.filter((b): b is ForEachBlock => 'for_each' in b && readReferences(b.for_each)[0][0] === node.id)
      return runNode(run, node, caller, () => {
        // A stubbed node's stub output is no item list: its for-each iterates over the stub item.
        if (isDryRun && !isRunInDryRun(node)) return undefined
        for (const block of forEachesOverNode) {
          const list = parseItemList(block, buildTemplateScope(state, runHome))
          if (!list.ok) return `for-each "${block.id}": ${list.error}`
        }
        return undefined
      })
    }
    const hasQuarantinedItems = (node: TopLevelNode): boolean => Object.values(state.nodes[node.id].items ?? {}).some((i) => i.status === 'quarantined')
    const resumeIndex = findResumeIndex(flow.nodes, state.nodes)
    // An older version ran or skipped the nodes after a failed for-each: they are still to do.
    const first = flow.nodes.at(resumeIndex)
    if (first !== undefined && 'for_each' in first && !first.continue_on_error) {
      for (const node of flow.nodes.slice(resumeIndex + 1)) state.nodes[node.id].status = 'pending'
    }
    for (let i = resumeIndex; i < flow.nodes.length; i++) {
      const node = flow.nodes[i]
      const stopped = finishIfStopping()
      if (stopped) return stopped
      if ('for_each' in node) {
        const isDone = await runForEach(run, node)
        const stopped = finishIfStopping()
        if (stopped) return stopped
        if (state.nodes[node.id].status === 'asking') return waitForAnswers()
        if (!isDone && !node.continue_on_error) {
          const failure = state.nodes[node.id].failure ?? `${node.id} failed`
          if (await runHandlers(run, node, topLevel, failure) === 'interrupted') return finishIfStopping() ?? stop()
          // No later node works on what is incomplete, whatever its continue_on_error: that covers its own
          // failure only. They stay pending, so that a resume runs them once every item is done.
          return waitForUser(`${node.id} failed${hasQuarantinedItems(node) ? ', items are quarantined' : ''}`)
        }
        continue
      }
      if (node.together !== undefined) {
        const group = listGroup(flow.nodes, i)
        // Resumed halfway, only those that aren't done run; reached again after work was sent back, all of them do.
        const left = i === resumeIndex ? group.filter((n) => !isCompleted(n, state.nodes[n.id])) : group
        const outcomes = await Promise.all(left.map((n) => runTopLevelNode(n, { ...topLevel, isTogether: true })))
        if (outcomes.includes('interrupted')) return finishIfStopping() ?? stop()
        const failed = left.filter((n, k) => outcomes[k] === 'failed' && !n.continue_on_error)
        if (failed.length) return waitForUser(failed.map((n) => `${n.id} failed`).join(', '))
        i += group.length - 1 - group.indexOf(node)
        continue
      }
      const outcome = await runTopLevelNode(node)
      if (outcome === 'interrupted') return finishIfStopping() ?? stop()
      if (outcome === 'asking' && run.isPrClosed) {
        state.status = 'stopped'
        state.reason = 'pr-closed'
        store.appendEvent({ item: RUN_ITEM, mark: 'stop', text: 'run stopped · pr-closed · the pull request was closed on GitHub' })
        return finish()
      }
      // An open question at top level stops the run there: nothing after it can run without the answer.
      if (outcome === 'asking') return finishIfStopping() ?? waitForAnswers()
      if (outcome === 'failed' && !node.continue_on_error) {
        const failure = state.nodes[node.id].failure ?? ''
        if (await runHandlers(run, node, topLevel, failure) === 'interrupted') return finishIfStopping() ?? stop()
        const target = sendBack(node, flow.nodes, state.nodes, failure)
        if (target !== undefined) { i = target - 1; continue }
        const why = node.retry_from === undefined ? `${node.id} failed` : `${node.id} failed · ${BUDGET_USED_UP}`
        return waitForUser(why)
      }
    }
    // A for-each with continue_on_error lets later nodes run, but its quarantined items still need a human.
    const forEachesWithQuarantine = flow.nodes.filter(hasQuarantinedItems)
    if (forEachesWithQuarantine.length) {
      return waitForUser(`${forEachesWithQuarantine.map((node) => `${node.id} failed`).join(', ')}, items are quarantined`)
    }
    state.status = 'finished'
    store.appendEvent({ item: RUN_ITEM, mark: 'ok', text: `run finished in ${formatDuration(Date.now() - started)}` })
    return finish()
  } catch (err) {
    // The orchestrator itself broke: record it as crashed, so the run can be resumed.
    supervisor.stopAll(true)
    state.status = 'stopped'
    state.reason = 'crashed'
    store.appendEvent({ item: RUN_ITEM, mark: 'stop', text: `run stopped · crashed · ${(err as Error).message.split('\n')[0]}` })
    return finish()
  }
}

export async function resumeRun(
  repo: string, runArg: string | undefined, isFlowChangeAccepted: boolean, sessionLauncher: SessionLauncher, onLinePrinted?: (line: string) => void,
): Promise<StartResult> {
  const resolved = resolveRun(repo, runArg)
  if (!resolved.ok) return resolved
  const { runHome } = resolved
  const claim = claimRun(runHome)
  if (!claim.ok) return { ok: false, errors: [buildLiveError(resolved.state.id, claim.pid)] }
  try {
    return await resumeClaimedRun(repo, runHome, isFlowChangeAccepted, sessionLauncher, onLinePrinted)
  } finally {
    releaseRunClaim(runHome)
  }
}

async function resumeClaimedRun(
  repo: string, runHome: string, isFlowChangeAccepted: boolean, sessionLauncher: SessionLauncher, onLinePrinted?: (line: string) => void,
): Promise<StartResult> {
  const started = Date.now()
  // Read again once claimed: another resume may have run it on since.
  const resolved = readRun(runHome)
  if (!resolved?.ok) return resolved ?? { ok: false, errors: [`${NAMES.cli}: run home ${runHome} has no state`] }
  const { state } = resolved
  const pid = readLiveOrchestratorPid(runHome, state)
  if (pid !== null) return { ok: false, errors: [buildLiveError(state.id, pid)] }
  if (state.status === 'finished') return { ok: false, errors: [`${NAMES.cli}: run "${state.id}" is finished; a finished run can't be resumed`] }
  const flowPath = state.flowPath ?? join(repo, NAMES.flowsFolder, `${state.flowName}.yaml`)
  if (!existsSync(flowPath)) return { ok: false, errors: [`${NAMES.cli}: the flow file ${flowPath} of run "${state.id}" is gone`] }
  const loaded = loadFlow(flowPath)
  if (!loaded.ok) return { ok: false, errors: [`${NAMES.cli}: ${flowPath} has flow errors:`, ...loaded.errors.map((e) => `  - ${e}`)] }
  const flow = loaded.flow
  const snapshotPath = join(runHome, 'flow.yaml')
  if (!existsSync(snapshotPath)) return { ok: false, errors: [`${NAMES.cli}: the flow snapshot ${snapshotPath} of run "${state.id}" is gone`] }
  const snapshot = readFileSync(snapshotPath, 'utf8')
  if (flow.source !== snapshot && !isFlowChangeAccepted && !isShipped(flowPath)) {
    return { ok: false, errors: [
      `${NAMES.cli}: the flow file ${flowPath} changed since run "${state.id}" started`,
      `  to resume on the changed flow: ${NAMES.cli} resume ${state.id} --accept-flow-changes`,
    ] }
  }
  const missing = findMissingWorkspace(repo, state)
  if (missing.length) return { ok: false, errors: [`${NAMES.cli}: run "${state.id}" can't be resumed:`, ...missing.map((m) => `  - ${m}`)] }
  const loginError = sessionLauncher.readLoginProblem()
  if (loginError) return { ok: false, errors: [`${NAMES.cli}: ${loginError}`] }

  for (const node of flow.nodes) state.nodes[node.id] ??= { status: 'pending', runs: 0 }
  // A crashed orchestrator left its nodes running: they were interrupted as much as stopped ones were.
  for (const node of Object.values(state.nodes)) {
    for (const nodeState of [node, ...Object.values(node.items ?? {}).flatMap((item) => Object.values(item.nodes))]) {
      if (nodeState.status === 'running') nodeState.status = 'interrupted'
    }
  }
  state.flowPath = flowPath
  state.status = 'running'
  delete state.reason
  delete state.resetsAt
  delete state.endedAt
  return drive(flow, repo, runHome, state, sessionLauncher, onLinePrinted ?? (() => {}), started, false, (store) => {
    killStrays(runHome)
    store.snapshotFlow(flow.source)
    store.writeState(state)
    store.appendEvent({ item: RUN_ITEM, mark: 'start', text: `run ${state.id} resumed on ${state.branch}` })
  })
}

/** The recorded worktrees and branches a resume needs that no longer exist: the run's, and every started item's not yet done. */
function findMissingWorkspace(repo: string, state: RunState): string[] {
  const missing: string[] = []
  const check = (what: string, worktree: string, branch: string): void => {
    if (!existsSync(worktree)) missing.push(`${what} worktree ${worktree} is gone`)
    if (!hasBranch(repo, branch)) missing.push(`${what} branch ${branch} is gone`)
  }
  check('the run', state.worktree, state.branch)
  for (const node of Object.values(state.nodes)) {
    for (const [id, item] of Object.entries(node.items ?? {})) {
      if (item.startSha !== undefined && item.status !== 'done') check(`item ${id}'s`, item.worktree, item.branch)
    }
  }
  return missing
}

/**
 * Where a body picks up on resume: at its first node that hasn't completed. A node that failed
 * with continue_on_error completed, unless it is a for-each: its quarantined items run again.
 * Everything after the first node that didn't complete runs again.
 */
function findResumeIndex(body: TopLevelNode[], nodes: Record<string, NodeState>): number {
  const at = body.findIndex((node) => !isCompleted(node, nodes[node.id]))
  return at === -1 ? body.length : at
}

function isCompleted(node: TopLevelNode, { status }: NodeState): boolean {
  return status === 'done' || status === 'skipped' || (status === 'failed' && node.continue_on_error === true && !('for_each' in node))
}

/** The nodes that run at the same time as the one at `index`: those next to it with the same `together`. */
function listGroup(body: TopLevelNode[], index: number): FlowNode[] {
  const isIn = (node: TopLevelNode | undefined): boolean => node?.together === body[index].together
  let [from, to] = [index, index]
  while (from > 0 && isIn(body[from - 1])) from--
  while (isIn(body[to + 1])) to++
  return body.slice(from, to + 1) as FlowNode[]
}

export interface RunContext {
  flow: Flow, repo: string, runHome: string, state: RunState, store: Store
  sessionLauncher: SessionLauncher, supervisor: Supervisor, stopSignal: AbortSignal
  /** A dry run stubs every node but `dry_run: run` shells, and prints a trace through `trace`. */
  isDryRun: boolean
  printTrace: (line: string) => void
  /** Set once the run's pull request was closed on GitHub while it waited at the merge: the run stops. */
  isPrClosed?: boolean
  /** Set once an agent session hits its usage limit: the run stops. */
  usageLimit?: { resetsAt?: Date }
  /** Fires when the run stops, by the user or on a usage limit: every running session is stopped. */
  sessionStop: AbortController
  /** The for-eaches that already had items when the run resumed: they pick their items up again, once. */
  resumingForEaches: Set<string>
  /** This run's locks, by name: the item holding each, and the items behind it in arrival order. */
  locks: Map<string, { holder?: string, behind: { item: string, admit: () => void }[] }>
}

/** Waits until `item` holds the lock `name`; items are let through first come, first served. */
async function acquireLock(run: RunContext, name: string, item: string, node: string, n: number): Promise<void> {
  const lock = run.locks.get(name) ?? { behind: [] }
  run.locks.set(name, lock)
  // An item resumed inside a locked section was given the lock before anything else ran.
  if (lock.holder === item) return
  if (lock.holder === undefined) {
    lock.holder = item
    run.state.locks = { ...run.state.locks, [name]: item }
    return
  }
  run.store.appendEvent({ item, node, n, mark: 'wait', text: `waiting for lock ${name} · held by ${lock.holder}` })
  await new Promise<void>((admit) => lock.behind.push({ item, admit }))
}

/** Hands the lock `name` to the item that has waited longest, if any. */
function releaseLock(run: RunContext, name: string, isKeptOnRecord = false): void {
  const lock = run.locks.get(name)!
  const next = lock.behind.shift()
  lock.holder = next?.item
  // A stopping run keeps who held each lock on record: the run view of the stopped run still shows it.
  if (!isStopping(run) && !isKeptOnRecord) {
    const locks = { ...run.state.locks }
    if (next === undefined) delete locks[name]
    else locks[name] = next.item
    run.state.locks = locks
  }
  next?.admit()
}

/** Whether the run is stopping: by the user, or on a usage limit. */
function isStopping(run: RunContext): boolean {
  return run.supervisor.isStopping || run.stopSignal.aborted || run.usageLimit !== undefined
}

/**
 * The caller: where a node runs, top-level in the run worktree or for one item in its item worktree.
 * `startSha` is where an item started, for gate path filters; top-level nodes have none.
 */
export interface Caller {
  item: string, worktree: string, nodes: Record<string, NodeState>, scope: () => Record<string, unknown>, startSha?: string
  /** The item branch a merge merges into the run branch; top-level nodes have none. */
  branch?: string
  /** Fires when the item's for-each runs past its timeout: the node is interrupted, as on a stop. */
  deadline?: AbortSignal
  /**
   * The item worktree, when the node runs in the run worktree inside a lock block: a gate's path
   * filter takes the item's own changes from here, not other items' merges into the run branch.
   */
  itemWorktree?: string
  /** Fires when nothing else in the for-each can run: an open question stops waiting, and the run waits for its answer. */
  runWaits?: AbortSignal
  /** Other nodes run in the same worktree at the same time. */
  isTogether?: boolean
  /** Called when the item starts and stops waiting for an answer: while it waits, it gives up its place. */
  onAsking?: (isAsking: boolean) => void
  /** Whether an item whose answer is in may go on: only once it has a place among the items at work. */
  hasPlace?: () => boolean
  /** Whether the list, read again, says the item is done: what it asks needs no answer any more. */
  isSettled?: () => boolean
}

/**
 * Runs one shell, gate or agent node and records its run. `checkOutput` may still fail a node
 * whose command passed, by returning why. `interrupted` means the run is stopping.
 */
async function runNode(
  run: RunContext, node: FlowNode, caller: Caller, checkOutput?: () => string | undefined,
): Promise<'done' | 'failed' | 'skipped' | 'interrupted' | 'asking'> {
  const { flow, state, store, sessionLauncher, supervisor, stopSignal } = run
  const { item } = caller
  const nodeState = caller.nodes[node.id]
  // A question still open is the same question: it keeps its run, and waits for its answer again.
  const isReopened = ('ask' in node || ('agent' in node && node.can_ask === true)) && nodeState.status === 'asking'
  // An interrupted node runs again on resume without charging its budget.
  const isContinuing = nodeState.status === 'interrupted'
  if (isContinuing) nodeState.unchargedRuns = (nodeState.unchargedRuns ?? 0) + 1
  if (!isReopened) {
    nodeState.status = 'running'
    nodeState.runs += 1
    nodeState.startedAt = new Date().toISOString()
    delete nodeState.endedAt
  }
  const n = nodeState.runs
  store.writeState(state)
  // A handler's caller already carries its own failure as last_failure.
  const scope = { last_failure: nodeState.lastFailure ?? '', ...caller.scope() }
  const when: RenderResult = node.when === undefined || isReopened ? { ok: true, text: 'true' } : render(node.when, scope)
  if (when.ok && when.text === 'false') {
    nodeState.status = 'skipped'
    nodeState.endedAt = new Date().toISOString()
    store.appendEvent({ item, node: node.id, n, mark: 'skip', text: `when ${node.when} is false` })
    store.writeState(state)
    return 'skipped'
  }
  const fail = (text: string, failure: string): 'failed' => {
    nodeState.status = 'failed'
    nodeState.failure = failure
    nodeState.endedAt = new Date().toISOString()
    store.appendEvent({ item, node: node.id, n, mark: 'fail', text })
    store.writeState(state)
    return 'failed'
  }
  const pass = (text: string): 'done' | 'failed' => {
    nodeState.status = 'done'
    const outputError = checkOutput?.()
    if (outputError !== undefined) return fail(outputError, outputError)
    nodeState.endedAt = new Date().toISOString()
    store.appendEvent({ item, node: node.id, n, mark: 'ok', text })
    store.writeState(state)
    return 'done'
  }
  /** Records the node as interrupted: it runs again on resume, without charging its budget. */
  const interrupt = (text = 'interrupted'): 'interrupted' => {
    nodeState.status = 'interrupted'
    nodeState.endedAt = new Date().toISOString()
    store.appendEvent({ item, node: node.id, n, mark: 'stop', text })
    store.writeState(state)
    return 'interrupted'
  }
  const whenError = !when.ok ? when.error
    : when.stubbed ? undefined
    : when.text !== 'true' ? `when must render true or false, got "${when.text}"`
    : undefined
  // A dry run can't decide a `when` over stub output; it walks the node, as more of the logic gets checked.
  if (when.ok && when.stubbed) run.printTrace(formatTraceLine('STUBBED', item, node.id, `when ${node.when} renders stub output · taken as true`))
  if (run.isDryRun) return dryRunNode(run, node, caller, scope, whenError, pass, fail)
  if ('ask' in node) return runAsk(run, node, caller, n, scope, whenError, isReopened, pass, fail)
  if ('test' in node) {
    const skip = (text: string): 'skipped' => {
      nodeState.status = 'skipped'
      nodeState.endedAt = new Date().toISOString()
      store.appendEvent({ item, node: node.id, n, mark: 'skip', text })
      store.writeState(state)
      return 'skipped'
    }
    if (whenError !== undefined) return fail(`not rendered · ${whenError}`, whenError)
    return runTester(run, node, caller, n, scope, { pass, fail, skip, interrupt })
  }
  const logFolder = store.makeLogFolder(item, node.id, n)
  const commitMessage = `${node.id}: ${item === RUN_ITEM ? state.id : `${state.id}/${item}`}`
  if ('gate' in node) {
    store.appendEvent({ item, node: node.id, n, mark: 'start', text: `gate ${node.gate}` })
    if (whenError !== undefined) return fail(`not rendered · ${whenError}`, whenError)
    const changed = caller.startSha === undefined ? undefined : readChangedFiles(caller.itemWorktree ?? caller.worktree, caller.startSha)
    const timeout = node.timeout ?? flow.defaults.timeout
    const gateDeadline = timeout === undefined ? undefined : AbortSignal.timeout(parseDuration(timeout)!)
    const signals = [stopSignal, caller.deadline, gateDeadline].filter((signal) => signal !== undefined)
    const gate = readGate(node.gate, flow.gates[node.gate], caller.worktree)
    if (!gate.ok) return fail(gate.error, gate.error)
    const result = await runGate(gate.gate, caller.worktree, logFolder, {
      supervisor, item, node: node.id, signal: AbortSignal.any(signals), changedFiles: changed,
      env: buildGateEnv(run, logFolder, readChangeStart(caller.worktree, state.lastGreen)),
      onCheckSkipped: (text) => store.appendEvent({ item, node: node.id, n, mark: 'skip', text }),
    })
    if (stopSignal.aborted || caller.deadline?.aborted) return interrupt()
    if (gateDeadline?.aborted) return fail(`timed out after ${timeout}`, `timed out after ${timeout}`)
    if (!result.ok) return fail(`check ${result.checkId} failed`, `check ${result.checkId} failed\n${result.failure}`)
    // A green top-level gate checked the run branch as it is: items start from there, with whatever was brought in.
    if (item === RUN_ITEM) {
      state.lastGreen = runGit(state.worktree, 'rev-parse', 'HEAD')
      return pass(`gate ${node.gate} passed · last green ${state.lastGreen.slice(0, 7)}`)
    }
    return pass(`gate ${node.gate} passed`)
  }
  if ('merge' in node) {
    store.appendEvent({ item, node: node.id, n, mark: 'start', text: `merge ${caller.branch} into ${state.branch}` })
    if (whenError !== undefined) return fail(`not rendered · ${whenError}`, whenError)
    // A merge always runs in the run worktree, whichever caller it is called from.
    const at: Caller = { ...caller, worktree: state.worktree }
    nodeState.preSha = runGit(at.worktree, 'rev-parse', 'HEAD')
    nodeState.mergedSha = ''
    const merged = mergeBranch(at.worktree, caller.branch!, commitMessage)
    writeFileSync(join(logFolder, 'combined.log'), merged.ok ? '' : merged.output + '\n')
    if (merged.ok) {
      nodeState.mergedSha = merged.sha
      return pass(`merged ${merged.sha.slice(0, 7)}`)
    }
    // A conflict: the on_failure handlers are a rescue, run in the run worktree with the merge in progress.
    const conflict = `merge conflict in ${merged.conflicts.join(', ')}`
    store.writeState(state)
    if (await runHandlers(run, node, at, conflict) === 'interrupted') return interrupt()
    const concluded = concludeMerge(at.worktree, merged.conflicts, commitMessage, nodeState.preSha)
    if (!concluded.ok) return fail(`${conflict} · ${concluded.reason} · merge aborted`, `${conflict}\n${concluded.reason}`)
    nodeState.mergedSha = concluded.sha
    return pass(`conflict resolved · merged ${concluded.sha.slice(0, 7)}`)
  }
  if ('agent' in node) {
    let prompt = whenError !== undefined ? { ok: false as const, error: whenError } : render(node.prompt, scope)
    // A session that only reads must not lock the git index while another node next to it commits.
    const env: Record<string, string> = caller.isTogether ? { GIT_OPTIONAL_LOCKS: '0' } : {}
    for (const [name, value] of Object.entries(node.env ?? {})) {
      const rendered = render(value, scope)
      if (rendered.ok) env[name] = rendered.text
      else if (prompt.ok) prompt = rendered
    }
    if (!prompt.ok) {
      store.appendEvent({ item, node: node.id, n, mark: 'start', text: 'agent' })
      return fail(`not rendered · ${prompt.error}`, prompt.error)
    }
    // A session that was interrupted left its work behind; the fresh one picks it up.
    if (isContinuing) prompt = { ok: true, text: `${prompt.text}\n\n${CONTINUE_HINT}` }
    // A reopened round starts no session of its own: its answer goes to the one that asked.
    if (!isReopened) store.appendEvent({ item, node: node.id, n, mark: 'start', text: isContinuing ? 'agent session · continuing' : 'agent session' })
    const timeout = node.timeout ?? flow.defaults.timeout
    const timeoutMs = timeout === undefined ? undefined : parseDuration(timeout)!
    const launch = async (text: string, folder: string, continuedSessionId?: string): Promise<AgentResult> => {
      const result = await sessionLauncher.run({ prompt: text, cwd: caller.worktree, env, logFolder: folder, timeoutMs,
        onToolCalled: (summary) => store.appendEvent({ item, node: node.id, n, mark: 'tool', text: summary }),
        signal: caller.deadline === undefined ? run.sessionStop.signal : AbortSignal.any([run.sessionStop.signal, caller.deadline]),
        supervisor, item, node: node.id, writesQuestions: node.writes_questions, canAsk: node.can_ask, continuedSessionId,
        blockedCommands: listBlockedCommands(flow.defaults, node),
        onCommandRefused: (text) => store.appendEvent({ item, node: node.id, n, mark: 'skip', text }),
      })
      nodeState.sessions = [...nodeState.sessions ?? [], { run: n, turns: result.turns, durationMs: result.durationMs }]
      return result
    }
    // An approval's No continues the earlier session with the user's comment; a session that is gone
    // starts fresh, with every earlier question and answer.
    const sentBack = nodeState.sentBack
    let session: AgentResult | undefined
    let folder = logFolder
    if (isReopened) {
      // A round of questions is still open: its answer goes to the session below.
    } else if (sentBack !== undefined && nodeState.sessionId !== undefined) {
      store.appendEvent({ item, node: node.id, n, mark: 'start', text: 'sent back by an approval · continuing its session' })
      session = await launch(buildSentBackMessage(sentBack), logFolder, nodeState.sessionId)
      if (session.isSessionLost) {
        folder = join(logFolder, 'fresh')
        mkdirSync(folder, { recursive: true })
        store.appendEvent({ item, node: node.id, n, mark: 'start', text: 'session gone · fresh session with the earlier answers' })
        session = await launch(`${prompt.text}\n\n${buildEarlierAnswers(nodeState.earlierAnswers ?? [sentBack])}`, folder)
      }
    } else {
      // A fresh session of an agent that already asked has every earlier round with it.
      // Sent back before any session of it ran: the comment is all there is to say.
      const earlier = [
        ...sentBack === undefined ? [] : [nodeState.sessions?.length ? buildEarlierAnswers(nodeState.earlierAnswers ?? [sentBack]) : buildSentBackMessage(sentBack)],
        ...nodeState.rounds?.length ? [buildEarlierRounds(nodeState.rounds)] : [],
      ]
      session = await launch([prompt.text, ...earlier].join('\n\n'), logFolder)
    }
    for (;;) {
      if (session !== undefined) {
        if (session.sessionId !== undefined) nodeState.sessionId = session.sessionId
        // An unreadable question list, or a can_ask turn that ends with neither questions nor
        // <finished/>, goes back to the same session with what was wrong, at most MAX_QUESTION_CORRECTIONS times.
        let questions: QuestionsRead | undefined
        let turn: TurnRead | undefined
        for (let correction = 1; session.outcome === 'success' && (node.writes_questions || node.can_ask); correction++) {
          const read = node.can_ask ? turn = readTurn(session.output, caller.worktree, run.runHome) : questions = readQuestions(session.output, caller.worktree)
          if (read.ok || correction > MAX_QUESTION_CORRECTIONS || session.sessionId === undefined) break
          const correctionFolder = join(folder, `correction-${correction}`)
          mkdirSync(correctionFolder, { recursive: true })
          store.appendEvent({ item, node: node.id, n, mark: 'start', text: `${node.can_ask ? 'turn' : 'questions'} unreadable · correction ${correction} of ${MAX_QUESTION_CORRECTIONS} · ${read.error}` })
          session = await launch(buildCorrection(read.error, { canAsk: node.can_ask }), correctionFolder, session.sessionId)
        }
        // A user stop leaves the session's changes uncommitted for resume.
        if (session.outcome !== 'success' && (supervisor.isStopping || stopSignal.aborted || caller.deadline?.aborted)) return interrupt()
        // The comment was handed over; an interrupted session gets it again on resume.
        if (session.outcome !== 'usage-limit') delete nodeState.sentBack
        const sha = commitIfChanged(caller.worktree, commitMessage)
        const committed = sha ? ` · committed ${sha.slice(0, 7)}` : ''
        // A usage limit never counts against a retry budget: the node is interrupted, not failed, and the run stops.
        if (session.outcome === 'usage-limit') {
          run.usageLimit ??= { resetsAt: session.resetsAt }
          run.sessionStop.abort()
          const resets = session.resetsAt ? `resets ${session.resetsAt.toISOString()}` : 'reset time unknown'
          return interrupt(`usage limit · ${resets}${committed}`)
        }
        // A session stopped because another one hit the usage limit: its work is committed, its run not charged.
        if (session.outcome !== 'success' && run.usageLimit !== undefined) return interrupt(`stopped · usage limit${committed}`)
        if (session.outcome !== 'success') {
          const failure = session.outcome === 'timeout' ? `timed out after ${timeout}`
            : `session ${session.outcome}${session.output ? `: ${session.output}` : ''}`
          return fail(`${failure}${committed}`, failure)
        }
        if (questions !== undefined) {
          if (!questions.ok) return fail(`questions unreadable · ${questions.error}${committed}`, questions.error)
          nodeState.output = JSON.stringify(questions.questions)
          return pass(`${questions.questions.length} questions${committed}`)
        }
        if (turn === undefined) {
          nodeState.output = session.output
          return pass(`session success${committed}`)
        }
        if (!turn.ok) return fail(`turn unreadable · ${turn.error}${committed}`, turn.error)
        if (turn.finished) {
          nodeState.output = turn.output
          return pass(`finished${committed}`)
        }
        // A round of questions: the node asks, as an ask node does, until its answer is in.
        const round = (nodeState.rounds?.length ?? 0) + 1
        writeQuestion(run, `${item}/${node.id}-${n}.${round}`, {
          item, node: node.id, label: node.label ?? node.id, isApproval: false, isRound: true, questions: turn.questions, ...turn.decided.length && { decided: turn.decided },
          // The earlier rounds' answers, so that the user can change one with this round's answer.
          ...nodeState.rounds?.length && { earlier: buildPlanning(nodeState.rounds) },
        })
        nodeState.round = round
        nodeState.status = 'asking'
        store.appendEvent({ item, node: node.id, n, mark: 'wait', text: `asking · round ${round}${committed} · ${(turn.questions as Question[]).map((q) => q.title).join(', ')}` })
        store.writeState(state)
      }
      const round = nodeState.round!
      const id = `${item}/${node.id}-${n}.${round}`
      const { questions, decided = [] } = JSON.parse(readFileSync(buildQuestionPath(run.runHome, id), 'utf8')) as { questions: Question[], decided?: string[] }
      const answer = await awaitAnswer(run, caller, id, questions, decided.length)
      if (answer === null) return 'asking'
      if (!answer.ok) return fail(`answer unreadable · ${answer.error}`, answer.error)
      // An earlier answer changed with this one goes to the session with it.
      const changed = answer.changed?.length ? changeEarlierAnswers(nodeState, answer.changed) : { ok: true as const, text: '' }
      if (!changed.ok) return fail(`answer unreadable · ${changed.error}`, changed.error)
      nodeState.rounds = [...nodeState.rounds ?? [], {
        questions, answers: answer.answers, ...decided.length && { decided: decided.map((d, i) => ({ decided: d, answer: answer.decided?.[i] ?? d })) },
        ...answer.attachments?.length && { attachments: answer.attachments },
      }]
      delete nodeState.round
      nodeState.status = 'running'
      folder = join(logFolder, `round-${round}`)
      mkdirSync(folder, { recursive: true })
      store.appendEvent({ item, node: node.id, n, mark: 'start', text: `round ${round} answered · continuing its session` })
      store.writeState(state)
      session = await launch(buildRoundAnswers(nodeState.rounds.at(-1)!, changed.text), folder, nodeState.sessionId)
      if (session.isSessionLost) {
        folder = join(folder, 'fresh')
        mkdirSync(folder, { recursive: true })
        store.appendEvent({ item, node: node.id, n, mark: 'start', text: 'session gone · fresh session with the earlier questions and answers' })
        session = await launch(`${prompt.text}\n\n${buildEarlierRounds(nodeState.rounds)}`, folder)
      }
    }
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
  let result: CommandResult
  if (command.ok) {
    writeFileSync(join(logFolder, 'command.sh'), command.text + '\n')
    store.appendEvent({ item, node: node.id, n, mark: 'start', text: `$ ${command.text}` })
    const timeout = node.timeout ?? flow.defaults.timeout
    result = await supervisor.run(command.text, {
      cwd: caller.worktree, item, node: node.id, env: { ...process.env, ...env },
      timeoutMs: timeout === undefined ? undefined : parseDuration(timeout)!,
      signal: caller.deadline,
    })
    if (result.isInterrupted) {
      writeFileSync(join(logFolder, 'combined.log'), result.combined)
      return interrupt()
    }
    if (result.hasTimedOut) result.combined += `${result.combined && !result.combined.endsWith('\n') ? '\n' : ''}timed out after ${timeout}\n`
    writeFileSync(join(logFolder, 'combined.log'), result.combined)
  } else {
    store.appendEvent({ item, node: node.id, n, mark: 'start', text: node.shell })
    result = { exitCode: -1, stdout: '', combined: command.error, hasTimedOut: false, isInterrupted: false }
  }
  const sha = commitIfChanged(caller.worktree, commitMessage)
  const committed = sha ? ` · committed ${sha.slice(0, 7)}` : ''
  // A timeout is a failure even if the command caught TERM and exited 0.
  if (result.exitCode !== 0 || result.hasTimedOut) {
    const failure = readLastLines(result.combined)
    const how = !command.ok ? 'not rendered' : result.hasTimedOut ? 'timed out' : `exit ${result.exitCode}`
    return fail(`${how}${committed} · ${failure.split('\n').at(-1) ?? ''}`, failure)
  }
  nodeState.output = result.stdout.trim()
  return pass(`exit 0${committed}`)
}

/** The next message to an agent's session when an approval sent all the work back to it. */
function buildSentBackMessage({ question, comment }: SentBack): string {
  return `The user was asked "${question}" about the work and did not approve it. An approval sends back all of the work, never single items of it. Their comment:\n\n${comment}\n\nChange the work as they ask, then finish as before.`
}

/** For a fresh session whose earlier one is gone: every question about the work, and the user's answer. */
function buildEarlierAnswers(answers: SentBack[]): string {
  return [
    'You did this work before, in a session that no longer exists. The user was asked about it and sent all of it back:',
    ...answers.map(({ question, comment }) => `- Asked "${question}", they answered No: ${comment}`),
    'Read `git log` and `git status` to see the work as it is, and change it as they asked.',
  ].join('\n')
}

/** One question as the app shows it: the question format of an agent's list, with attachments as full paths. */
type Question = Record<string, unknown> & { title: string, question: string }

/** What an ask node asks: its own question, or the list an earlier agent wrote. */
function buildQuestions(node: AskNode, scope: Record<string, unknown>, worktree: string): { ok: true, questions: Question[] } | { ok: false, error: string } {
  const locate = (file: string): string => /^https?:\/\//.test(file) ? file : resolve(worktree, file)
  if (typeof node.ask === 'string') {
    const rendered = render(node.ask, scope)
    if (!rendered.ok) return rendered
    let list: unknown
    try {
      list = JSON.parse(rendered.text)
    } catch (err) {
      return { ok: false, error: `the list of questions is not valid JSON: ${(err as Error).message}` }
    }
    if (!Array.isArray(list)) return { ok: false, error: 'the list of questions must be a JSON array' }
    for (const [i, q] of list.entries()) {
      if (typeof q !== 'object' || q === null || typeof q.title !== 'string' || typeof q.question !== 'string') return { ok: false, error: `question ${i + 1} needs a "title" and a "question"` }
    }
    const questions = (list as Question[]).map((q) => Array.isArray(q.attachments) ? { ...q, attachments: q.attachments.map((a) => locate(String(a))) } : q)
    return { ok: true, questions: node.kind === 'gaps' ? questions.map(buildGap) : questions }
  }
  const { question, title, show, ...rest } = node.ask
  const texts: string[] = []
  for (const text of [question, title ?? node.label ?? node.id, ...show ?? []]) {
    const rendered = render(text, scope)
    if (!rendered.ok) return rendered
    texts.push(rendered.text)
  }
  const [questionText, titleText, ...files] = texts
  // An approval is a yes or no question.
  const options = node.retry_from === undefined ? rest.options : node.kind === 'plan' ? PLAN_APPROVAL_OPTIONS : APPROVAL_OPTIONS
  return { ok: true, questions: [{
    title: titleText, question: questionText, ...rest, ...options && { options }, ...files.length && { attachments: files.map(locate) },
  }] }
}

/** Not fixing a gap is a real answer: every gap offers it. */
const LEAVE_IT: Record<string, unknown> = { label: 'Leave it as it is', explanation: 'Nothing changes.', needs_no_work: true }

/** A gap as it is decided: its recommended option first, and "Leave it as it is" always there, as the last option. */
function buildGap(q: Question): Question {
  const options = (Array.isArray(q.options) ? q.options : []) as Record<string, unknown>[]
  const recommended = Array.isArray(q.recommended) ? q.recommended : [q.recommended]
  const isLeft = (o: Record<string, unknown>): boolean => o.label === LEAVE_IT.label || o.needs_no_work === true
  const withLeft = options.some(isLeft) ? options : [...options, LEAVE_IT]
  const isRecommended = (o: Record<string, unknown>): boolean => recommended.includes(o.label)
  return { ...q, options: [...withLeft.filter(isRecommended), ...withLeft.filter((o) => !isRecommended(o) && !isLeft(o)), ...withLeft.filter((o) => !isRecommended(o) && isLeft(o))] }
}

/** What an approval offers: Yes goes on, No sends all of the work back with a comment. */
const APPROVAL_OPTIONS = [
  { label: 'Yes', explanation: 'The run goes on.' },
  { label: 'No', explanation: 'Say what to change: all of the work goes back, and you are asked again.' },
]

/** What a plan approval offers: approve and start, approve and start later, or say what to change. */
const PLAN_APPROVAL_OPTIONS = [
  { label: 'Yes', explanation: 'Approve the plan and start the build.' },
  { label: 'Later', explanation: 'Approve the plan; the build starts when you say so.' },
  { label: 'No', explanation: 'Say what to change, in one issue or the whole plan: the plan is worked on again, and you are asked again.' },
]

/** The plan a plan approval shows, from its `plan` file. */
function readPlan(node: AskNode, scope: Record<string, unknown>, runHome: string): { ok: true, plan: unknown } | { ok: false, error: string } {
  const rendered = render(node.plan!, scope)
  if (!rendered.ok) return rendered
  if (!existsSync(rendered.text)) return { ok: false, error: `there is no plan ${rendered.text}` }
  try {
    const plan = JSON.parse(readFileSync(rendered.text, 'utf8')) as { summary?: unknown, issues?: unknown }
    if (typeof plan?.summary !== 'string' || !Array.isArray(plan.issues)) return { ok: false, error: `the plan ${rendered.text} needs a "summary" and a list of "issues"` }
    const isIssue = (issue: { id?: unknown, title?: unknown }): boolean => ['string', 'number'].includes(typeof issue?.id) && typeof issue.title === 'string'
    if (!plan.issues.every(isIssue)) return { ok: false, error: `each issue of the plan ${rendered.text} needs an "id" and a "title"` }
    const { test_paths: testPaths, no_test_paths: noTestPaths, test_setup: testSetup } = plan as { test_paths?: unknown, no_test_paths?: unknown, test_setup?: unknown }
    if (testPaths !== undefined) {
      const error = findTestPathsError(testPaths)
      if (error !== null) return { ok: false, error: `the plan ${rendered.text}: "test_paths" ${error}` }
      const ids = new Set((plan.issues as { id: unknown, number?: unknown }[]).flatMap((issue) => [String(issue.id), String(issue.number)]))
      const lost = (testPaths as { id: string, issue?: unknown }[]).find((path) => path.issue != null && !ids.has(String(path.issue)))
      if (lost !== undefined) return { ok: false, error: `the plan ${rendered.text}: the test path "${lost.id}" is walked with issue "${String(lost.issue)}", which is not in the plan` }
    }
    const hasTestPaths = Array.isArray(testPaths) && testPaths.length > 0
    if (!hasTestPaths && (typeof noTestPaths !== 'string' || noTestPaths.trim() === '')) return { ok: false, error: `the plan ${rendered.text}: a plan without test paths says why, in "no_test_paths"` }
    if (testSetup !== undefined) {
      const setup = testSetup as { file?: unknown, text?: unknown }
      if (typeof setup?.file !== 'string' || typeof setup.text !== 'string') return { ok: false, error: `the plan ${rendered.text}: "test_setup" needs the "file" it is kept in and its "text"` }
      const remote = findRemoteBackend(setup.text)
      if (remote !== null) return { ok: false, error: `the plan ${rendered.text}: the test setup names a backend that is not on this Mac: ${remote}` }
    }
    const designError = findDesignError((plan as { design?: unknown }).design, runHome)
    if (designError !== null) return { ok: false, error: `the plan ${rendered.text}: ${designError}` }
    return { ok: true, plan }
  } catch (err) {
    return { ok: false, error: `the plan ${rendered.text} is not valid JSON: ${(err as Error).message}` }
  }
}

/**
 * What is wrong with a plan's design, or null: each changed screen has an `id` and a `title`, and its
 * design's `file` is kept in the run home, never in the repo, or is null when the agents decide how it looks.
 */
function findDesignError(design: unknown, runHome: string): string | null {
  if (design === undefined) return null
  const screens = (design as { screens?: unknown } | null)?.screens
  if (!Array.isArray(screens)) return '"design" needs its "screens"'
  for (const [i, screen] of (screens as Record<string, unknown>[]).entries()) {
    if (typeof screen !== 'object' || screen === null || typeof screen.id !== 'string' || typeof screen.title !== 'string') return `screen ${i + 1} of the design needs an "id" and a "title"`
    if (screen.file === null || screen.file === undefined) continue
    const file = String(screen.file)
    if (!isKeptInRunHome(file, runHome)) return `the design of ${screen.title} is not kept in the run home: ${file}`
    if (!existsSync(file)) return `the design of ${screen.title} is not there: ${file}`
  }
  return null
}

/** The first address in a test setup that is not on this Mac, or null: the tester never touches anything else. */
function findRemoteBackend(text: string): string | null {
  for (const [found] of text.matchAll(/\b[a-z][a-z0-9+.-]*:\/\/[^\s`'"<>)\]]+/gi)) {
    // A sentence's full stop or comma is not part of the address.
    const url = found.replace(/[.,;:!?]+$/, '')
    let host: string
    try {
      host = new URL(url).hostname.toLowerCase()
    } catch {
      return url
    }
    // A file on this Mac, such as file:///Users/me/.env, has no host.
    const isOnMac = host === '' || host === 'localhost' || host.endsWith('.localhost') || /^127(\.\d{1,3}){3}$/.test(host) || host === '0.0.0.0' || host === '[::1]'
    if (!isOnMac) return url
  }
  return null
}

/** Writes the test paths of a plan approval's answer into its plan file, in place of those the plan had. */
function writeApprovedTestPaths(node: AskNode, scope: Record<string, unknown>, testPaths: unknown): { ok: true } | { ok: false, error: string } {
  const rendered = render(node.plan!, scope)
  if (!rendered.ok) return rendered
  const error = findTestPathsError(testPaths)
  if (error !== null) return { ok: false, error: `the answer's "test_paths": ${error}` }
  const plan = JSON.parse(readFileSync(rendered.text, 'utf8')) as Record<string, unknown>
  writeFileSync(`${rendered.text}.tmp`, JSON.stringify({ ...plan, test_paths: testPaths }, null, 2) + '\n')
  renameSync(`${rendered.text}.tmp`, rendered.text)
  return { ok: true }
}

/**
 * What is wrong with a plan's test paths, or null: each has an `id`, a `title`, what it `needs` to start,
 * and `steps`, each with what to `do` and what you should `see`; `missing` lists what it needs that isn't there,
 * `issue` names the issue it is walked with, `mic_file` the sound file its test mic hears, and `microphone` whether the app may use the microphone.
 */
function findTestPathsError(testPaths: unknown): string | null {
  if (!Array.isArray(testPaths)) return 'must be a list of test paths'
  for (const [i, path] of (testPaths as Record<string, unknown>[]).entries()) {
    const at = `test path ${i + 1}`
    if (typeof path !== 'object' || path === null || typeof path.id !== 'string' || typeof path.title !== 'string' || typeof path.needs !== 'string') return `${at} needs an "id", a "title" and what it "needs" to start`
    if (!Array.isArray(path.steps) || path.steps.length === 0) return `${at} needs its "steps"`
    const isText = (value: unknown): boolean => typeof value === 'string' && value.trim() !== ''
    const isStep = (step: Record<string, unknown>): boolean => typeof step === 'object' && step !== null && isText(step.do) && isText(step.see)
    if (!(path.steps as Record<string, unknown>[]).every(isStep)) return `each step of ${at} needs what to "do" and what you should "see"`
    if (path.missing !== undefined && (!Array.isArray(path.missing) || !path.missing.every((m) => typeof m === 'string'))) return `${at}: "missing" must be a list of texts`
    if (path.issue != null && !['string', 'number'].includes(typeof path.issue)) return `${at}: "issue" must be the id of an issue`
    if (path.mic_file !== undefined && (!isText(path.mic_file) || isAbsolute(path.mic_file as string) || normalize(path.mic_file as string).startsWith('..'))) return `${at}: "mic_file" must be a sound file inside the repo, relative to its root`
    if (path.microphone !== undefined && path.microphone !== 'allowed' && path.microphone !== 'refused') return `${at}: "microphone" must be "allowed" or "refused"`
  }
  return null
}

/** What the plan screen shows of the planning: every question the planning agent asked with its answer, and the small things it decided, as the user kept or changed them. */
function buildPlanning(rounds: AgentRound[]): { answers: { title: string, question: string, answer: string | string[] | null }[], decided: string[] } {
  return {
    answers: rounds.flatMap((round) => round.questions.map((q, i) => ({ title: q.title, question: q.question, answer: round.answers[i] }))),
    decided: rounds.flatMap((round) => (round.decided ?? []).map((d) => d.answer)),
  }
}

/** An answer saved in the run home: one per question, each the user's own words or the options they picked,
 * or null for a question that can be skipped and was. */
type AnswerRead = { ok: true, answers: (string | string[] | null)[], comment?: string, decided?: string[], attachments?: string[], decisions?: unknown, testPaths?: unknown, changed?: ChangedAnswer[], onGitHub?: 'merged' | 'closed' } | { ok: false, error: string } | null

/** An earlier answer of a can_ask agent's rounds, or a small thing it decided, changed by the user: named by the question's title or the decided sentence. */
interface ChangedAnswer { title: string, answer: string | string[] }

/** Reads the answer to the question `id`; with `decided`, the small things the agent decided by itself, as the user kept or changed them. */
function readAnswer(runHome: string, id: string, questions: Question[], decidedCount = 0): AnswerRead {
  const count = questions.length
  const path = buildAnswerPath(runHome, id)
  if (!existsSync(path)) return null
  let body: { answers?: unknown, comment?: unknown, decided?: unknown, attachments?: unknown, decisions?: unknown, test_paths?: unknown, changed?: unknown, onGitHub?: unknown }
  try {
    body = JSON.parse(readFileSync(path, 'utf8'))
  } catch (err) {
    return { ok: false, error: `the answer ${path} is not valid JSON: ${(err as Error).message}` }
  }
  const { answers, comment, decided, attachments, decisions, test_paths: testPaths, changed, onGitHub } = body ?? {}
  const isAnswer = (a: unknown): boolean => typeof a === 'string' || (Array.isArray(a) && a.every((p) => typeof p === 'string'))
  if (!Array.isArray(answers) || answers.length !== count || !answers.every((a) => a === null || isAnswer(a))) return { ok: false, error: `the answer ${path} needs "answers", one for each of the ${count} questions` }
  const unskippable = answers.findIndex((a, i) => a === null && questions[i].can_skip !== true)
  if (unskippable !== -1) return { ok: false, error: `the answer ${path}: question ${unskippable + 1} can't be skipped` }
  if (comment !== undefined && typeof comment !== 'string') return { ok: false, error: `the answer ${path}: "comment" must be text` }
  if (decided !== undefined && (!Array.isArray(decided) || decided.length !== decidedCount || !decided.every((d) => typeof d === 'string' && d.trim() !== ''))) return { ok: false, error: `the answer ${path}: "decided" needs one text for each of the ${decidedCount} things decided` }
  if (attachments !== undefined && (!Array.isArray(attachments) || !attachments.every((a) => typeof a === 'string'))) return { ok: false, error: `the answer ${path}: "attachments" must be a list of files` }
  const isChange = (c: unknown): boolean => typeof c === 'object' && c !== null && typeof (c as ChangedAnswer).title === 'string' && isAnswer((c as ChangedAnswer).answer)
  if (changed !== undefined && (!Array.isArray(changed) || !changed.every(isChange))) return { ok: false, error: `the answer ${path}: "changed" must be a list of earlier answers, each with its "title" and its new "answer"` }
  return {
    ok: true, answers: answers as (string | string[] | null)[], ...comment !== undefined && { comment }, ...decided !== undefined && { decided: decided as string[] },
    ...attachments !== undefined && { attachments: attachments as string[] }, ...decisions !== undefined && { decisions }, ...testPaths !== undefined && { testPaths }, ...changed !== undefined && { changed: changed as ChangedAnswer[] },
    ...(onGitHub === 'merged' || onGitHub === 'closed') && { onGitHub },
  }
}

/** How often a waiting question looks for its answer in the run home. */
const ANSWER_POLL_MS = 200

/**
 * Writes a question to the run home, whole, as the helper reads it at any moment; an answer left at
 * this id from an earlier pass through the node, as after a for-each starts over, answers another question;
 * so would a draft.
 */
function writeQuestion(run: RunContext, id: string, asked: Omit<OpenQuestion, 'id' | 'questions'> & { questions: unknown[] }): void {
  const questionPath = buildQuestionPath(run.runHome, id)
  mkdirSync(dirname(questionPath), { recursive: true })
  const tmp = `${questionPath}.${process.pid}.tmp`
  writeFileSync(tmp, JSON.stringify({ id, ...asked, askedAt: new Date().toISOString() }, null, 2) + '\n')
  rmSync(buildAnswerPath(run.runHome, id), { force: true })
  rmSync(buildDraftPath(run.runHome, id), { force: true })
  renameSync(tmp, questionPath)
}

/**
 * Waits for the answer to the question `id` in the run home while the caller lets it: an item waits
 * while other items still work, a top-level node never does. Null while it is still open, and when the
 * item no longer needs it.
 */
async function awaitAnswer(run: RunContext, caller: Caller, id: string, questions: Question[], decidedCount = 0): Promise<Exclude<AnswerRead, null> | null> {
  caller.onAsking?.(true)
  try {
    for (;;) {
      const answer = readAnswer(run.runHome, id, questions, decidedCount)
      if (answer !== null && caller.hasPlace?.() !== false) return answer
      if (caller.isSettled?.()) return null
      if (caller.runWaits === undefined || caller.runWaits.aborted || isStopping(run) || caller.deadline?.aborted) return null
      await new Promise((r) => setTimeout(r, ANSWER_POLL_MS))
      // An answer that comes just as the run decides to wait is left to the resume: taken here, this item
      // would work alone, with every other answer and every ready item held back until it ended.
      if (caller.runWaits.aborted) return null
    }
  } finally {
    caller.onAsking?.(false)
  }
}

/**
 * Changes earlier answers of a can_ask agent's rounds, and small things it decided, as the user
 * changed them; with the text that tells the agent.
 */
function changeEarlierAnswers(nodeState: NodeState, changes: ChangedAnswer[]): { ok: true, text: string } | { ok: false, error: string } {
  const rounds = nodeState.rounds ?? []
  // Every change is found before any is made, so that an answer naming an unknown title changes nothing.
  const found: Array<{ apply: () => string }> = []
  for (const { title, answer } of changes) {
    const round = rounds.findLast((r) => r.questions.some((q) => q.title === title))
    if (round !== undefined) {
      const i = round.questions.findLastIndex((q) => q.title === title)
      found.push({ apply: () => {
        const line = `- "${title}": ${round.questions[i].question} was answered "${formatAnswer(round.answers[i])}", and is now "${formatAnswer(answer)}"`
        round.answers[i] = answer
        return line
      } })
      continue
    }
    const decided = rounds.flatMap((r) => r.decided ?? []).findLast((d) => d.decided === title || d.answer === title)
    if (decided === undefined) return { ok: false, error: `"changed" names "${title}", which is no earlier question or small thing decided` }
    found.push({ apply: () => {
      decided.answer = formatAnswer(answer)
      return `- "${title}" is now "${formatAnswer(answer)}"`
    } })
  }
  const lines = found.map((change) => change.apply())
  return { ok: true, text: ['The user changed earlier answers. Work each change into everything it touches:', ...lines].join('\n') }
}

/** The next message to a can_ask agent's session: the answers to its round of questions. */
function buildRoundAnswers(round: AgentRound, changed = ''): string {
  return [
    'The user answered your questions:',
    '',
    ...formatRound(round),
    '',
    ...changed ? [changed, ''] : [],
    'Go on with your work, and end your turn as your instructions say: with a round of questions, or with <finished/>.',
  ].join('\n')
}

/** One round's questions with the user's answers, the small things decided kept or changed, and the files attached. */
function formatRound({ questions, answers, decided = [], attachments = [] }: AgentRound): string[] {
  return [
    ...questions.map((q, i) => `${i + 1}. ${q.title}: ${q.question}\n   Answer: ${formatAnswer(answers[i])}`),
    ...decided.length ? ['', 'The small things you decided yourself:'] : [],
    ...decided.map((d) => d.answer.trim() === d.decided.trim() ? `- "${d.decided}": kept` : `- "${d.decided}": changed by the user to "${d.answer}"`),
    ...attachments.length ? ['', 'The user attached these files to the answers; read them:'] : [],
    ...attachments.map((file) => `- ${file}`),
  ]
}

/** For a fresh session of a can_ask agent whose earlier one is gone: every round it asked, with the user's answers. */
function buildEarlierRounds(rounds: AgentRound[]): string {
  return [
    'You worked on this before, in an earlier session, and asked the user questions there. Here is every round, with their answers.',
    'Read `git log` and `git status` to see the work as it is, then go on from where you were.',
    ...rounds.flatMap((round, i) => ['', `## Round ${i + 1}`, '', ...formatRound(round)]),
    '',
    'End your turn as your instructions say: with a round of questions, or with <finished/>.',
  ].join('\n')
}

const formatAnswer = (answer: string | string[] | null): string => answer === null ? '(skipped)' : Array.isArray(answer) ? answer.join(', ') : answer

/**
 * Asks the user, once, and waits for the answer in the run home while the caller lets it: an item
 * waits while other items still work, a top-level node never does. A question left open keeps its
 * node `asking`, and the run waits with the reason `question`. An approval's No sends all the work
 * back to its retry_from node, which costs no budget.
 */
async function runAsk(
  run: RunContext, node: AskNode, caller: Caller, n: number, scope: Record<string, unknown>, whenError: string | undefined, isReopened: boolean,
  pass: (text: string) => 'done' | 'failed', fail: (text: string, failure: string) => 'failed',
): Promise<'done' | 'failed' | 'asking'> {
  const { state, store, runHome } = run
  const { item } = caller
  const nodeState = caller.nodes[node.id]
  const id = `${item}/${node.id}-${n}`
  const questionPath = buildQuestionPath(runHome, id)
  /** Writes the question for the node's run `at`; a merge approval that merges also says how the last Merge went. */
  const ask = async (at: number, merged: MergeFailure | null = null): Promise<'asking' | 'failed' | null> => {
    const built: ReturnType<typeof buildQuestions> = whenError !== undefined ? { ok: false, error: whenError } : buildQuestions(node, scope, caller.worktree)
    if (!built.ok) {
      store.appendEvent({ item, node: node.id, n: at, mark: 'start', text: 'ask' })
      return fail(`not rendered · ${built.error}`, built.error)
    }
    if (node.kind === 'changes') built.questions[0].changes = await askMergeApproval(run, node, caller)
    if (node.kind === 'plan') {
      const plan = readPlan(node, scope, runHome)
      if (!plan.ok) {
        store.appendEvent({ item, node: node.id, n: at, mark: 'start', text: 'ask' })
        return fail(`not rendered · ${plan.error}`, plan.error)
      }
      built.questions[0].plan = plan.plan
      built.questions[0].planning = buildPlanning(caller.nodes[node.retry_from!]?.rounds ?? [])
    }
    if (node.pr_merge !== undefined) {
      built.questions[0].merge = { pr: await readPrUrl(buildPrTarget(state), process.env), error: merged?.error ?? null, offBecause: merged?.offBecause ?? null }
    }
    writeQuestion(run, `${item}/${node.id}-${at}`, { item, node: node.id, label: node.label ?? node.id, isApproval: node.retry_from !== undefined, ...node.kind && { kind: node.kind }, ...node.pr_checklist === true && { prChecklist: true as const }, questions: built.questions })
    nodeState.status = 'asking'
    store.appendEvent({ item, node: node.id, n: at, mark: 'wait', text: `asking · ${built.questions.map((q) => q.title).join(', ')}` })
    store.writeState(state)
    return null
  }
  if (!isReopened) {
    const asked = await ask(n)
    if (asked !== null) return asked
  }
  const { questions } = JSON.parse(readFileSync(questionPath, 'utf8')) as { questions: Question[] }
  const answer = await awaitAnswer(run, caller, id, questions)
  if (answer === null) return 'asking'
  if (!answer.ok) return fail(`answer unreadable · ${answer.error}`, answer.error)
  const [first] = answer.answers
  // The pull request was merged or closed on GitHub while the run waited here: the helper says so.
  if (node.pr_merge !== undefined && answer.onGitHub === 'merged') {
    nodeState.output = 'merged'
    return pass('merged on GitHub')
  }
  if (node.pr_merge !== undefined && answer.onGitHub === 'closed') {
    // The question stays open, so that a Continue asks it again; nothing is deleted.
    rmSync(buildAnswerPath(runHome, id), { force: true })
    run.isPrClosed = true
    return 'asking'
  }
  if (node.retry_from !== undefined) {
    if (first === 'Yes' && node.pr_merge !== undefined) {
      const merged = await mergePr(run, node, caller, n)
      if (merged === 'interrupted') return 'asking'
      if (merged.ok) {
        nodeState.output = 'merged'
        return pass(`merged · ${merged.method}`)
      }
      // The merge screen comes back with the error; Merge repeats it as often as needed.
      store.appendEvent({ item, node: node.id, n, mark: 'fail', text: `merge failed · ${merged.error.split('\n')[0]}` })
      nodeState.runs += 1
      return await ask(nodeState.runs, merged) ?? 'asking'
    }
    // The test paths as the user changed, added or removed them on the plan screen are approved with it.
    if (node.kind === 'plan' && (first === 'Yes' || first === 'Later') && answer.testPaths !== undefined) {
      const written = writeApprovedTestPaths(node, scope, answer.testPaths)
      if (!written.ok) return fail(`answer unreadable · ${written.error}`, written.error)
    }
    if (first === 'Yes') {
      nodeState.output = 'Yes'
      return pass('approved')
    }
    if (node.kind === 'plan' && first === 'Later') {
      nodeState.output = 'later'
      return pass('approved · starts later')
    }
    // Anything but Yes is a No; the user's own words are its comment.
    let comment = answer.comment ?? (first === 'No' ? '' : String(first))
    // At the merge approval, a gap decided now or a decision changed goes back the same way.
    if (node.kind === 'changes' && answer.decisions !== undefined) {
      const changed = changeDecisions(run, node, caller, answer.decisions)
      if (!changed.ok) return fail(`answer unreadable · ${changed.error}`, changed.error)
      comment = [changed.text, comment].filter((t) => t.trim() !== '').join('\n\n')
    }
    // At the plan approval, an earlier answer or small thing decided during planning changed goes back the same way.
    if (node.kind === 'plan' && answer.changed?.length) {
      const changed = changeEarlierAnswers(caller.nodes[node.retry_from], answer.changed)
      if (!changed.ok) return fail(`answer unreadable · ${changed.error}`, changed.error)
      comment = [changed.text, comment].filter((t) => t.trim() !== '').join('\n\n')
    }
    if (comment.trim() === '') return fail('answer unreadable · a No needs a comment', 'a No needs a comment')
    const target = caller.nodes[node.retry_from]
    const sentBack = { question: questions[0].question, comment }
    target.sentBack = sentBack
    target.earlierAnswers = [...target.earlierAnswers ?? [], sentBack]
    // What the merge approval sends back is work, even when no decision needed any.
    if (node.kind === 'changes') caller.nodes[node.gaps!].needsWork = true
    return fail(`not approved · ${comment}`, comment)
  }
  // Plain code writes the decisions to the PR checklist while the run goes on; a PR GitHub won't take
  // them for yet gets them later.
  if (node.pr_checklist === true) keepChecklist(runHome, id, buildPrTarget(state), buildChecklistGaps(questions, answer.answers), process.env)
  if (node.kind === 'gaps') keepDecisions(nodeState, questions, answer.answers)
  nodeState.output = typeof node.ask === 'string'
    ? JSON.stringify(questions.map((q, i) => ({ title: q.title, answer: answer.answers[i] })))
    : typeof first === 'string' ? first : JSON.stringify(first)
  return pass('answered')
}

/** Why a Merge failed, and, when the gates are red, why Merge is off until they are green again. */
interface MergeFailure { ok: false, error: string, offBecause: string | null }

/** Runs git in `cwd`; never throws. */
function tryGit(cwd: string, ...args: string[]): { ok: boolean, output: string } {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8' })
  return { ok: r.status === 0, output: `${r.stdout ?? ''}${r.stderr ?? ''}`.trim() }
}

/** Runs the developer's `gh` in `cwd`; never throws. */
function tryGh(cwd: string, ...args: string[]): { ok: boolean, output: string } {
  const r = spawnSync('gh', args, { cwd, encoding: 'utf8', timeout: 120_000 })
  return { ok: r.status === 0, output: `${r.stdout ?? ''}${r.stderr ?? ''}`.trim() }
}

/** The way `gh pr merge` merges: a merge commit, or what the repo allows instead. */
function readMergeMethod(repo: string): string {
  const read = tryGh(repo, 'repo', 'view', '--json', 'mergeCommitAllowed,squashMergeAllowed,rebaseMergeAllowed')
  if (!read.ok) return '--merge'
  try {
    const allowed = JSON.parse(read.output) as { mergeCommitAllowed?: boolean, squashMergeAllowed?: boolean, rebaseMergeAllowed?: boolean }
    if (allowed.mergeCommitAllowed !== false) return '--merge'
    if (allowed.squashMergeAllowed !== false) return '--squash'
    if (allowed.rebaseMergeAllowed !== false) return '--rebase'
  } catch {
    // GitHub said something else: try a merge commit, and say what GitHub answers.
  }
  return '--merge'
}

/**
 * What every gate check is told: where the flow, the run home and this gate's logs are, and, with
 * `changedSince`, the commit the changes under check began at.
 */
function buildGateEnv(run: RunContext, logFolder: string, changedSince?: string): Record<string, string> {
  const values = {
    DRY_RUN: '0', FLOW_DIR: dirname(run.state.flowPath ?? ''), RUN_HOME: run.runHome, LOG_FOLDER: logFolder,
    // Always set, so that a run started from inside another run's check never takes over that one's.
    CHANGED_SINCE: changedSince ?? '',
  }
  return Object.fromEntries(Object.entries(values).map(([name, value]) => [`${NAMES.envPrefix}${name}`, value]))
}

/**
 * Where the changes in `worktree` began: the last green commit it holds. For an item that is where it
 * started or last caught up, so another item's work never counts as its own; for the run branch, what was
 * merged or committed since the last gate that passed there.
 */
function readChangeStart(worktree: string, lastGreen: string): string | undefined {
  const base = tryGit(worktree, 'merge-base', 'HEAD', lastGreen)
  return base.ok ? base.output.trim() : undefined
}

/**
 * Merge, at a merge approval with `pr_merge`: takes in what was pushed to the PR's branch, brings in the
 * latest base, runs the gate again, pushes, and asks GitHub to merge, never with admin rights and never
 * waiting for GitHub's checks. Any step that fails undoes the half-done merge.
 */
async function mergePr(run: RunContext, node: AskNode, caller: Caller, n: number): Promise<{ ok: true, method: string } | MergeFailure | 'interrupted'> {
  const { state, store, supervisor, stopSignal } = run
  const worktree = state.worktree
  const repo = state.repo ?? worktree
  const preSha = runGit(worktree, 'rev-parse', 'HEAD')
  const undo = (error: string, offBecause: string | null = null): MergeFailure => {
    abortMergeInProgress(worktree)
    runGit(worktree, 'reset', '-q', '--hard', preSha)
    return { ok: false, error, offBecause }
  }
  const message = `${node.id}: ${state.id}`
  store.appendEvent({ item: caller.item, node: node.id, n, mark: 'start', text: `merge ${state.branch} into ${state.base} on GitHub` })
  const fetched = tryGit(worktree, 'fetch', '-q', 'origin')
  if (!fetched.ok) return undo(`Couldn't fetch from origin: ${fetched.output}`)
  for (const [ref, what] of [[`origin/${state.branch}`, 'What was pushed to the pull request\'s branch'], [`origin/${state.base}`, `The latest ${state.base}`]]) {
    if (!tryGit(worktree, 'rev-parse', '--verify', '-q', `${ref}^{commit}`).ok) {
      if (ref === `origin/${state.base}`) return undo(`origin has no branch ${state.base}.`)
      continue
    }
    let merged: ReturnType<typeof mergeBranch>
    try {
      merged = mergeBranch(worktree, ref, message)
    } catch (err) {
      return undo(`${what} doesn't merge: ${(err as Error).message}`)
    }
    if (!merged.ok) return undo(`${what} conflicts with this branch in ${merged.conflicts.join(', ')}. Resolve it on the pull request's branch, then press Merge again.`)
  }
  const logFolder = run.store.makeLogFolder(caller.item, node.id, n)
  const read = readGate(node.pr_merge!, run.flow.gates[node.pr_merge!], worktree)
  if (!read.ok) return undo(`The gates can't run: ${read.error}`, read.error)
  const gate = await runGate(read.gate, worktree, logFolder, {
    supervisor, item: caller.item, node: node.id, signal: stopSignal, env: buildGateEnv(run, logFolder),
  })
  if (stopSignal.aborted) {
    undo('')
    return 'interrupted'
  }
  if (!gate.ok) return undo(`The gates are red with the latest ${state.base}: check ${gate.checkId} failed.\n${gate.failure}`, `check ${gate.checkId} failed`)
  const pushed = tryGit(worktree, 'push', '-q', 'origin', `HEAD:${state.branch}`)
  if (!pushed.ok) return undo(`Couldn't push to origin: ${pushed.output}`)
  // From here the pull request's branch is pushed: nothing half-done is left to undo.
  const method = readMergeMethod(repo)
  const merged = tryGh(repo, 'pr', 'merge', state.branch, method)
  if (!merged.ok) return { ok: false, error: `GitHub didn't merge the pull request: ${merged.output}`, offBecause: null }
  return { ok: true, method: method.slice(2) }
}

/** Keeps an ask of gaps' decisions as they stand now, with the gaps that need work. */
function keepDecisions(nodeState: NodeState, questions: Question[], decisions: (string | string[] | null)[]): void {
  nodeState.decisions = decisions
  const work = buildWork(questions, decisions)
  nodeState.work = JSON.stringify(work)
  nodeState.needsWork = work.length > 0
  nodeState.output = JSON.stringify(questions.map((q, i) => ({ title: q.title, answer: decisions[i] })))
}

/**
 * The decisions the merge approval sends back, one per gap: they become the ask of gaps'
 * decisions, and its PR checklist says them; a gap already Fixed whose decision stays the same stays
 * Fixed. The text names each one that changed, for the session.
 */
function changeDecisions(run: RunContext, node: AskNode, caller: Caller, decisions: unknown): { ok: true, text: string } | { ok: false, error: string } {
  const gaps = readGaps(run, node, caller)
  const isDecision = (d: unknown): boolean => d === null || typeof d === 'string' || (Array.isArray(d) && d.every((p) => typeof p === 'string'))
  if (!Array.isArray(decisions) || decisions.length !== gaps.questions.length || !decisions.every(isDecision)) {
    return { ok: false, error: `"decisions" needs one for each of the ${gaps.questions.length} gaps` }
  }
  const unskippable = decisions.findIndex((d, i) => d === null && gaps.questions[i].can_skip !== true)
  if (unskippable !== -1) return { ok: false, error: `gap ${unskippable + 1} can't be skipped` }
  const now = decisions as (string | string[] | null)[]
  const changed = gaps.questions.flatMap((q, i) => formatAnswer(now[i]) === formatAnswer(gaps.decisions[i]) ? [] : [`- ${q.title}: ${formatAnswer(now[i])}`])
  // What the merge approval showed as made is Fixed on the PR, until its decision changes.
  const made = listFixed(buildChanges(run, node, caller, gaps))
  const fixed = new Set(gaps.questions.flatMap((q, i) => {
    const number = String(q.number ?? i + 1)
    return made.has(number) && formatAnswer(now[i]) === formatAnswer(gaps.decisions[i]) ? [number] : []
  }))
  keepDecisions(caller.nodes[node.gaps!], gaps.questions, now)
  const gapsNode = run.flow.nodes.find((n) => n.id === node.gaps) as AskNode
  if (gapsNode.pr_checklist === true) keepChecklist(run.runHome, gaps.id, buildPrTarget(run.state), markFixed(buildChecklistGaps(gaps.questions, now), fixed), process.env)
  return { ok: true, text: changed.length ? ['The user changed their decisions on these gaps; make them too:', ...changed].join('\n') : '' }
}

/** One gap whose decision needs work, as the session that makes the changes gets it. */
interface GapWork { number: number | string, title: string, question: string, decision: string, explanation?: string }

/** The gaps whose decision needs work: decided, and not with an option that needs none. */
function buildWork(questions: Question[], answers: (string | string[] | null)[]): GapWork[] {
  return questions.flatMap((q, i) => {
    const answer = answers[i]
    if (answer === null || answer === undefined) return []
    const picked = Array.isArray(answer) ? answer : [answer]
    const options = (Array.isArray(q.options) ? q.options : []) as { label: string, explanation?: string, needs_no_work?: boolean }[]
    const chosen = picked.map((p) => options.find((o) => o.label === p))
    if (chosen.every((o) => o?.needs_no_work === true)) return []
    const explanation = chosen.filter((o) => o?.explanation !== undefined).map((o) => o!.explanation).join(' ')
    return [{ number: (q.number ?? i + 1) as number | string, title: q.title, question: q.question, decision: picked.join(', '), ...explanation && { explanation } }]
  })
}

/** What the merge approval shows: each change made, the gaps left as they are, and those without a decision. */
interface Changes {
  made: { number: number | string, title: string, decision: string, before: string[], after: string[] | null, checked: string | null, code: string | null, inApp: SeenInApp | null }[]
  left: { number: number | string, title: string, decision: string }[]
  undecided: { number: number | string, title: string }[]
  /** Every gap as it was asked, with its decision as it stands now, so that one can be decided or changed here. */
  gaps: Question[]
  decisions: (string | string[] | null)[]
  /** What the tester saw when it walked the test paths again after the changes; null when it didn't. */
  retest: Retest | null
}

/** How one gap's change looked in the app after the changes; null for a gap the tester never saw, or without a second walk. */
interface SeenInApp { result: 'works' | 'mismatch' | 'not-tested', text: string }

/** The second walk: how many of its test paths passed, and what it saw that belongs to no decided gap. */
interface Retest { node: string, passed: number, total: number, others: { path: string, step: number, expected: string, seen: string }[], notWalked: string | null }

/** The gaps of an ask of gaps: where its question is, the gaps as they were asked, and the decisions as they stand now. */
interface Gaps { id: string, questions: Question[], decisions: (string | string[] | null)[] }

/** The gaps of the ask a merge approval (`kind: changes`) names. */
function readGaps(run: RunContext, node: AskNode, caller: Caller): Gaps {
  const gapsState = caller.nodes[node.gaps!]
  const id = `${caller.item}/${node.gaps}-${gapsState.runs}`
  const { questions } = JSON.parse(readFileSync(buildQuestionPath(run.runHome, id), 'utf8')) as { questions: Question[] }
  return { id, questions, decisions: gapsState.decisions ?? questions.map(() => null) }
}

/**
 * What the merge approval shows of the changes: each gap whose decision needed work with its diagram
 * before and after and how it was checked, as the session that made the changes says under a heading
 * with the gap's number.
 */
function buildChanges(run: RunContext, node: AskNode, caller: Caller, { questions, decisions }: Gaps, code: string | null = null): Changes {
  const retested = readRetest(run, node, caller)
  const work = new Set(buildWork(questions, decisions).map((w) => String(w.number)))
  const checked = readSections(caller.nodes[node.retry_from!].output ?? '')
  const changes: Changes = { made: [], left: [], undecided: [], gaps: questions, decisions, retest: retested?.retest ?? null }
  questions.forEach((q, i) => {
    const number = (q.number ?? i + 1) as number | string
    const decision = decisions[i] ?? null
    if (decision === null) return changes.undecided.push({ number, title: q.title })
    const text = Array.isArray(decision) ? decision.join(', ') : decision
    if (!work.has(String(number))) return changes.left.push({ number, title: q.title, decision: text })
    const option = ((Array.isArray(q.options) ? q.options : []) as { label: string, diagram?: string[] }[]).find((o) => o.label === text)
    changes.made.push({
      number, title: q.title, decision: text, before: Array.isArray(q.diagram) ? q.diagram as string[] : [], after: option?.diagram ?? null,
      checked: checked.get(String(number)) ?? null, code, inApp: retested === null ? null : findInApp(retested.report, retested.retest, String(number), q),
    })
  })
  return changes
}

/**
 * The test report of the walk after the changes: of the test node between the gaps' ask and the merge
 * approval. Null when the flow has none, or when nothing was changed and so nothing walked again.
 */
function readRetest(run: RunContext, node: AskNode, caller: Caller): { report: TestReport, retest: Retest } | null {
  const nodes = run.flow.nodes
  const tester = nodes.slice(nodes.findIndex((n) => n.id === node.gaps) + 1, nodes.findIndex((n) => n.id === node.id)).find((n) => 'test' in n)
  const testerState = tester === undefined ? undefined : caller.nodes[tester.id]
  if (tester === undefined || testerState === undefined || caller.nodes[node.gaps!].needsWork !== true) return null
  const report: TestReport = testerState.status === 'done' ? JSON.parse(testerState.output ?? '{"paths":[]}') as TestReport : { paths: [] }
  const others = report.paths.flatMap((p) => p.mismatches.filter((m) => m.gap === undefined).map((m) => ({ path: p.title, step: m.step, expected: m.expected, seen: m.seen })))
  const notWalked = testerState.status === 'done' ? null : testerState.status === 'skipped' ? 'No test path covers the changes.' : `The tester failed: ${testerState.failure ?? testerState.status}`
  return { report, retest: { node: tester.id, passed: report.paths.filter((p) => p.result === 'passed').length, total: report.paths.length, others, notWalked } }
}

/**
 * How a changed gap looked on the walk after the changes. A gap the tester saw before names its test
 * paths and steps; one that no tester saw has only its tests to go by, unless a mismatch names it now.
 */
function findInApp(report: TestReport, retest: Retest, number: string, gap: Question): SeenInApp | null {
  const mismatches = report.paths.flatMap((p) => p.mismatches.map((m) => ({ ...m, path: p })))
  const named = (Array.isArray(gap.mismatches) ? gap.mismatches : []) as { path: string, step: number }[]
  const isNamed = (path: string, step: number): boolean => named.some((n) => n.path === path && Number(n.step) === step)
  const still = mismatches.find((m) => m.gap === number) ?? mismatches.find((m) => m.gap === undefined && m.kind === 'does-not-work' && isNamed(m.path.id, m.step))
  if (still !== undefined) return { result: 'mismatch', text: `${still.path.title}, step ${still.step}. Expected: ${still.expected} Seen: ${still.seen}` }
  if (!named.length) return null
  const steps = report.paths.flatMap((p) => p.steps.filter((s) => isNamed(p.id, s.step)).map((s) => ({ ...s, path: p })))
  const seen = steps.find((s) => s.result !== 'not-tested')
  if (seen !== undefined) return { result: 'works', text: `${seen.path.title}, step ${seen.step}` }
  return { result: 'not-tested', text: steps[0]?.not_tested_because ?? retest.notWalked ?? 'Its test path was not walked again.' }
}

/** The gaps that say Fixed on the PR checklist: changed, and not seen to be otherwise, or not seen at all, in the app. */
function listFixed(changes: Changes): Set<string> {
  return new Set(changes.made.filter((m) => m.inApp === null || m.inApp.result === 'works').map((m) => String(m.number)))
}

/**
 * What the merge approval shows of the changes. Asked once the changes passed their gate, so when the
 * gaps keep the PR checklist, the gaps changed say Fixed there, and each change links to the PR's code.
 */
async function askMergeApproval(run: RunContext, node: AskNode, caller: Caller): Promise<Changes> {
  const gaps = readGaps(run, node, caller)
  const gapsNode = run.flow.nodes.find((n) => n.id === node.gaps) as AskNode
  if (gapsNode.pr_checklist !== true) return buildChanges(run, node, caller, gaps)
  const target = buildPrTarget(run.state)
  const url = await readPrUrl(target, process.env)
  const changes = buildChanges(run, node, caller, gaps, url === null ? null : `${url}/files`)
  keepChecklist(run.runHome, gaps.id, target, markFixed(buildChecklistGaps(gaps.questions, gaps.decisions), listFixed(changes)), process.env)
  return changes
}

/** The checklist with the gaps numbered in `fixed` saying Fixed. */
function markFixed(checklist: ChecklistGap[], fixed: Set<string>): ChecklistGap[] {
  return checklist.map((gap) => fixed.has(String(gap.number)) ? { ...gap, isFixed: true } : gap)
}

/** The sections of a text under headings `## <number>. <title>`, by number. */
function readSections(text: string): Map<string, string> {
  const sections = new Map<string, string>()
  for (const part of `\n${text}`.split(/\n## /).slice(1)) {
    const [heading, ...rest] = part.split('\n')
    const number = /^\s*([^\s.]+)\./.exec(heading)?.[1]
    if (number !== undefined) sections.set(number, rest.join('\n').trim())
  }
  return sections
}

/** Appended to the prompt of an agent node that runs again after it was interrupted. */
const CONTINUE_HINT = 'An earlier session on this work was interrupted before it finished. Continue it: read `git log` and `git status` first to see what was already done in this worktree, then finish the rest.'

/**
 * Runs one node of a dry run: prints what it would do and passes it with stub output.
 * A template that doesn't render still fails it, so a broken flow is caught.
 */
async function dryRunNode(
  run: RunContext, node: FlowNode, caller: Caller, scope: Record<string, unknown>, whenError: string | undefined,
  pass: (text: string) => 'done' | 'failed', fail: (text: string, failure: string) => 'failed',
): Promise<'done' | 'failed' | 'interrupted'> {
  const nodeState = caller.nodes[node.id]
  const trace = (tag: TraceTag, text: string): void => run.printTrace(formatTraceLine(tag, caller.item, node.id, text))
  const failed = (error: string): 'failed' => fail(`not rendered · ${error}`, error)
  if (whenError !== undefined) return failed(whenError)
  const env: Record<string, string> = {}
  let error: string | undefined
  for (const [name, value] of Object.entries(('env' in node ? node.env : undefined) ?? {})) {
    const rendered = render(value, scope)
    if (rendered.ok) env[name] = rendered.text
    else error ??= rendered.error
  }
  if (error !== undefined) return failed(error)
  if ('shell' in node) {
    const command = render(node.shell, scope)
    if (!command.ok) return failed(command.error)
    if (isRunInDryRun(node)) {
      // Read-only, like discovery: it runs in the developer's own checkout, as no worktree exists,
      // so a dry run tries the flow's scripts as they are there, committed or not.
      const timeout = node.timeout ?? run.flow.defaults.timeout
      const result = await run.supervisor.run(command.text, {
        cwd: run.repo, item: caller.item, node: node.id,
        env: { ...process.env, ...env, [`${NAMES.envPrefix}DRY_RUN`]: '1' },
        timeoutMs: timeout === undefined ? undefined : parseDuration(timeout)!,
        signal: run.stopSignal,
      })
      if (run.stopSignal.aborted) {
        nodeState.status = 'interrupted'
        return 'interrupted'
      }
      trace('RUN', `$ ${command.text}   (dry_run: run) · exit ${result.exitCode}${result.hasTimedOut ? ' · timed out' : ''}`)
      if (result.exitCode !== 0 || result.hasTimedOut) {
        const failure = readLastLines(result.combined)
        return fail(`exit ${result.exitCode} · ${failure.split('\n').at(-1) ?? ''}`, failure)
      }
      nodeState.output = result.stdout.trim()
      return pass('exit 0')
    }
    trace('STUBBED', `$ ${command.text}`)
    nodeState.isStubbed = true
    return pass('stubbed')
  }
  if ('agent' in node) {
    const prompt = render(node.prompt, scope)
    if (!prompt.ok) return failed(prompt.error)
    trace('STUBBED', ['agent prompt:', ...prompt.text.trimEnd().split('\n').map((line) => `    ${line}`)].join('\n'))
    nodeState.isStubbed = true
    return pass('stubbed')
  }
  if ('ask' in node) {
    // A dry run never waits: each question is printed, its answer is a stub, and an approval is approved.
    const list = typeof node.ask === 'string' ? render(node.ask, scope) : undefined
    const built = list?.ok && list.stubbed
      ? { ok: true as const, questions: [{ title: node.label ?? node.id, question: `the questions in ${list.text}` }] }
      : buildQuestions(node, scope, run.repo)
    if (!built.ok) return failed(built.error)
    const answered = node.retry_from === undefined ? 'stub answer' : 'taken as approved'
    const asked = built.questions.length === 1 ? [`ask: ${built.questions[0].question} · ${answered}`]
      : [`ask · ${answered}:`, ...built.questions.map((q) => `    ${q.title}: ${q.question}`)]
    trace('STUBBED', asked.join('\n'))
    nodeState.isStubbed = true
    return pass(node.retry_from === undefined ? 'stubbed' : 'approved')
  }
  if ('test' in node) {
    const paths = render(node.test_paths, scope)
    if (!paths.ok) return failed(paths.error)
    trace('STUBBED', `tester: walk the test paths in ${paths.text} on an iOS simulator · no simulator is touched`)
    nodeState.isStubbed = true
    return pass('stubbed')
  }
  if ('gate' in node) {
    const gate = readGate(node.gate, run.flow.gates[node.gate], run.repo)
    if (!gate.ok) return failed(gate.error)
    trace('STUBBED', `gate ${node.gate}: ${describeChecks(gate.gate.checks)} · pass`)
    return pass('stubbed')
  }
  trace('STUBBED', `merge ${caller.branch} into ${run.state.branch} · pass`)
  nodeState.preSha = run.state.lastGreen
  nodeState.mergedSha = run.state.lastGreen
  return pass('stubbed')
}

/** Whether a dry run runs this node for real: a `dry_run: run` shell. */
function isRunInDryRun(node: TopLevelNode): boolean {
  return 'shell' in node && node.dry_run === 'run'
}

/** A gate's check tree on one line: in order with `→`, together with `|`. */
function describeChecks(checks: CheckOrGroup[], isParallel = false): string {
  const parts = checks.map((check) => 'run' in check ? check.id
    : 'parallel' in check ? `(${describeChecks(check.parallel, true)})`
    : `(${describeChecks(check.checks)})`)
  return parts.join(isParallel ? ' | ' : ' → ')
}

/** The one item a dry run's for-each over a stubbed node iterates over. */
const STUB_ITEM = 'stub'

/** The stub item's fields: any `{{item.*}}` the list would have given is stub output. */
function buildStubFields(fields: Record<string, unknown>): Record<string, unknown> {
  const stub = (target: Record<string, unknown>, key: string | symbol): unknown =>
    Object.hasOwn(target, key) ? target[key as string] : typeof key === 'string' ? new Stub() : undefined
  return new Proxy(fields, {
    getOwnPropertyDescriptor: (target, key) => Object.getOwnPropertyDescriptor(target, key)
      ?? (typeof key === 'string' ? { value: stub(target, key), configurable: true, enumerable: false, writable: false } : undefined),
    get: stub,
  })
}

interface Item { id: string, dependsOn: string[], fields: Record<string, unknown> }

/** The for-each's list: a JSON array of maps, each with a unique `id` and an optional `depends_on` list of ids. */
function parseItemList(block: ForEachBlock, scope: Record<string, unknown>): { ok: true, items: Item[] } | { ok: false, error: string } {
  const rendered = render(block.for_each, scope)
  if (!rendered.ok) return rendered
  let list: unknown
  try {
    list = JSON.parse(rendered.text)
  } catch (err) {
    return { ok: false, error: `the item list is not valid JSON: ${(err as Error).message}` }
  }
  if (!Array.isArray(list)) return { ok: false, error: 'the item list must be a JSON array' }
  const items: Item[] = []
  const seen = new Set<string>()
  for (const [i, entry] of list.entries()) {
    const at = `item ${i + 1}`
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) return { ok: false, error: `${at} must be a map` }
    const fields = entry as Record<string, unknown>
    if (fields.id === undefined) return { ok: false, error: `${at} has no id` }
    if (typeof fields.id !== 'string' && typeof fields.id !== 'number') return { ok: false, error: `${at}: id must be a string or a number` }
    const id = String(fields.id)
    // The id names the item's worktree and log folder, so it must be one safe path segment.
    if (!/^[A-Za-z0-9._-]+$/.test(id) || id === '.' || id === '..' || id === RUN_ITEM) {
      return { ok: false, error: `${at}: id "${id}" may only use letters, digits, ".", "_" and "-", and can't be "${RUN_ITEM}"` }
    }
    if (seen.has(id)) return { ok: false, error: `duplicate item id "${id}"` }
    seen.add(id)
    const deps = fields.depends_on ?? []
    if (!Array.isArray(deps) || !deps.every((d) => typeof d === 'string' || typeof d === 'number')) {
      return { ok: false, error: `item "${id}": depends_on must be a list of ids` }
    }
    items.push({ id, dependsOn: deps.map(String), fields })
  }
  return { ok: true, items }
}

/**
 * Runs a for-each: each item's body in its own item worktree, at most `concurrency` at once, an
 * item only once every item it depends on is done. Returns whether every item is done.
 */
async function runForEach(run: RunContext, block: ForEachBlock): Promise<boolean> {
  const { runHome, state, store } = run
  const blockState = state.nodes[block.id]
  blockState.status = 'running'
  blockState.runs += 1
  const n = blockState.runs
  const fail = (text: string): false => {
    blockState.status = 'failed'
    blockState.failure = text
    store.appendEvent({ item: RUN_ITEM, node: block.id, n, mark: 'fail', text })
    store.writeState(state)
    return false
  }
  const when: RenderResult = block.when === undefined ? { ok: true, text: 'true' } : render(block.when, buildTemplateScope(state, runHome))
  if (when.ok && when.text === 'false') {
    blockState.status = 'skipped'
    store.appendEvent({ item: RUN_ITEM, node: block.id, n, mark: 'skip', text: `when ${block.when} is false` })
    store.writeState(state)
    return true
  }
  if (!when.ok) return fail(`not rendered · ${when.error}`)
  if (when.stubbed) run.printTrace(formatTraceLine('STUBBED', RUN_ITEM, block.id, `when ${block.when} renders stub output · taken as true`))
  else if (when.text !== 'true') return fail(`when must render true or false, got "${when.text}"`)
  // In a dry run, a for-each over a stubbed node iterates over the one stub item.
  const source = run.flow.nodes.find((node) => node.id === readReferences(block.for_each)[0][0])
  const isStubbed = run.isDryRun && (source === undefined || !isRunInDryRun(source))
  const list = isStubbed
    ? { ok: true as const, items: [{ id: STUB_ITEM, dependsOn: [], fields: { id: STUB_ITEM } }] }
    : parseItemList(block, buildTemplateScope(state, runHome))
  if (!list.ok) return fail(list.error)
  if (run.isDryRun) {
    const reread = block.reread ? ' · reads its list again after each item, not in a dry run' : ''
    run.printTrace(formatTraceLine('', RUN_ITEM, block.id, `for-each over ${list.items.length} item${list.items.length === 1 ? '' : 's'}: ${list.items.map((i) => i.id).join(' ')}${reread}`))
  }

  // On resume the items are the ones the run already has: done items stay done, the rest run again.
  // A for-each that work was sent back before, in the same run, starts over on a fresh list.
  const isResuming = run.resumingForEaches.delete(block.id)
  const items: Record<string, ItemState> = isResuming ? blockState.items! : {}
  blockState.items = items
  if (isResuming) {
    for (const item of Object.values(items)) {
      for (const node of flattenLockBlocks(block.nodes)) item.nodes[node.id] ??= { status: 'pending', runs: 0 }
      if (item.status === 'done') continue
      // A quarantined item gets a fresh budget: none of its runs so far count.
      if (item.status === 'quarantined') for (const node of Object.values(item.nodes)) node.unchargedRuns = node.runs
      // A bad item branch is still bad; every other reason to give the item up is looked at again.
      if (!item.reason?.startsWith('item_branch')) delete item.failure
      item.status = 'pending'
      delete item.reason
    }
  }
  /** Which item each rendered item branch belongs to: two items can't share one. */
  const branchOwners = new Map<string, string>()
  for (const [id, item] of Object.entries(items)) if (item.branch) branchOwners.set(item.branch, id)
  /** An item of the list as one not yet started, or one that can't start, with why. */
  const buildItem = ({ id, dependsOn, fields }: Item): ItemState => {
    const branch = render(block.item_branch ?? '{{run.branch}}-{{item.id}}', { ...buildTemplateScope(state, runHome), item: fields })
    const owner = branch.ok ? branchOwners.get(branch.text) : undefined
    if (branch.ok && (owner === undefined || owner === id)) branchOwners.set(branch.text, id)
    return {
      // An entry the list says is done, such as a ticket closed on GitHub, never runs.
      status: fields.done === true ? 'done' : 'pending',
      fields,
      dependsOn,
      branch: branch.ok ? branch.text : '',
      worktree: join(runHome, 'worktrees', id),
      nodes: Object.fromEntries(flattenLockBlocks(block.nodes).map((node) => [node.id, { status: 'pending', runs: 0 }])),
      ...(!branch.ok && { failure: `item_branch: ${branch.error}` }),
      ...(owner !== undefined && owner !== id && { failure: `item_branch: "${branch.ok ? branch.text : ''}" is already item ${owner}'s branch` }),
    }
  }
  for (const listed of isResuming ? [] : list.items) items[listed.id] = buildItem(listed)
  store.appendEvent({ item: RUN_ITEM, node: block.id, n, mark: 'start', text: `for-each over ${Object.keys(items).length} items` })

  /** Gives an item up, and every pending item that depends on it, directly or not. */
  const quarantine = (id: string, reason: string): void => {
    const item = items[id]
    item.status = 'quarantined'
    item.reason = reason
    if (item.startedAt !== undefined) item.endedAt = new Date().toISOString()
    const kept = item.startSha === undefined || run.isDryRun ? '' : ' · worktree kept'
    store.appendEvent({ item: id, mark: 'fail', text: `quarantined: ${reason}${kept}` })
    for (const [other, dependent] of Object.entries(items)) {
      if (dependent.status === 'pending' && dependent.dependsOn.includes(id)) quarantine(other, `depends on quarantined ${id}`)
    }
  }
  /** Gives up, before they start, the pending items that never can: a bad item branch, a missing dependency, a cycle. */
  const quarantineUnstartable = (): void => {
    for (const [id, item] of Object.entries(items)) {
      if (item.status !== 'pending') continue
      if (item.failure !== undefined) { quarantine(id, item.failure); continue }
      const missing = item.dependsOn.find((d) => !(d in items))
      if (missing !== undefined) { quarantine(id, `missing dependency ${missing}`); continue }
      const given = item.dependsOn.find((d) => items[d].status === 'quarantined')
      if (given !== undefined) quarantine(id, `depends on quarantined ${given}`)
    }
    for (const cycle of findDependencyCycles(items)) {
      const path = [...cycle, cycle[0]].join(' → ')
      store.appendEvent({ item: RUN_ITEM, node: block.id, n, mark: 'fail', text: `dependency cycle ${path}` })
      // Mark the whole cycle first, so no item in it is reported as merely depending on another.
      const fresh = cycle.filter((id) => items[id].status === 'pending')
      for (const id of fresh) items[id].status = 'running'
      for (const id of fresh) quarantine(id, `deadlock: dependency cycle ${path}`)
    }
    store.writeState(state)
  }
  quarantineUnstartable()

  // Read again, the list keeps every item that started; new items are added, items that are gone
  // and never started are dropped, and an item not yet started takes its new fields and dependencies.
  const isReread = block.reread === true && !run.isDryRun && source !== undefined && !('for_each' in source)
  /** How many items ended, done or given up, since the list was last read. */
  let endedSinceRead = 0
  /** The items the list said were done when it was last read again. */
  let settled = new Set<string>()
  /**
   * Keeps the list's version from just before it is read, for the helper: while the run waits, another one
   * means that the list changed since. One that can't be read is left for the helper to note.
   */
  const noteListVersion = async (): Promise<void> => {
    if (block.list_version === undefined || run.isDryRun) return
    const command = render(block.list_version, buildTemplateScope(state, runHome))
    const printed = command.ok ? await run.supervisor.run(command.text, { cwd: state.worktree, item: RUN_ITEM, node: block.id, timeoutMs: LIST_VERSION_MS }) : undefined
    const version = printed?.exitCode === 0 ? printed.stdout.trim() : ''
    if (version) writeFileSync(buildListVersionPath(runHome), JSON.stringify({ version } satisfies ListVersion) + '\n')
    else rmSync(buildListVersionPath(runHome), { force: true })
  }
  /** Runs the node that made the list once more and takes its list in; returns why it couldn't. */
  const rereadList = async (): Promise<string | undefined> => {
    endedSinceRead = 0
    await noteListVersion()
    let fresh: Item[] = []
    // Read on a copy of the node's state: the sessions at work meanwhile still see what it last printed, and
    // a read that fails or is stopped leaves that as it is, so that the next resume goes on from the items.
    const known = state.nodes[source!.id]
    const sourceState = { ...known }
    const beside: RunState = { ...state, nodes: { ...state.nodes, [source!.id]: sourceState } }
    const topLevel: Caller = { item: RUN_ITEM, worktree: state.worktree, nodes: beside.nodes, scope: () => buildTemplateScope(beside, runHome) }
    const outcome = await runNode(run, source as FlowNode, topLevel, () => {
      const read = parseItemList(block, buildTemplateScope(beside, runHome))
      if (!read.ok) return `for-each "${block.id}": ${read.error}`
      fresh = read.items
      return undefined
    })
    // Reading the list again is not work sent back: it costs the node none of its max_runs budget.
    sourceState.unchargedRuns = (sourceState.unchargedRuns ?? 0) + 1
    if (outcome === 'done') state.nodes[source!.id] = sourceState
    else Object.assign(known, { runs: sourceState.runs, unchargedRuns: sourceState.unchargedRuns })
    if (outcome === 'interrupted') return undefined
    if (outcome !== 'done') return sourceState.failure ?? `${source!.id} ${outcome === 'skipped' ? 'was skipped' : 'failed'}`
    settled = new Set(fresh.filter((listed) => listed.fields.done === true).map((listed) => listed.id))
    const freshIds = new Set(fresh.map((listed) => listed.id))
    const [added, dropped, changed]: string[][] = [[], [], []]
    for (const [id, item] of Object.entries(items)) {
      if (item.startSha !== undefined || freshIds.has(id)) continue
      delete items[id]
      if (branchOwners.get(item.branch) === id) branchOwners.delete(item.branch)
      dropped.push(id)
    }
    for (const listed of fresh) {
      const known = items[listed.id]
      if (known === undefined) {
        items[listed.id] = buildItem(listed)
        added.push(listed.id)
      } else if (known.startSha === undefined && known.status !== 'running' && JSON.stringify(known.fields) !== JSON.stringify(listed.fields)) {
        items[listed.id] = buildItem(listed)
        changed.push(listed.id)
      } else if (known.status === 'done' && JSON.stringify(known.fields) !== JSON.stringify(listed.fields)) {
        // A done item stays done, with its dependencies, and shows what the list now says of it.
        known.fields = listed.fields
        changed.push(listed.id)
      }
    }
    // A list that changed may let an item given up before it started start after all, as when the
    // dependency it missed is added or the cycle it was in is broken: it is looked at again.
    if (added.length || dropped.length || changed.length) {
      for (const listed of fresh) {
        const known = items[listed.id]
        if (known.status === 'quarantined' && known.startSha === undefined) items[listed.id] = buildItem(listed)
      }
    }
    const told = [['added', added], ['dropped', dropped], ['changed', changed]].filter(([, ids]) => ids.length).map(([what, ids]) => `${what} ${(ids as string[]).join(' ')}`)
    store.appendEvent({ item: RUN_ITEM, node: block.id, n, mark: 'start', text: `list read again${told.length ? ` · ${told.join(' · ')}` : ' · unchanged'}` })
    quarantineUnstartable()
    return undefined
  }

  if (!isResuming) await noteListVersion()

  // An item stopped inside a locked section takes its lock back before any other item may enter,
  // and starts first, so it finishes the section before anything else waits on it.
  const holders = Object.entries(items).filter(([, item]) => item.status === 'pending' && item.heldLock !== undefined)
  for (const [id, item] of holders) {
    const lock = run.locks.get(item.heldLock!) ?? { behind: [] }
    run.locks.set(item.heldLock!, lock)
    lock.holder ??= id
  }
  /** The items in the order they start: holders first, then the list's order, which a list read again may change. */
  const listInOrder = (): [string, ItemState][] => [
    ...holders.filter(([id]) => items[id] !== undefined),
    ...Object.entries(items).filter(([, item]) => item.heldLock === undefined || item.status !== 'pending'),
  ]

  const concurrency = block.concurrency ?? 1
  const running = new Map<string, Promise<void>>()
  // Past its timeout, the for-each interrupts its running items and starts no more.
  const deadline = new AbortController()
  // Waiting for an answer counts towards no timeout: the clock stops while any item asks.
  let timeLeft = block.timeout === undefined ? undefined : parseDuration(block.timeout)!
  let armedAt = Date.now()
  let timer = timeLeft === undefined ? undefined : setTimeout(() => deadline.abort(), timeLeft)
  /** The items waiting for an answer: each gives up its place while it waits. */
  const asking = new Set<string>()
  /** Those of them whose answer is in, waiting for a place: they go on before another item starts. */
  const answered = new Set<string>()
  const onAsking = (id: string, isAsking: boolean): void => {
    const wasAsking = asking.size > 0
    if (isAsking) asking.add(id)
    else asking.delete(id)
    answered.delete(id)
    if (timeLeft === undefined || deadline.signal.aborted || wasAsking === asking.size > 0) return
    if (asking.size) {
      clearTimeout(timer)
      timeLeft -= Date.now() - armedAt
    } else {
      armedAt = Date.now()
      timer = setTimeout(() => deadline.abort(), Math.max(timeLeft, 0))
    }
  }
  // Once nothing else can run, the open questions stop waiting and the run waits for their answers.
  const runWaits = new AbortController()
  /** An item that can't move until the user answers: it asks, or waits for a lock an asking item holds. */
  const isAwaitingAnswer = (id: string): boolean => {
    if (asking.has(id)) return true
    const awaited = items[id].awaitedLock
    const holder = awaited === undefined ? undefined : run.locks.get(awaited)?.holder
    return holder !== undefined && asking.has(holder)
  }
  const countWorking = (): number => running.size - [...running.keys()].filter(isAwaitingAnswer).length
  const hasPlace = (id: string): boolean => {
    if (countWorking() < concurrency) return true
    answered.add(id)
    return false
  }
  /** The item to start next, if any can start now: one that already started goes first, then the first ready one in the list. */
  const pickNext = (): string | undefined => {
    const ready = listInOrder().filter(([, item]) => item.status === 'pending' && item.dependsOn.every((d) => items[d].status === 'done')).map(([id]) => id)
    return ready.find((id) => items[id].startSha !== undefined) ?? ready[0]
  }
  /** Why the list couldn't be read again: no more items start, and the for-each fails. */
  let rereadFailure: string | undefined
  // A resumed run reads it again beside the items that had started, which the list keeps whatever it says: a
  // session with an answer goes on at once, and a read that fails doesn't stop it. New items wait for the list.
  let isListRead = !(isResuming && isReread)
  let reading: Promise<void> | undefined = isListRead ? undefined : rereadList().then((failure) => {
    isListRead = failure === undefined
    reading = undefined
  })
  const pickStarted = (): string | undefined => listInOrder().find(([, item]) => item.status === 'pending' && item.startSha !== undefined && item.dependsOn.every((d) => items[d].status === 'done'))?.[0]
  try {
    for (;;) {
      // Each item that ends reads the list again before another starts, which may give the for-each more to run.
      if (isReread && reading === undefined && endedSinceRead > 0 && !isStopping(run) && !deadline.signal.aborted && rereadFailure === undefined) {
        rereadFailure = await rereadList()
        isListRead = rereadFailure === undefined
        // One that ended meanwhile may have added to the list after it was read: before anything waits, it is read once more.
        continue
      }
      while (rereadFailure === undefined && countWorking() + answered.size < concurrency && !isStopping(run) && !deadline.signal.aborted) {
        const id = isListRead ? pickNext() : pickStarted()
        if (id === undefined) break
        const item = items[id]
        running.set(id, runItem(run, block, id, item, quarantine, isStubbed, deadline.signal, {
          runWaits: runWaits.signal, onAsking: (isAsking) => onAsking(id, isAsking), hasPlace: () => hasPlace(id), isSettled: () => settled.has(id),
        }).finally(() => {
          running.delete(id)
          if (item.status === 'done' || item.status === 'quarantined') endedSinceRead += 1
        }))
      }
      if (reading === undefined && !running.size) {
        if (isListRead || rereadFailure !== undefined || isStopping(run) || deadline.signal.aborted) break
        // The read beside them failed, and what is left needs the list: it is read once more.
        endedSinceRead += 1
        continue
      }
      if (reading === undefined && !answered.size && ![...asking].some((id) => settled.has(id)) && [...running.keys()].every(isAwaitingAnswer)) {
        runWaits.abort()
        await Promise.all(running.values())
        break
      }
      // Looked at again now and then: an item that starts or stops asking moves nothing that is awaited here.
      await Promise.race([...running.values(), ...reading === undefined ? [] : [reading], new Promise((r) => setTimeout(r, ANSWER_POLL_MS))])
    }
  } finally {
    clearTimeout(timer)
  }
  // A stopping run starts no more items: those not yet started stay pending, for resume.
  if (isStopping(run)) {
    blockState.status = 'interrupted'
    store.writeState(state)
    return false
  }
  // Items waiting for an answer, and those that depend on them, stay as they are: an answer resumes them.
  if (runWaits.signal.aborted) {
    blockState.status = 'asking'
    store.writeState(state)
    return false
  }
  // Items not done stay pending, so that resume runs them again.
  if (deadline.signal.aborted) return fail(`timed out after ${block.timeout}`)
  // Items not yet started stay pending, so that resume reads the list again and runs them.
  if (rereadFailure !== undefined) return fail(`list not read again · ${rereadFailure}`)
  // Nothing is running, so whatever is still pending can never start.
  const stuck = Object.keys(items).filter((id) => items[id].status === 'pending')
  if (stuck.length) store.appendEvent({ item: RUN_ITEM, node: block.id, n, mark: 'fail', text: `deadlock: ${stuck.join(', ')} can never start` })
  for (const id of stuck) {
    if (items[id].status === 'pending') quarantine(id, `deadlock: waiting on ${items[id].dependsOn.filter((d) => items[d].status !== 'done').join(', ')}`)
  }

  const quarantined = Object.keys(items).filter((id) => items[id].status === 'quarantined')
  if (quarantined.length) return fail(`${quarantined.length} of ${Object.keys(items).length} items quarantined: ${quarantined.join(', ')}`)
  blockState.status = 'done'
  store.appendEvent({ item: RUN_ITEM, node: block.id, n, mark: 'ok', text: `${Object.keys(items).length} items done` })
  store.writeState(state)
  return true
}

/** Runs one item's whole body in its own worktree; a failing node quarantines the item. */
async function runItem(
  run: RunContext, block: ForEachBlock, id: string, item: ItemState, quarantine: (id: string, reason: string) => void,
  isStubItem: boolean, deadline: AbortSignal, waiting: Pick<Caller, 'runWaits' | 'onAsking' | 'hasPlace' | 'isSettled'>,
): Promise<void> {
  const { repo, state, store } = run
  const { runWaits } = waiting
  item.status = 'running'
  // A resumed item already has its worktree, where it left off.
  if (item.startSha === undefined) {
    try {
      if (!run.isDryRun) addItemWorktree(repo, item.worktree, item.branch, state.lastGreen)
    } catch (err) {
      item.failure = (err as Error).message
      quarantine(id, 'item worktree not created')
      store.writeState(state)
      return
    }
    // Set only once the item worktree exists: it marks an item whose work is kept.
    item.startSha = state.lastGreen
    item.startedAt = new Date().toISOString()
    store.appendEvent({ item: id, mark: 'start', text: `item on ${item.branch} from ${item.startSha.slice(0, 7)}` })
  } else {
    store.appendEvent({ item: id, mark: 'start', text: `item resumed on ${item.branch}` })
  }
  store.writeState(state)
  const caller: Caller = {
    item: id,
    worktree: item.worktree,
    nodes: item.nodes,
    startSha: item.startSha,
    branch: item.branch,
    deadline,
    ...waiting,
    scope: () => {
      const fields = { ...item.fields, branch: item.branch, worktree: item.worktree, start_sha: item.startSha }
      return { ...buildTemplateScope(state, run.runHome), ...buildNodeScope(item.nodes), item: isStubItem ? buildStubFields(fields) : fields }
    },
  }
  // The body as it runs, each node with the locked section it belongs to, if any.
  const body = listSections(block.nodes).map(({ node, sectionId, lock, isBlock }) => ({
    node, section: sectionId === undefined ? undefined : { id: sectionId, lock: lock!, isBlock },
  }))
  /** The locked section this item is inside, holding its lock, and the nodes of it whose last run failed. */
  let held: { id: string, lock: string, n: number, failedNodes: Set<string> } | undefined
  /** Leaves the locked section: the lock goes to the next item, and the last green commit moves up if everything passed. */
  const leaveLockedSection = (): void => {
    if (held === undefined) return
    const { id: section, lock, n, failedNodes: red } = held
    held = undefined
    delete item.heldLock
    // The lock goes to the next item even if recording the exit throws.
    try {
      const isGreen = red.size === 0
      let text = `lock ${lock} released`
      if (isGreen && !run.isDryRun) {
        state.lastGreen = runGit(state.worktree, 'rev-parse', 'HEAD')
        text += ` · last green ${state.lastGreen.slice(0, 7)}`
      }
      if (item.nodes[section].status === 'running') item.nodes[section].status = isGreen ? 'done' : 'failed'
      store.appendEvent({ item: id, node: section, n, mark: isGreen ? 'ok' : 'fail', text })
    } finally {
      releaseLock(run, lock)
    }
    store.writeState(state)
  }
  const nodes = body.map((b) => b.node)
  /** Gives the item up: it is quarantined, its failure kept for a human. */
  const giveUp = (failure: string, reason: string): void => {
    leaveLockedSection()
    item.failure = failure
    quarantine(id, reason)
    store.writeState(state)
  }
  /**
   * Catches the item up before its retry target runs again. A catch-up that fails uses up the
   * target's run it was for, and is done again while the target's budget lasts.
   */
  const catchUpBefore = async (target: number): Promise<'done' | 'interrupted' | { failure: string }> => {
    const targetNode = nodes[target]
    const targetState = item.nodes[targetNode.id]
    for (;;) {
      item.catchUpTarget = targetNode.id
      store.writeState(state)
      const caught = await catchUp(run, block, caller)
      if (caught === 'interrupted') return caught
      delete item.catchUpTarget
      if (caught !== 'done') {
        targetState.runs += 1
        targetState.status = 'failed'
        targetState.failure = caught.failure
        targetState.lastFailure = caught.failure
      }
      store.writeState(state)
      if (caught === 'done' || !hasBudgetLeft(targetNode, targetState)) return caught
    }
  }
  try {
    let start = findResumeIndex(nodes, item.nodes)
    // An item stopped while catching up catches up again on resume, then runs its retry target.
    if (item.catchUpTarget !== undefined) {
      const target = nodes.findIndex((n) => n.id === item.catchUpTarget)
      delete item.catchUpTarget
      if (target !== -1) {
        start = target
        // A crash may have left the catch-up merge halfway.
        if (!run.isDryRun) abortMergeInProgress(item.worktree)
        const caught = block.catch_up && !run.isDryRun ? await catchUpBefore(target) : 'done'
        if (caught === 'interrupted') return
        if (caught !== 'done') return giveUp(caught.failure, BUDGET_USED_UP)
      }
    }
    for (let i = start; i < body.length; i++) {
      // Past the for-each's timeout, the item starts no more nodes: it is left to resume.
      if (deadline?.aborted) return
      const { node, section } = body[i]
      if (held !== undefined && held.id !== section?.id) leaveLockedSection()
      if (section !== undefined && held === undefined) {
        const sectionState = item.nodes[section.id]
        if (section.isBlock) {
          sectionState.status = 'running'
          sectionState.runs += 1
        }
        const n = section.isBlock ? sectionState.runs : sectionState.runs + 1
        if (run.locks.get(section.lock)?.holder !== undefined) {
          item.awaitedLock = section.lock
          store.writeState(state)
        }
        await acquireLock(run, section.lock, id, section.id, n)
        held = { id: section.id, lock: section.lock, n, failedNodes: new Set() }
        // An item let in only because the run is stopping is still waiting for the lock, as far as the run view goes.
        if (isStopping(run) || deadline?.aborted || runWaits?.aborted) return
        delete item.awaitedLock
        // Recorded so that, stopped inside the section, the item takes the lock back first on resume.
        item.heldLock = section.lock
        if (section.isBlock) store.appendEvent({ item: id, node: section.id, n, mark: 'start', text: `lock ${section.lock}` })
      }
      // Nodes of a lock block run in the run worktree: they work on what was merged there.
      const at = section?.isBlock ? { ...caller, worktree: state.worktree, itemWorktree: caller.worktree } : caller
      const outcome = await runNode(run, node, at)
      // Settled elsewhere, such as a ticket closed on GitHub: its question goes, and the rest of it isn't needed.
      if (outcome === 'asking' && waiting.isSettled?.()) {
        item.nodes[node.id].status = 'skipped'
        store.appendEvent({ item: id, node: node.id, n: item.nodes[node.id].runs, mark: 'skip', text: 'no longer asking · the list says it is done' })
        break
      }
      if (outcome === 'interrupted' || outcome === 'asking') return
      // A node sent back to and passing on its next run no longer counts against the section.
      if (outcome === 'failed') held?.failedNodes.add(node.id)
      else held?.failedNodes.delete(node.id)
      if (outcome === 'failed' && !node.continue_on_error) {
        const failure = item.nodes[node.id].failure ?? ''
        // A merge's handlers already ran, as its rescue.
        if (!('merge' in node) && await runHandlers(run, node, at, failure) === 'interrupted') return
        const target = sendBack(node, nodes, item.nodes, failure)
        // The item leaves its locked section first, so no lock is held while it catches up.
        if (target !== undefined && block.catch_up && !run.isDryRun) {
          leaveLockedSection()
          const caught = await catchUpBefore(target)
          if (caught === 'interrupted') return
          if (caught !== 'done') return giveUp(caught.failure, BUDGET_USED_UP)
        }
        if (target !== undefined) { i = target - 1; continue }
        return giveUp(failure, node.retry_from === undefined ? `${node.id} failed` : BUDGET_USED_UP)
      }
    }
    leaveLockedSection()
  } finally {
    // A stopping item lets go of its lock, so no item waits behind it forever. An item that waits for an
    // answer keeps it on record, and takes it back first on resume.
    if (held !== undefined) releaseLock(run, held.lock, runWaits?.aborted)
    // An item the run stopped in the middle of, or its for-each's timeout, or a question, is still to do.
    if (item.status === 'running' && (isStopping(run) || deadline?.aborted || runWaits?.aborted)) item.status = 'pending'
  }
  item.status = 'done'
  item.endedAt = new Date().toISOString()
  let removed = 'worktree and branch removed'
  try {
    if (!run.isDryRun) removeItemWorktreeAndBranch(repo, item.worktree, item.branch)
  } catch (err) {
    removed = `worktree and branch not removed · ${(err as Error).message}`
  }
  store.appendEvent({ item: id, mark: 'ok', text: `item done · ${removed}` })
  store.writeState(state)
}

/** How long a for-each's `list_version` may take. */
const LIST_VERSION_MS = 30_000

const BUDGET_USED_UP = 'budget used up'

/**
 * Merges the last green commit into an item branch, in its worktree, before its retry target runs
 * again. A conflict runs the for-each's catch_up_on_failure handlers there; if they clear it, the
 * merge is committed, otherwise it is aborted and the catch-up fails.
 */
async function catchUp(run: RunContext, block: ForEachBlock, caller: Caller): Promise<'done' | 'interrupted' | { failure: string }> {
  const { state, store } = run
  const { item, worktree } = caller
  const green = state.lastGreen
  const message = `catch up: ${state.id}/${item}`
  const preSha = runGit(worktree, 'rev-parse', 'HEAD')
  let merged: ReturnType<typeof mergeBranch>
  try {
    merged = mergeBranch(worktree, green, message)
  } catch (err) {
    // A merge git refused to start, such as over untracked files it would overwrite.
    const failure = `catch-up not started · ${(err as Error).message}`
    store.appendEvent({ item, mark: 'fail', text: failure })
    return { failure }
  }
  if (merged.ok) {
    store.appendEvent({ item, mark: 'ok', text: `caught up with last green ${green.slice(0, 7)}` })
    return 'done'
  }
  const conflict = `catch-up conflict in ${merged.conflicts.join(', ')}`
  if (await runHandlers(run, block, caller, conflict, block.catch_up_on_failure ?? []) === 'interrupted') {
    abortMergeInProgress(worktree)
    return 'interrupted'
  }
  const concluded = concludeMerge(worktree, merged.conflicts, message, preSha)
  if (!concluded.ok) {
    store.appendEvent({ item, mark: 'fail', text: `${conflict} · ${concluded.reason} · catch-up aborted` })
    return { failure: `${conflict}\n${concluded.reason}` }
  }
  store.appendEvent({ item, mark: 'ok', text: `conflict resolved · caught up with last green ${green.slice(0, 7)}` })
  return 'done'
}

/**
 * Sends a failed node's work back to its retry target while the target's max_runs budget lasts,
 * and gives the target the failure as its last_failure. Returns the target's index in the body,
 * or undefined when the node has no retry_from or the budget is used up.
 */
function sendBack(node: TopLevelNode, body: TopLevelNode[], nodes: Record<string, NodeState>, failure: string): number | undefined {
  if (node.retry_from === undefined) return undefined
  const target = body.findIndex((n) => n.id === node.retry_from)
  const targetState = nodes[node.retry_from]
  // An approval's No always sends the work back, and the run it causes is never charged; an approval
  // that couldn't be asked, such as a plan that can't be read, is charged like any failure.
  if ('ask' in node && targetState.sentBack !== undefined) {
    targetState.unchargedRuns = (targetState.unchargedRuns ?? 0) + 1
    targetState.lastFailure = failure
    return target
  }
  if (!hasBudgetLeft(body[target], targetState)) return undefined
  targetState.lastFailure = failure
  return target
}

/** Whether a retry target may run again: its charged runs are fewer than its max_runs. */
function hasBudgetLeft(target: TopLevelNode, targetState: NodeState): boolean {
  return targetState.runs - (targetState.unchargedRuns ?? 0) < (target.max_runs ?? 1)
}

/**
 * Runs a failed node's on_failure handlers in its caller (same item, same worktree), with the
 * failure as their last_failure. Whether a handler passes or fails, the node's failure still counts.
 */
async function runHandlers(run: RunContext, node: TopLevelNode, caller: Caller, failure: string, ids = node.on_failure ?? []): Promise<'done' | 'interrupted'> {
  for (const id of ids) {
    const handler = run.flow.handlers.find((h) => h.id === id)!
    caller.nodes[id] ??= { status: 'pending', runs: 0 }
    const outcome = await runNode(run, handler, { ...caller, scope: () => ({ ...caller.scope(), last_failure: failure }) })
    if (outcome === 'interrupted') return 'interrupted'
  }
  return 'done'
}

/** Each cycle in the pending items' dependencies, as the ids around it. */
function findDependencyCycles(items: Record<string, ItemState>): string[][] {
  const cycles: string[][] = []
  const done = new Set<string>()
  const visit = (id: string, path: string[]): void => {
    const at = path.indexOf(id)
    if (at !== -1) { cycles.push(path.slice(at)); return }
    if (done.has(id) || items[id]?.status !== 'pending') return
    for (const dep of items[id].dependsOn) visit(dep, [...path, id])
    done.add(id)
  }
  for (const id of Object.keys(items)) visit(id, [])
  return cycles
}

/** The status and output of every node that has run. */
function buildNodeScope(nodes: Record<string, NodeState>): Record<string, unknown> {
  const scope: Record<string, unknown> = {}
  for (const [id, node] of Object.entries(nodes)) {
    // A merge's own rescue handlers see its pre_sha while it still runs.
    if (node.status === 'pending' || (node.status === 'running' && node.preSha === undefined)) continue
    scope[id] = { status: node.status, output: node.status !== 'done' ? '' : node.isStubbed ? new Stub() : node.output ?? '' }
    if (node.preSha !== undefined) Object.assign(scope[id] as object, { pre_sha: node.preSha, merged_sha: node.mergedSha ?? '' })
    if (node.needsWork !== undefined || node.isStubbed) {
      const isDone = node.status === 'done' && !node.isStubbed
      Object.assign(scope[id] as object, node.isStubbed ? { needs_work: new Stub(), work: new Stub() } : { needs_work: isDone && node.needsWork === true, work: isDone ? node.work ?? '[]' : '' })
    }
  }
  return scope
}

/** What templates can see: inputs, the run, and the status and output of every node that has run. */
export function buildTemplateScope(state: RunState, runHome: string): Record<string, unknown> {
  const scope = buildNodeScope(state.nodes)
  scope.inputs = state.inputs
  scope.flow = { dir: dirname(state.flowPath ?? '') }
  scope.run = { id: state.id, branch: state.branch, base: state.base, last_green: state.lastGreen, worktree: state.worktree, home: runHome }
  return scope
}

/** For templates the flow loader has already checked can always render. */
function renderOrThrow(text: string, scope: Record<string, unknown>): string {
  const rendered = render(text, scope)
  if (!rendered.ok) throw new Error(rendered.error)
  return rendered.text
}

export function readState(runHome: string): RunState | null {
  const read = readCheckedState(runHome)
  return read?.ok ? read.state : null
}

type CheckedState = { ok: true, state: RunState } | { ok: false, errors: string[] }

/** The run's state, refused when a newer project-flow wrote it; a state from before versions reads as it is. */
function readCheckedState(runHome: string): CheckedState | null {
  const path = join(runHome, 'state.json')
  if (!existsSync(path)) return null
  const state = JSON.parse(readFileSync(path, 'utf8')) as RunState
  if ((state.version ?? 0) > STATE_VERSION) {
    return { ok: false, errors: [
      `${NAMES.cli}: run "${state.id}" was written by a newer ${NAMES.product} (state version ${state.version}; this one reads up to ${STATE_VERSION})`,
      `  update ${NAMES.product} to use this run`,
    ] }
  }
  return { ok: true, state }
}

/**
 * A run with this id already has a run home, finished or not: never clobber it, since its run
 * branch may hold merges not yet pushed. Say how to clean it up.
 */
function buildRunExistsErrors(earlier: RunState, runHome: string): string[] {
  return [
    `${NAMES.cli}: a run "${earlier.id}" already exists (${earlier.status}${earlier.reason ? ` · ${earlier.reason}` : ''})`,
    '  to start over, remove it first:',
    `    git worktree remove --force ${earlier.worktree}`,
    `    git branch -D ${earlier.branch}`,
    `    rm -rf ${runHome}`,
  ]
}

/** The pid of the orchestrator driving this run, if it is alive: another process that claimed it, or the one that recorded it running. */
export function readLiveOrchestratorPid(runHome: string, state: RunState): number | null {
  const claimant = readRunClaimPid(runHome)
  if (claimant !== null && claimant !== process.pid) return claimant
  const pid = readRunProcesses(runHome)?.pid
  return state.status === 'running' && pid !== undefined && isAlive(pid) ? pid : null
}

/**
 * A run still marked `running` whose orchestrator is dead has crashed: kill the strays it left
 * behind and record it as `stopped / crashed`, so that resuming it is enough.
 */
export function reconcileCrashed(runHome: string, state: RunState): void {
  if (state.status !== 'running' || readLiveOrchestratorPid(runHome, state) !== null) return
  const killed = killStrays(runHome)
  state.status = 'stopped'
  state.reason = 'crashed'
  // The orchestrator's last write is as close as we get to when it died.
  state.endedAt ??= statSync(join(runHome, 'state.json')).mtime.toISOString()
  const store = new RunStore(runHome)
  store.writeState(state)
  const strays = killed.length ? ` · killed ${killed.length} stray process group${killed.length > 1 ? 's' : ''}` : ''
  store.appendEvent({ item: RUN_ITEM, mark: 'stop', text: `run stopped · crashed${strays}` })
}

/** A run read from its run home, with a crashed one already recorded as `stopped / crashed`. */
export interface StoredRun { runHome: string, state: RunState }

function readRun(runHome: string): ResolveResult | null {
  const read = readCheckedState(runHome)
  if (!read?.ok) return read
  reconcileCrashed(runHome, read.state)
  return { ok: true, runHome, state: read.state }
}

/** The folder of every repo's runs, one folder per repo key. */
function buildHomeFolder(): string {
  return join(homedir(), NAMES.homeFolder)
}

function listFolders(dir: string): string[] {
  return existsSync(dir) ? readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name) : []
}

/** Every run of every repo, newest first, with the repo key it is looked up by. */
export function listAllRuns(): (StoredRun & { repoKey: string })[] {
  const home = buildHomeFolder()
  return listFolders(home)
    .flatMap((repoKey) => listFolders(join(home, repoKey)).map((id) => ({ repoKey, read: readRun(join(home, repoKey, id)) })))
    // A run a newer project-flow wrote is left out: this one can't read it.
    .flatMap(({ repoKey, read }) => read?.ok ? [{ repoKey, runHome: read.runHome, state: read.state }] : [])
    .sort((a, b) => b.state.startedAt.localeCompare(a.state.startedAt))
}

/** One run of any repo, by its repo key and run id. */
export function lookUpRun(repoKey: string, runId: string): ResolveResult {
  const isSegment = (s: string): boolean => s === basename(s) && !s.startsWith('.')
  if (!isSegment(runId)) return { ok: false, errors: [`${NAMES.cli}: "${runId}" is not a run id`] }
  if (!isSegment(repoKey)) return { ok: false, errors: [`${NAMES.cli}: "${repoKey}" is not a repo key`] }
  return readRun(join(buildHomeFolder(), repoKey, runId)) ?? { ok: false, errors: [`${NAMES.cli}: no run "${runId}"`] }
}

/** Every run of this repo, newest first. */
export function listRuns(repo: string): StoredRun[] {
  const repoKeys = [readRepoKey(repo), readRepoName(repo)]
  return listAllRuns().filter((r) => repoKeys.includes(r.repoKey))
}

export type ResolveResult = ({ ok: true } & StoredRun) | { ok: false, errors: string[] }

/** `<run>` is optional when the repo has exactly one unfinished run. */
export function resolveRun(repo: string, runArg?: string): ResolveResult {
  if (runArg) {
    const isOlder = !existsSync(join(buildRunsRoot(repo), runArg, 'state.json')) && existsSync(join(buildOlderRunsRoot(repo), runArg, 'state.json'))
    return lookUpRun(isOlder ? readRepoName(repo) : readRepoKey(repo), runArg)
  }
  const runs = listRuns(repo)
  const unfinished = runs.filter((r) => r.state.status !== 'finished')
  if (unfinished.length === 1) return { ok: true, ...unfinished[0] }
  if (unfinished.length === 0) {
    if (runs.length === 0) return { ok: false, errors: [`${NAMES.cli}: no unfinished run in this repo, and no run to name`] }
    return { ok: false, errors: [`${NAMES.cli}: no unfinished run in this repo, name one:`, ...runs.map((r) => `  ${r.state.id}`)] }
  }
  return { ok: false, errors: [`${NAMES.cli}: more than one unfinished run, name one:`, ...unfinished.map((r) => `  ${r.state.id}`)] }
}
