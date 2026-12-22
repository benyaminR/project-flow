// The run view: one run, ready to draw. A sentence on how it is doing, its top-level nodes, and
// the items of its for-each as a laid-out dependency graph. The app draws it and holds no rules.
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { listSections, parseFlow, type ForEachBlock, type TopLevelNode } from './flow.ts'
import { listOpenQuestions, type StoredRun } from './orchestrator.ts'
import { buildLogFolderPath, parseEvent, RUN_ITEM, type ItemState, type NodeState, type ParsedRunEvent, type RunState } from './store.ts'
import { formatDuration } from './views.ts'

/** How a node or item looks: done is quiet, running is blue, and only what needs you is orange. */
export type ViewStatus = 'done' | 'running' | 'asking' | 'pending' | 'skipped' | 'interrupted' | 'gaveUp' | 'held'

/**
 * One top-level node: a node of the strip, and a box of the chain when the flow has no for-each.
 * A for-each counts its items; any other node keeps what came out of it.
 */
export interface ViewNode {
  id: string, label: string, status: ViewStatus, items: { done: number, total: number } | null
  output: string | null, runs: number, time: string, logs: string[]
}

/** One node of an item, in its panel: how often and how long it ran, and the log folder of each run. */
export interface ViewItemNode { id: string, label: string, status: ViewStatus, runs: number, time: string, logs: string[] }

/**
 * One item: a named box of the graph, placed by the helper. `now` is all the box says: the node a
 * running item is at, or where it gave up. Its panel shows the rest.
 */
export interface ViewItem {
  id: string, title: string, status: ViewStatus, now: string, x: number, y: number
  nodes: ViewItemNode[]
  /** The titles of the items it waits for, and of the items that come after it. */
  waitsFor: string[], then: string[]
  /** The item and its neighbours, which stay clear while the rest of the graph fades. */
  near: string[]
}

/** A line from an item to one that depends on it, from the right edge of one box to the left edge of the other. */
export interface ViewEdge { from: string, to: string, x1: number, y1: number, x2: number, y2: number, gaveUp: boolean }

/** The items of a for-each as a dependency graph, left to right. */
export interface ViewGraph {
  width: number, height: number, items: ViewItem[], edges: ViewEdge[]
  /** What the graph opens centred on: the boxes of what is running or has given up; null when nothing is. */
  focus: { x: number, y: number, width: number, height: number } | null
}

/** An open question, as the ask node wrote it to the run home: the app shows it and sends back its answer by `id`. */
export interface ViewQuestion {
  id: string, item: string, node: string, label: string
  /** A yes or no question about the work: a No needs a comment, and sends all of the work back. */
  isApproval: boolean
  questions: Record<string, unknown>[]
}

/** The run's open questions, read from its run home; one that isn't written yet is left out. */
export function readOpenQuestions(runHome: string, state: RunState): ViewQuestion[] {
  return listOpenQuestions(state).flatMap((id) => {
    const path = join(runHome, 'questions', `${id}.json`)
    if (!existsSync(path)) return []
    const { item, node, label, isApproval, questions } = JSON.parse(readFileSync(path, 'utf8')) as ViewQuestion
    return [{ id, item, node, label, isApproval, questions }]
  })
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
  /** Null for a flow without a for-each, which is drawn as a chain of its nodes. */
  graph: ViewGraph | null
  /** The questions the run asks you and that you haven't answered yet. */
  questions: ViewQuestion[]
}

/** The size of a box, and the room between columns and between rows. */
const BOX = { width: 182, height: 48 }
const GAP = { x: 52, y: 12 }

/** The flow the run started with, from its flow snapshot. */
function readFlowNodes(runHome: string): TopLevelNode[] {
  const path = join(runHome, 'flow.yaml')
  if (!existsSync(path)) return []
  const loaded = parseFlow(readFileSync(path, 'utf8'), path, { isPromptFileRead: false })
  return loaded.ok ? loaded.flow.nodes : []
}

function toViewStatus(node: NodeState): ViewStatus {
  return node.status === 'failed' ? 'gaveUp' : node.status
}

const titleOf = (id: string, items: Record<string, ItemState>): string => {
  const title = items[id]?.fields.title
  return typeof title === 'string' && title ? title : id
}

function describeRun(state: RunState, flow: TopLevelNode[], items: Record<string, ItemState> | undefined, questions: ViewQuestion[]): { sentence: string, detail: string } {
  const all = Object.entries(items ?? {})
  const done = all.filter(([, i]) => i.status === 'done').length
  const held = all.filter(([id]) => isHeldBack(id, items!)).length
  const gaveUp = all.filter(([id, i]) => i.status === 'quarantined' && !isHeldBack(id, items!)).map(([id]) => id)
  const doneOfAll = `${done} of ${all.length} done.`
  const label = (id: string): string => flow.find((n) => n.id === id)?.label ?? id
  if (state.status === 'finished') {
    return { sentence: 'Finished.', detail: all.length ? `All ${all.length} items are done. Nothing needs you.` : 'Nothing needs you.' }
  }
  // An open question needs you, also while the rest of the run is still working.
  if (questions.length && (state.status === 'waiting' || state.status === 'running')) {
    const asked = `Needs you: ${questions.length === 1 ? 'a question' : `${questions.length} questions`}, ${questions.map((q) => q.label).join(', ')}.`
    return { sentence: asked, detail: state.status === 'running' ? 'The rest keeps going.' : 'Nothing else can run until you answer.' }
  }
  if (state.status === 'waiting') {
    if (gaveUp.length) {
      const heldBack = held === 0 ? '' : ` ${held} more ${held === 1 ? 'is' : 'are'} held back by ${gaveUp.length === 1 ? 'it' : 'them'}.`
      const names = gaveUp.map((id) => titleOf(id, items!)).join(', ')
      return { sentence: `Needs you: ${names} gave up.`, detail: `${doneOfAll}${heldBack} Nothing else can run.` }
    }
    const failed = Object.entries(state.nodes).filter(([, n]) => n.status === 'failed' && n.items === undefined).map(([id]) => label(id))
    return { sentence: `Needs you: ${failed.join(', ') || 'the run is waiting'}${failed.length ? ' failed' : ''}.`, detail: 'Nothing else can run.' }
  }
  if (state.status === 'stopped') {
    if (state.reason === 'crashed') return { sentence: 'Needs you: the run stopped unexpectedly.', detail: 'Continue it to go on from where it stopped.' }
    // The reset time is said once, under the runs, not again here.
    if (state.reason === 'usage-limit') return { sentence: 'Stopped at the usage limit.', detail: 'Nothing needs you.' }
    return { sentence: 'Stopped by you.', detail: 'Nothing needs you.' }
  }
  const running = flow.find((n) => !('for_each' in n) && state.nodes[n.id]?.status === 'running')
  if (running !== undefined || items === undefined) {
    return { sentence: running ? `Working on ${label(running.id)}.` : 'Working.', detail: all.length && done === all.length ? `All ${all.length} items are done. Nothing needs you.` : 'Nothing needs you.' }
  }
  if (gaveUp.length) {
    return { sentence: `${gaveUp.map((id) => titleOf(id, items)).join(', ')} gave up. The rest keeps going.`, detail: `${doneOfAll} It will need you once the run waits.` }
  }
  const inProgress = all.filter(([, i]) => i.status === 'running').length
  return { sentence: `${inProgress} ${inProgress === 1 ? 'item' : 'items'} in progress.`, detail: `${doneOfAll} Nothing needs you.` }
}

function toItemStatus(id: string, items: Record<string, ItemState>): ViewStatus {
  const item = items[id]
  if (isHeldBack(id, items)) return 'held'
  if (item.status === 'quarantined') return 'gaveUp'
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
function layOutGraph(block: ForEachBlock, items: Record<string, ItemState>, runHome: string, events: ParsedRunEvent[]): ViewGraph {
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
    const status = toItemStatus(id, items)
    const nodes = listSections(block.nodes).map(({ node }): ViewItemNode => {
      const nodeState = item.nodes[node.id] ?? { status: 'pending', runs: 0 }
      return {
        id: node.id, label: node.label ?? node.id, status: toViewStatus(nodeState), runs: nodeState.runs,
        time: nodeState.runs ? formatDuration(sumRunTime(events, id, node.id, nodeState)) : '',
        logs: listLogFolders(runHome, id, node.id, nodeState.runs),
      }
    })
    const next = ids.filter((other) => items[other].dependsOn.includes(id))
    const waitsFor = item.dependsOn.filter((d) => items[d] !== undefined && items[d].status !== 'done')
    const current = nodes.find((n) => item.nodes[n.id]?.status === 'running' || item.nodes[n.id]?.status === 'interrupted')
    const failed = nodes.find((n) => n.status === 'gaveUp')
    const now = status === 'running' ? current?.label ?? ''
      : status === 'gaveUp' ? (failed ? `gave up at ${failed.label}` : 'gave up')
      : status === 'held' ? `held back by ${waitsFor.map((d) => titleOf(d, items)).join(', ')}`
      : ''
    return {
      id, title: titleOf(id, items), status, now, ...at.get(id)!, nodes,
      waitsFor: waitsFor.map((d) => titleOf(d, items)), then: next.map((n) => titleOf(n, items)),
      near: [id, ...item.dependsOn.filter((d) => items[d] !== undefined), ...next],
    }
  })
  const edges = ids.flatMap((id) => items[id].dependsOn.filter((d) => at.has(d)).map((d): ViewEdge => ({
    from: d, to: id,
    x1: at.get(d)!.x + BOX.width, y1: at.get(d)!.y + BOX.height / 2,
    x2: at.get(id)!.x, y2: at.get(id)!.y + BOX.height / 2,
    gaveUp: toItemStatus(d, items) === 'gaveUp',
  })))
  const loud = viewItems.filter((i) => i.status === 'running' || i.status === 'gaveUp')
  const focus = loud.length === 0 ? null : (() => {
    const [x, y] = [Math.min(...loud.map((i) => i.x)), Math.min(...loud.map((i) => i.y))]
    return { x, y, width: Math.max(...loud.map((i) => i.x)) + BOX.width - x, height: Math.max(...loud.map((i) => i.y)) + BOX.height - y }
  })()
  return { width: Math.max(0, columns.length * (BOX.width + GAP.x) - GAP.x), height, items: viewItems, edges, focus }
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

/** The for-each the graph shows: the one at work, else the last one that has items, else the first. */
function pickForEach(flow: TopLevelNode[], state: RunState): ForEachBlock | undefined {
  const blocks = flow.filter((n): n is ForEachBlock => 'for_each' in n)
  return blocks.find((b) => state.nodes[b.id]?.status === 'running')
    ?? blocks.findLast((b) => state.nodes[b.id]?.items !== undefined) ?? blocks[0]
}

export function buildRunView(repo: string, { runHome, state }: StoredRun, needsYou: boolean): RunView {
  const flow = readFlowNodes(runHome)
  const events = readEvents(runHome)
  const nodes = flow.map((node): ViewNode => {
    const nodeState = state.nodes[node.id] ?? { status: 'pending', runs: 0 }
    const items = Object.values(nodeState.items ?? {})
    const isForEach = 'for_each' in node
    return {
      id: node.id,
      label: node.label ?? node.id,
      status: toViewStatus(nodeState),
      items: isForEach ? { done: items.filter((i) => i.status === 'done').length, total: items.length } : null,
      output: isForEach ? null : nodeState.output ?? null,
      runs: nodeState.runs,
      time: nodeState.runs ? formatDuration(sumRunTime(events, RUN_ITEM, node.id, nodeState)) : '',
      logs: isForEach ? [] : listLogFolders(runHome, RUN_ITEM, node.id, nodeState.runs),
    }
  })
  const block = pickForEach(flow, state)
  const items = block === undefined ? undefined : state.nodes[block.id]?.items ?? {}
  const graph = items === undefined ? null : layOutGraph(block!, items, runHome, events)
  const questions = readOpenQuestions(runHome, state)
  return { type: 'run', repo, id: state.id, ...describeRun(state, flow, items, questions), needsYou, nodes, graph, questions }
}
