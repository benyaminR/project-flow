// The run view: one run, ready to draw. A sentence on how it is doing, its top-level nodes, and
// the items of its for-each as a laid-out dependency graph. The app draws it and holds no rules.
import { existsSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { listSections, parseFlow, type AskNode, type ForEachBlock, type TopLevelNode } from './flow.ts'
import type { StoredRun } from './orchestrator.ts'
import { buildAnswerPath, buildLogFolderPath, buildQuestionPath, parseEvent, readOpenQuestions, RUN_ITEM, type OpenQuestion, type ItemState, type NodeState, type ParsedRunEvent, type RunState } from './store.ts'
import { buildTestReportView, findGapMismatch, type FindGap, type GapLink, type MismatchRef, type ViewTestReport } from './test-report-view.ts'
import { BOX, buildPhases, GAP, type ViewPhase } from './phase-view.ts'
import type { TestReport, TestReportSoFar } from './tester.ts'
import { formatDuration } from './views.ts'

/** How a node or item looks: done is quiet, running is blue, and only what needs you is orange. */
export type ViewStatus = 'done' | 'running' | 'asking' | 'pending' | 'skipped' | 'interrupted' | 'gaveUp' | 'held'

/**
 * One top-level node: a box of its phase; a for-each's items are drawn in its place once it has them.
 * A for-each counts its items; any other node keeps what came out of it.
 */
export interface ViewNode {
  id: string, label: string, status: ViewStatus
  /** What the node does, as the flow says it. */
  description: string | null
  items: { done: number, total: number } | null
  output: string | null, runs: number, time: string, logs: string[]
  /** Why it failed, while it is failed. */
  failure: string | null
  /** For a node whose result is a test report (`result: test-report`): the report, ready to draw; null otherwise. */
  testReport: ViewTestReport | null
  /** For the node that makes the changes for your gaps, once it has begun: those changes; null otherwise. */
  changes: ViewChanges | null
}

/** One node of an item, in its panel: how often and how long it ran, and the log folder of each run. */
export interface ViewItemNode { id: string, label: string, status: ViewStatus, runs: number, time: string, logs: string[] }

/**
 * One item: a named box of the graph, placed by the helper. `now` is all the box says: the node a
 * running item is at, or where it gave up. Its panel shows the rest.
 */
export interface ViewItem {
  id: string, title: string, status: ViewStatus, now: string, x: number, y: number
  /** What kind of item it is, as its list says (`kind`), such as a planning session's; null when it doesn't say. */
  kind: string | null
  /** Once it is done, what was decided, as its list says (`decided`); null otherwise. */
  decided: string | null
  nodes: ViewItemNode[]
  /** The titles of the items it waits for, and of the items that come after it. */
  waitsFor: string[], then: string[]
}

/** A line from an item to one that depends on it, from the right edge of one box to the left edge of the other. */
export interface ViewEdge { from: string, to: string, x1: number, y1: number, x2: number, y2: number, gaveUp: boolean }

/** The items of a for-each as a dependency graph, left to right. */
export interface ViewGraph {
  width: number, height: number, items: ViewItem[], edges: ViewEdge[]
}

/** What the run asks you, as the row and the run view say it: `Needs you: a question, <label>`. */
export function describeOpenQuestions(questions: OpenQuestion[]): string {
  // A node that is itself called "Questions" adds nothing.
  const labels = questions.map((q) => q.label).filter((label) => label !== 'Questions')
  return ['Needs you: ' + (questions.length === 1 ? 'a question' : `${questions.length} questions`), ...labels].join(', ')
}

/** The open questions of a run whose answer is saved, while its session hasn't taken the answer up yet. */
export interface TakingUp {
  /** The nodes that asked, each as `<item>/<node>`. */
  nodes: Set<string>
  /** Why the run couldn't be continued with them, in one sentence; null while it is being continued. */
  problem: string | null
  /** Whether they wait because the user, or a usage limit, stopped the run. */
  isStopped: boolean
}

/**
 * The run's open questions: those still to answer, and those answered whose session goes on next.
 * `failure` is why the helper couldn't continue the run with its answers, if it tried.
 */
export function readQuestionProgress({ runHome, state }: StoredRun, failure: string | null): { questions: OpenQuestion[], takingUp: TakingUp } {
  const open = readOpenQuestions(runHome, state)
  const answered = open.filter((q) => existsSync(buildAnswerPath(runHome, q.id)))
  const isCrashed = state.status === 'stopped' && state.reason === 'crashed'
  const problem = !answered.length || state.status === 'running' ? null
    : isCrashed ? 'The run stopped unexpectedly.'
    : state.status === 'waiting' && state.reason === 'needs-you' ? 'Another part of this run failed. Try again goes on with your answer, and tries that part once more.'
    : failure
  return {
    questions: open.filter((q) => !answered.includes(q)),
    takingUp: { nodes: new Set(answered.map((q) => `${q.item}/${q.node}`)), problem, isStopped: state.status === 'stopped' && !isCrashed },
  }
}

/**
 * One item of a growing list, such as a ticket of a map, as a line of the ticket list: whether its session
 * is at work, asks you, or is settled. `stuck`: its answer is saved, but the run couldn't go on with it.
 */
export interface ViewTicket {
  id: string, title: string
  state: 'ready' | 'working' | 'stuck' | 'waiting' | 'gaveUp' | 'stopped' | 'done'
  /** How it is doing, in words. */
  line: string
  /** Its questions to answer, by their ids: they are shown and sent without those of the other tickets. */
  questions: string[]
  /** The for-each it is an item of. */
  block: string
}

export interface RunView {
  type: 'run'
  repo: string
  id: string
  /** How the run is doing, in one sentence. */
  sentence: string
  /** Whether anything needs you, and how far the run is. */
  detail: string
  needsYou: boolean
  nodes: ViewNode[]
  /** The flow as graphs, one per phase, and the one the run is in, by its index. */
  phases: ViewPhase[]
  currentPhase: number
  /** The questions the run asks you and that you haven't answered yet. */
  questions: OpenQuestion[]
  /** Why the run couldn't go on with an answer you sent, in one sentence; it goes away once it is continued. */
  continueProblem: string | null
  /** The items of the growing list the run is in, such as a map's tickets; none once it is through them. */
  tickets: ViewTicket[]
}

/** The changes for your gaps: every decision and how far it is. */
export interface ViewChanges {
  decisions: { title: string, decision: string | null, needsWork: boolean, progress: ChangeProgress }[]
  /** How many decisions need work, and how many of them are made. */
  done: number, total: number
}

/** How far the change for one decision is, as the session that makes it says. */
export type ChangeProgress = 'waiting' | 'working' | 'done'

/** The flow the run started with, from its flow snapshot. */
function readFlowNodes(runHome: string): TopLevelNode[] {
  const path = join(runHome, 'flow.yaml')
  if (!existsSync(path)) return []
  const loaded = parseFlow(readFileSync(path, 'utf8'), path, { isPromptFileRead: false })
  return loaded.ok ? loaded.flow.nodes : []
}

/** How an answered question looks until its session goes on. */
function toTakingUpStatus({ problem, isStopped }: TakingUp): ViewStatus {
  return problem !== null ? 'asking' : isStopped ? 'interrupted' : 'running'
}

function toViewStatus(node: NodeState, takingUp?: TakingUp, key = ''): ViewStatus {
  if (node.status === 'asking' && takingUp?.nodes.has(key)) return toTakingUpStatus(takingUp)
  return node.status === 'failed' ? 'gaveUp' : node.status
}

const titleOf = (id: string, items: Record<string, ItemState>): string => {
  const title = items[id]?.fields.title
  return typeof title === 'string' && title ? title : id
}

/** What the nodes are called: their labels, or their ids. A node without a label is plumbing in a flow with phases, and has no name to say. */
function listNames(flow: TopLevelNode[], nodes: TopLevelNode[]): string[] {
  const hasPhases = flow.some((n) => n.phase !== undefined)
  return nodes.filter((n) => !hasPhases || n.label !== undefined).map((n) => n.label ?? n.id)
}

const joinNames = (names: string[]): string => [names.slice(0, -1).join(', '), names.at(-1)].filter(Boolean).join(' and ')

/** What a run is working on, as its row says it: the names of its running nodes. */
export function describeWork({ runHome, state }: StoredRun): string {
  const flow = readFlowNodes(runHome)
  const names = listNames(flow, flow.filter((n) => state.nodes[n.id]?.status === 'running'))
  return names.length ? `Working on ${joinNames(names)}` : 'Working'
}

/** An item that gave up itself; `key` tells it from an item with the same id in another for-each. */
export interface GivenUp { key: string, title: string }

/** The items that gave up, in every for-each; not those that only wait for one of them. */
export function listGivenUp(state: RunState): GivenUp[] {
  return Object.entries(state.nodes).flatMap(([node, { items = {} }]) => Object.keys(items)
    .filter((id) => items[id].status === 'quarantined' && !isHeldBack(id, items))
    .map((id) => ({ key: `${node}/${id}`, title: titleOf(id, items) })))
}

/** Whether a for-each still has items to do: the parts that go on while one that gave up waits for you. */
const isStillBuilding = (state: RunState): boolean => Object.values(state.nodes)
  .some((n) => n.status === 'running' && Object.values(n.items ?? {}).some((i) => i.status === 'running' || i.status === 'pending'))

/** What a live run says as soon as an item gives up: which one, and that others are still being built, if any are. */
export function describeGivenUp(state: RunState, givenUp: GivenUp[]): string {
  return `Needs you: ${givenUp.map((g) => g.title).join(', ')} gave up${isStillBuilding(state) ? ', other parts are still being built' : ''}`
}

function describeRun(state: RunState, flow: TopLevelNode[], items: Record<string, ItemState> | undefined, questions: OpenQuestion[], takingUp: TakingUp): { sentence: string, detail: string } {
  const all = Object.entries(items ?? {})
  const done = all.filter(([, i]) => i.status === 'done').length
  const held = all.filter(([id]) => isHeldBack(id, items!)).length
  const gaveUp = listGivenUp(state).map((g) => g.title)
  const heldBack = held === 0 ? '' : ` ${held} more ${held === 1 ? 'is' : 'are'} held back by ${gaveUp.length === 1 ? 'it' : 'them'}.`
  const doneOfAll = `${done} of ${all.length} done.`
  const label = (id: string): string => flow.find((n) => n.id === id)?.label ?? id
  if (state.status === 'finished') {
    return { sentence: 'Finished.', detail: all.length ? `All ${all.length} items are done. Nothing needs you.` : 'Nothing needs you.' }
  }
  if (takingUp.problem !== null) return { sentence: 'Needs you: the run couldn\'t go on with your answer.', detail: `Your answer is saved. ${takingUp.problem}` }
  // An open question needs you, also while the rest of the run is still working.
  if (questions.length && (state.status === 'waiting' || state.status === 'running')) {
    return { sentence: `${describeOpenQuestions(questions)}.`, detail: state.status === 'running' ? 'The rest keeps going.' : 'Nothing else can run until you answer.' }
  }
  if (state.status === 'waiting' && takingUp.nodes.size) return { sentence: 'Continuing with your answer.', detail: 'Nothing needs you.' }
  if (state.status === 'waiting') {
    if (gaveUp.length) {
      return { sentence: `Needs you: ${gaveUp.join(', ')} gave up.`, detail: `${doneOfAll}${heldBack} Nothing else can run.` }
    }
    const failed = Object.entries(state.nodes).filter(([, n]) => n.status === 'failed' && n.items === undefined).map(([id]) => label(id))
    return { sentence: `Needs you: ${failed.join(', ') || 'the run is waiting'}${failed.length ? ' failed' : ''}.`, detail: 'Nothing else can run.' }
  }
  if (state.status === 'stopped') {
    if (state.reason === 'crashed') return { sentence: 'Needs you: the run stopped unexpectedly.', detail: 'Continue it to go on from where it stopped.' }
    // The reset time is said once, under the runs, not again here.
    if (state.reason === 'usage-limit') return { sentence: 'Stopped at the usage limit.', detail: 'Nothing needs you.' }
    if (state.reason === 'pr-closed') return { sentence: 'Stopped: the pull request was closed on GitHub.', detail: 'Nothing was deleted. Continue it to ask about the merge again.' }
    return { sentence: 'Stopped by you.', detail: 'Nothing needs you.' }
  }
  // An item that gave up needs you at once, but a live run can't be continued yet.
  if (gaveUp.length) {
    const rest = isStillBuilding(state) ? ' The rest is still being built.' : ''
    return { sentence: `Needs you: ${gaveUp.join(', ')} gave up.`, detail: `${doneOfAll}${heldBack}${rest} Once the run waits, Continue tries again.` }
  }
  const atWork = flow.filter((n) => !('for_each' in n) && state.nodes[n.id]?.status === 'running')
  const running = listNames(flow, atWork)
  if (atWork.length && !running.length) return { sentence: 'Getting the next step ready.', detail: 'Nothing needs you.' }
  if (running.length || items === undefined) {
    return { sentence: running.length ? `Working on ${joinNames(running)}.` : 'Working.', detail: all.length && done === all.length ? `All ${all.length} items are done. Nothing needs you.` : 'Nothing needs you.' }
  }
  const inProgress = all.filter(([, i]) => i.status === 'running').length
  return { sentence: `${inProgress} ${inProgress === 1 ? 'item' : 'items'} in progress.`, detail: `${doneOfAll} Nothing needs you.` }
}

function toItemStatus(id: string, items: Record<string, ItemState>, takingUp?: TakingUp): ViewStatus {
  const item = items[id]
  if (isHeldBack(id, items)) return 'held'
  if (item.status === 'quarantined') return 'gaveUp'
  const asking = Object.entries(item.nodes).filter(([, n]) => n.status === 'asking')
  if (asking.length) return takingUp !== undefined && asking.every(([node]) => takingUp.nodes.has(`${id}/${node}`)) ? toTakingUpStatus(takingUp) : 'asking'
  return item.status
}

/**
 * An item that never started because something it depends on gave up; the orchestrator
 * quarantines it too, but it is not what needs you.
 */
function isHeldBack(id: string, items: Record<string, ItemState>): boolean {
  const item = items[id]
  if (item.startSha !== undefined) return false
  if (item.status === 'quarantined') return item.reason?.startsWith('depends on quarantined ') ?? false
  return item.status === 'pending' && item.dependsOn.some((d) => items[d]?.status === 'quarantined')
}

/**
 * Each item in the column after its deepest dependency. Within a column, items are ordered by
 * where their dependencies are, and every column is centred on the tallest.
 */
function layOutGraph(block: ForEachBlock, items: Record<string, ItemState>, runHome: string, events: ParsedRunEvent[], isPlumbingHidden = false, takingUp?: TakingUp): ViewGraph {
  const ids = Object.keys(items)
  const depth = new Map<string, number>()
  const findDepth = (id: string): number => {
    if (!depth.has(id)) {
      // Items in a dependency cycle are quarantined, not dropped; the cycle is cut where it closes.
      depth.set(id, 0)
      const deps = items[id].dependsOn.filter((d) => items[d] !== undefined)
      depth.set(id, deps.length ? 1 + Math.max(...deps.map(findDepth)) : 0)
    }
    return depth.get(id)!
  }
  const columns: string[][] = []
  for (const id of ids) (columns[findDepth(id)] ??= []).push(id)
  const height = Math.max(0, ...columns.map((c) => c.length * (BOX.height + GAP.y) - GAP.y))
  const at = new Map<string, { x: number, y: number }>()
  const meanDepY = (id: string): number => {
    const deps = items[id].dependsOn.filter((d) => at.has(d))
    return deps.reduce((sum, d) => sum + at.get(d)!.y, 0) / deps.length
  }
  columns.forEach((column, k) => {
    if (k > 0) column.sort((a, b) => meanDepY(a) - meanDepY(b))
    const offset = (height - (column.length * (BOX.height + GAP.y) - GAP.y)) / 2
    column.forEach((id, j) => at.set(id, { x: k * (BOX.width + GAP.x), y: offset + j * (BOX.height + GAP.y) }))
  })
  const viewItems = ids.map((id): ViewItem => {
    const item = items[id]
    const status = toItemStatus(id, items, takingUp)
    const isTakenUp = Object.entries(item.nodes).some(([node, n]) => n.status === 'asking' && takingUp?.nodes.has(`${id}/${node}`))
    const isShown = (node: { id: string, label?: string }): boolean => !isPlumbingHidden || node.label !== undefined || item.nodes[node.id]?.status === 'failed'
    const nodes = listSections(block.nodes).filter(({ node }) => isShown(node)).map(({ node }): ViewItemNode => {
      const nodeState = item.nodes[node.id] ?? { status: 'pending', runs: 0 }
      return {
        id: node.id, label: node.label ?? node.id, status: toViewStatus(nodeState, takingUp, `${id}/${node.id}`), runs: nodeState.runs,
        time: nodeState.runs ? formatDuration(sumRunTime(events, id, node.id, nodeState)) : '',
        logs: listLogFolders(runHome, id, node.id, nodeState.runs),
      }
    })
    const next = ids.filter((other) => items[other].dependsOn.includes(id))
    const waitsFor = item.dependsOn.filter((d) => items[d] !== undefined && items[d].status !== 'done')
    const current = nodes.find((n) => item.nodes[n.id]?.status === 'running' || item.nodes[n.id]?.status === 'interrupted')
    const failed = nodes.find((n) => n.status === 'gaveUp')
    const now = isTakenUp && status === 'running' ? 'Continuing…'
      : isTakenUp && status === 'interrupted' ? 'answered'
      : isTakenUp && takingUp!.problem !== null && status === 'asking' ? 'couldn\'t go on'
      : status === 'running' ? current?.label ?? ''
      : status === 'asking' ? 'needs your answer'
      : status === 'gaveUp' ? (failed ? `gave up at ${failed.label}` : 'gave up')
      : status === 'held' ? `held back by ${waitsFor.map((d) => titleOf(d, items)).join(', ')}`
      : ''
    const textField = (name: string): string | null => typeof item.fields[name] === 'string' && item.fields[name] !== '' ? item.fields[name] as string : null
    return {
      id, title: titleOf(id, items), status, now, ...at.get(id)!, nodes,
      kind: textField('kind'), decided: item.status === 'done' ? textField('decided') : null,
      waitsFor: waitsFor.map((d) => titleOf(d, items)), then: next.map((n) => titleOf(n, items)),
    }
  })
  const edges = ids.flatMap((id) => items[id].dependsOn.filter((d) => at.has(d)).map((d): ViewEdge => ({
    from: d, to: id,
    x1: at.get(d)!.x + BOX.width, y1: at.get(d)!.y + BOX.height / 2,
    x2: at.get(id)!.x, y2: at.get(id)!.y + BOX.height / 2,
    gaveUp: toItemStatus(d, items) === 'gaveUp',
  })))
  return { width: Math.max(0, columns.length * (BOX.width + GAP.x) - GAP.x), height, items: viewItems, edges }
}

/** One issue of a plan, as the plan file has it. */
interface PlanIssue { id: string | number, title: string, depends_on?: (string | number)[] }

/** A plan's issues as a graph of named boxes, laid out as the items of a for-each are: none has run yet. */
function layOutPlan(issues: PlanIssue[]): ViewGraph {
  const items: Record<string, ItemState> = {}
  for (const issue of issues) {
    items[String(issue.id)] = { status: 'pending', dependsOn: (issue.depends_on ?? []).map(String), fields: { title: issue.title }, branch: '', worktree: '', nodes: {} }
  }
  return layOutGraph({ id: 'plan', for_each: '', nodes: [] }, items, '', [])
}

/** A plan approval's question with its plan's issues laid out as a graph, ready to draw. */
function addPlanGraph(question: OpenQuestion): OpenQuestion {
  if (question.kind !== 'plan') return question
  return { ...question, questions: question.questions.map((q) => {
    const plan = q.plan as { issues?: PlanIssue[] } | undefined
    return plan?.issues ? { ...q, plan: { ...plan, graph: layOutPlan(plan.issues) } } : q
  }) }
}

/** A test report as text, read; null when it is none. */
function parseTestReport(text: string): TestReportSoFar | null {
  try {
    const report = JSON.parse(text) as TestReportSoFar
    return Array.isArray(report?.paths) ? report : null
  } catch {
    return null
  }
}

/**
 * A node's test report: its output once it is done, or, while the tester works, what it kept in the run
 * home so far, with the paths still to come. Null while there is none, or when it is no test report.
 */
function readTestReport(runHome: string, id: string, nodeState: NodeState, findGap: FindGap): ViewTestReport | null {
  // While it runs again, its output is still that of the run before.
  const isWorking = nodeState.status === 'running'
  const output = isWorking ? undefined : nodeState.output
  const kept = join(runHome, 'tests', `${id}-${nodeState.runs}`, 'report.json')
  const text = output ?? (existsSync(kept) ? readFileSync(kept, 'utf8') : undefined)
  const report = text === undefined ? null : parseTestReport(text)
  if (report === null) return null
  return output === undefined ? buildTestReportView(report, findGap, report.to_come ?? [], isWorking) : buildTestReportView(report, findGap)
}

/** The finished test reports of the run's nodes whose result is a test report. */
function readFinishedTestReports(flow: TopLevelNode[], state: RunState): TestReport[] {
  return flow.flatMap((node) => {
    const output = !('for_each' in node) && node.result === 'test-report' ? state.nodes[node.id]?.output : undefined
    const report = output === undefined ? null : parseTestReport(output)
    return report === null ? [] : [report]
  })
}

/** Every gap of the run's asks of gaps, as last asked, with the mismatches it names (`mismatches`). */
function readGaps(flow: TopLevelNode[], state: RunState, runHome: string): (GapLink & { mismatches: MismatchRef[] })[] {
  return flow.flatMap((node) => {
    const runs = state.nodes[node.id]?.runs ?? 0
    if (!('ask' in node) || node.kind !== 'gaps' || runs === 0) return []
    const question = `${RUN_ITEM}/${node.id}-${runs}`
    const path = buildQuestionPath(runHome, question)
    if (!existsSync(path)) return []
    let questions: { title: string, number?: number, mismatches?: MismatchRef[] }[]
    try {
      questions = (JSON.parse(readFileSync(path, 'utf8')) as { questions: typeof questions }).questions
    } catch {
      return []
    }
    if (!Array.isArray(questions)) return []
    return questions.map((q, index) => ({ question, index, number: Number(q.number ?? index + 1), title: q.title, mismatches: Array.isArray(q.mismatches) ? q.mismatches : [] }))
  })
}

/** Each gap of an open ask of gaps with the first mismatch it names, ready for its screen. */
function addGapMismatches(question: OpenQuestion, reports: TestReport[]): OpenQuestion {
  if (question.kind !== 'gaps') return question
  return { ...question, questions: question.questions.map((q) => {
    const [first] = Array.isArray(q.mismatches) ? q.mismatches as MismatchRef[] : []
    const mismatch = first === undefined ? null : findGapMismatch(reports, first)
    return mismatch === null ? q : { ...q, mismatch }
  }) }
}

/** The run's events, for how long each node ran. */
function readEvents(runHome: string): ParsedRunEvent[] {
  const path = join(runHome, 'events.log')
  if (!existsSync(path)) return []
  return readFileSync(path, 'utf8').split('\n').map(parseEvent).filter((e) => e !== null)
}

/** How long a node ran, over all its runs: from each run's first event to its last, or to now while it runs. */
function sumRunTime(events: ParsedRunEvent[], item: string, node: string, nodeState: NodeState): number {
  let total = 0
  for (let n = 1; n <= nodeState.runs; n++) {
    const own = events.filter((e) => e.item === item && e.node === `${node}#${n}` && e.mark !== 'tool')
    if (!own.length) continue
    const end = n === nodeState.runs && nodeState.status === 'running' ? Date.now() : own.at(-1)!.at.getTime()
    total += end - own[0].at.getTime()
  }
  return total
}

/** The log folder of each run of a node that has one. */
function listLogFolders(runHome: string, item: string, node: string, runs: number): string[] {
  return Array.from({ length: runs }, (_, i) => buildLogFolderPath(runHome, item, node, i + 1)).filter((dir) => existsSync(dir))
}

/**
 * The growing list the run waits for you in, such as a map's tickets, when it says how to look cheaply
 * whether it changed (`list_version`): what changed in it shows only once it is read again. Null while an
 * item of it was given up: continuing the run would start that item again.
 */
export function findWaitingList({ runHome, state }: StoredRun): ForEachBlock & { list_version: string } | null {
  if (state.status !== 'waiting' || state.reason !== 'question') return null
  return readFlowNodes(runHome).find((n): n is ForEachBlock & { list_version: string } => 'for_each' in n && n.reread === true && n.list_version !== undefined
    && state.nodes[n.id]?.status === 'asking' && !Object.values(state.nodes[n.id].items ?? {}).some((item) => item.status === 'quarantined')) ?? null
}

/** The for-each the sentence is about: the one at work, else the last one that has items, else the first. */
function pickForEach(flow: TopLevelNode[], state: RunState): ForEachBlock | undefined {
  const blocks = flow.filter((n): n is ForEachBlock => 'for_each' in n)
  return blocks.find((b) => state.nodes[b.id]?.status === 'running')
    ?? blocks.findLast((b) => state.nodes[b.id]?.items !== undefined) ?? blocks[0]
}

/** The node that makes the changes for an ask of gaps, those changes, and the nodes from it to the merge approval. */
interface MadeChanges { maker: string, changes: ViewChanges, until: TopLevelNode[] }

/** Each gap's decision as it stands now, whether it needs work, and how far that work is, once the changes have begun; null before. */
function readChanges(flow: TopLevelNode[], state: RunState, runHome: string): MadeChanges | null {
  const at = flow.findIndex((n) => 'ask' in n && n.kind === 'changes')
  const approval = flow[at] as AskNode | undefined
  if (approval?.gaps === undefined || approval.retry_from === undefined) return null
  const gapsState = state.nodes[approval.gaps]
  const maker = state.nodes[approval.retry_from]
  if (gapsState?.decisions === undefined || !maker?.runs) return null
  const path = buildQuestionPath(runHome, `${RUN_ITEM}/${approval.gaps}-${gapsState.runs}`)
  if (!existsSync(path)) return null
  const { questions } = JSON.parse(readFileSync(path, 'utf8')) as { questions: { title: string, number?: number | string }[] }
  const work = new Set((JSON.parse(gapsState.work ?? '[]') as { number: number | string }[]).map((w) => String(w.number)))
  const said = readChangeProgress(runHome, maker)
  const decisions = questions.map((q, i) => {
    const decision = gapsState.decisions![i] ?? null
    const number = String(q.number ?? i + 1)
    const progress = maker.status === 'done' ? 'done' : said.get(number) ?? 'waiting'
    return { title: q.title, decision: Array.isArray(decision) ? decision.join(', ') : decision, needsWork: work.has(number), progress }
  })
  const needed = decisions.filter((d) => d.needsWork)
  return {
    maker: approval.retry_from, until: flow.slice(flow.findIndex((n) => n.id === approval.gaps) + 1, at),
    changes: { decisions, done: needed.filter((d) => d.progress === 'done').length, total: needed.length },
  }
}

/** Where the session that makes the changes says how far it is, one line each: `start <gap>` or `done <gap>`. */
const CHANGE_PROGRESS_FILE = 'changes-progress.txt'

/** How far each gap's change is, by the gap's number; what a session before this one wrote doesn't count. */
function readChangeProgress(runHome: string, maker: NodeState | undefined): Map<string, ChangeProgress> {
  const path = join(runHome, CHANGE_PROGRESS_FILE)
  if (maker?.startedAt === undefined || !existsSync(path) || statSync(path).mtimeMs < Date.parse(maker.startedAt)) return new Map()
  const said = [...readFileSync(path, 'utf8').matchAll(/^(start|done) (\S+)$/gm)]
  return new Map(said.map(([, word, number]) => [number, word === 'done' ? 'done' : 'working']))
}

/** The changes at work in words: how many are made, or which check of them (`step`) runs. */
function describeChanges({ decisions, done, total }: ViewChanges, step: ViewNode | undefined): { sentence: string, detail: string } {
  const now = decisions.find((d) => d.needsWork && d.progress === 'working')
  const time = step?.time ? ` ${step.time} so far.` : ''
  const later = 'Nothing needs you. You get a notification when they are ready to merge.'
  if (total > 0 && done === total) return { sentence: `Checking your changes${step === undefined ? '' : `: ${step.label}`}.`, detail: `All ${total} are made.${time} ${later}` }
  return { sentence: total === 0 ? 'Making your changes.' : `Making your changes: ${done} of ${total} done.`, detail: `${now === undefined ? '' : `Now: ${now.title}.`}${time} ${later}`.trim() }
}

/** The growing list the run is in, item by item; empty when it is in none. */
function listTickets(flow: TopLevelNode[], state: RunState, graphs: Map<string, ViewGraph>, questions: OpenQuestion[], takingUp: TakingUp): ViewTicket[] {
  const block = flow.find((n) => 'for_each' in n && n.reread === true && state.nodes[n.id]?.items !== undefined && state.nodes[n.id].status !== 'done')
  return (graphs.get(block?.id ?? '')?.items ?? []).map((item): ViewTicket => {
    const own = questions.filter((q) => q.item === item.id)
    const count = own.reduce((sum, q) => sum + q.questions.length, 0)
    const [ticketState, line] = ((): [ViewTicket['state'], string] => {
      switch (item.status) {
        case 'asking': return own.length ? ['ready', `Ready for you · ${count === 1 ? '1 question' : `${count} questions`}`] : ['stuck', takingUp.problem ?? 'Needs you']
        case 'running': return ['working', item.now === 'Continuing…' ? item.now : 'Working']
        case 'done': return ['done', item.decided ?? 'Done']
        case 'gaveUp': return ['gaveUp', item.now]
        case 'interrupted': return ['stopped', item.now === 'answered' ? 'Answered; goes on once the run is continued' : 'Stopped']
        case 'held': return ['waiting', item.now]
        default: return ['waiting', item.waitsFor.length ? `Waits for ${item.waitsFor.join(', ')}` : 'Not started yet']
      }
    })()
    return { id: item.id, title: item.title, state: ticketState, line, questions: own.map((q) => q.id), block: block!.id }
  })
}

export function buildRunView(repo: string, run: StoredRun, needsYou: boolean, continueFailure: string | null = null): RunView {
  const { runHome, state } = run
  const flow = readFlowNodes(runHome)
  const events = readEvents(runHome)
  const gaps = readGaps(flow, state, runHome)
  const findGap: FindGap = (path, step) => {
    const gap = gaps.find((g) => g.mismatches.some((m) => m.path === path && Number(m.step) === step))
    return gap === undefined ? null : { question: gap.question, index: gap.index, number: gap.number, title: gap.title }
  }
  const made = readChanges(flow, state, runHome)
  const { questions: unanswered, takingUp } = readQuestionProgress(run, continueFailure)
  const nodes = flow.map((node): ViewNode => {
    const nodeState = state.nodes[node.id] ?? { status: 'pending', runs: 0 }
    const items = Object.values(nodeState.items ?? {})
    const isForEach = 'for_each' in node
    return {
      id: node.id,
      label: node.label ?? node.id,
      // A for-each asks while one of its items does: once every one of them is answered, it goes on too.
      status: isForEach && nodeState.status === 'asking' && takingUp.nodes.size && !unanswered.some((q) => q.node === node.id || nodeState.items?.[q.item] !== undefined)
        ? toTakingUpStatus(takingUp) : toViewStatus(nodeState, takingUp, `${RUN_ITEM}/${node.id}`),
      description: node.description ?? null,
      items: isForEach ? { done: items.filter((i) => i.status === 'done').length, total: items.length } : null,
      output: isForEach ? null : nodeState.output ?? null,
      failure: nodeState.status === 'failed' ? nodeState.failure ?? null : null,
      runs: nodeState.runs,
      time: nodeState.runs ? formatDuration(sumRunTime(events, RUN_ITEM, node.id, nodeState)) : '',
      logs: isForEach ? [] : listLogFolders(runHome, RUN_ITEM, node.id, nodeState.runs),
      testReport: !isForEach && node.result === 'test-report' ? readTestReport(runHome, node.id, nodeState, findGap) : null,
      changes: node.id === made?.maker ? made.changes : null,
    }
  })
  const block = pickForEach(flow, state)
  const items = block === undefined ? undefined : state.nodes[block.id]?.items ?? {}
  const graphs = new Map(flow.flatMap((node): [string, ViewGraph][] => {
    const own = state.nodes[node.id]?.items
    return 'for_each' in node && own !== undefined ? [[node.id, layOutGraph(node, own, runHome, events, flow.some((n) => n.phase !== undefined), takingUp)]] : []
  }))
  const reports = readFinishedTestReports(flow, state)
  const questions = unanswered.map(addPlanGraph).map((q) => addGapMismatches(q, reports))
  // While the changes are made and checked, nothing needs you until they are ready to merge.
  const atWork = state.status !== 'running' || questions.length ? [] : made?.until.filter((n) => state.nodes[n.id]?.status === 'running') ?? []
  const described = made === null || !atWork.length ? describeRun(state, flow, items, questions, takingUp)
    : describeChanges(made.changes, nodes.find((n) => atWork.some((w) => w.id === n.id && w.label !== undefined)))
  return { type: 'run', repo, id: state.id, ...described, needsYou, nodes, ...buildPhases(flow, nodes, graphs), questions, continueProblem: takingUp.problem, tickets: listTickets(flow, state, graphs, questions, takingUp) }
}
