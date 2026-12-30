// The time view: how long a run took, ready to draw. In all, then phase by phase, node by node, and down to
// the timed steps of each node. The app draws it and holds no rules.
import { listSections, type FlowNode, type TopLevelNode } from './flow.ts'
import type { StoredRun } from './orchestrator.ts'
import { measureClock, measureRun, readEvents, sumLengths, type NodeRun, type Segment, type Span } from './run-times.ts'
import { readFlowNodes, titleOf } from './run-view.ts'
import { RUN_ITEM, type RunState } from './store.ts'
import { listTimedSteps, type TimedStep } from './time-steps.ts'

/** What a line's time went to, for its colour: AI sessions, a gate's checks, the tester, a script, or waiting for you or its turn. */
export type TimeKind = 'agent' | 'checks' | 'test' | 'script' | 'you' | 'turn'

/** What the lines under a phase are first: its nodes, or its items. */
export type Grouping = 'node' | 'item'

/** One line of the list: a phase, a node, an item, one run of a node or a timed step. Clicking it shows its `children`. */
export interface TimeLine {
  /** Names the line among all lines of its list, also while the times grow. */
  key: string
  label: string
  kind: TimeKind
  /** Its work time in words, empty where there is none; `share` is that time beside the longest line next to it, 0 to 1. */
  time: string, share: number
  /** How long it waited for you, in words; empty where it didn't. */
  waiting: string
  /** How often the node ran, on the line of a node; 1 on any other. */
  runs: number
  /** How often a timed step ran in one run of its node; 1 on any other line. */
  count: number
  hasFailed: boolean
  isRunning: boolean
  /** What to know about the lines under it. */
  note: string | null
  children: TimeLine[]
}

/** One of the few numbers beside the total, such as the slowest node; clicking it opens the lines `opens` names in the list of `grouping`. */
export interface TimeHighlight { title: string, label: string, time: string, grouping: Grouping, opens: string[] }

export interface TimeView {
  type: 'time'
  repo: string
  id: string
  /** Whether the run is running, so that its times still grow. */
  isLive: boolean
  /** The run's work time, and beside it how long it waited for you, was not running, and took from start to end. */
  work: string, waiting: string, off: string, total: string
  highlights: TimeHighlight[]
  /** The breakdown with a phase's nodes, or its items, first; a flow without phases has their lines at the top. */
  byNode: TimeLine[]
  /** Null for a run without items. */
  byItem: TimeLine[] | null
}

/** One run of a node with what the flow says about it; `place` tells apart nodes with the same id in two lists. */
interface TimedRun extends NodeRun { phase: string, block: string, place: string, label: string | null, kind: TimeKind, title: string | null, steps: TimedStep[] }

/** A line before its time is set beside those of the lines next to it. */
interface Draft { line: Omit<TimeLine, 'share'>, ms: number }

/** Shorter times than this say nothing: their lines are left out. */
const SHORTEST_LINE_MS = 1000

const PLUMBING = 'Small steps in between'

const listSegments = (runs: NodeRun[], kind: Segment['kind']): Segment[] => runs.flatMap((r) => r.segments.filter((s) => s.kind === kind))

/** How long only the user was waited for: not while something else worked. */
function measureWaiting(runs: NodeRun[], waits: Span[] = []): number {
  const work = listSegments(runs, 'work')
  return measureClock([...work, ...listSegments(runs, 'you'), ...waits]) - measureClock(work)
}

/** `45 s`, `7 min 05 s`, `28 min`, `3 h 19 min`: a time said in words, with seconds only where they matter. */
export function sayDuration(ms: number): string {
  const s = Math.round(ms / 1000)
  if (s < 60) return `${s} s`
  if (s < 600 && s % 60) return `${Math.floor(s / 60)} min ${String(s % 60).padStart(2, '0')} s`
  const m = Math.round(s / 60)
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')} min`
}

/** Whether it works right now, and doesn't wait for you. */
const isAtWork = (run: NodeRun): boolean => run.isOpen && run.segments.at(-1)?.kind !== 'you'

const sayTime = (ms: number): string => ms < SHORTEST_LINE_MS ? '' : sayDuration(ms)

const measureWork = (runs: NodeRun[]): number => sumLengths(listSegments(runs, 'work'))

const measureOwnWaiting = (runs: NodeRun[]): number => sumLengths(listSegments(runs, 'you'))

function toKind(node: FlowNode): TimeKind {
  return 'agent' in node ? 'agent' : 'gate' in node ? 'checks' : 'test' in node ? 'test' : 'ask' in node ? 'you' : 'script'
}

/** Groups in the order their first member comes. */
function groupBy<T>(list: T[], keyOf: (entry: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>()
  for (const entry of list) groups.set(keyOf(entry), [...groups.get(keyOf(entry)) ?? [], entry])
  return groups
}

/** The kind most of the work of these runs was. */
function pickKind(runs: TimedRun[]): TimeKind {
  const kinds = [...groupBy(runs, (r) => r.kind)].map(([, own]) => ({ kind: own[0].kind, ms: measureWork(own) }))
  return kinds.reduce((most, k) => k.ms > most.ms ? k : most).kind
}

const sortLongestFirst = (drafts: Draft[]): Draft[] => [...drafts].sort((a, b) => b.ms - a.ms)

/** Sets each line's time beside the longest of them. */
function finish(drafts: Draft[]): TimeLine[] {
  const longest = Math.max(1, ...drafts.map((d) => d.ms))
  return drafts.map(({ line, ms }) => ({ ...line, share: ms / longest }))
}

function draft(key: string, label: string, runs: TimedRun[], children: TimeLine[], rest: Partial<Draft['line']> = {}): Draft {
  const ms = measureWork(runs)
  return {
    ms, line: {
      key, label, kind: pickKind(runs), time: sayTime(ms), waiting: sayTime(measureOwnWaiting(runs)), runs: 1, count: 1,
      hasFailed: runs.length === 1 && runs[0].hasFailed, isRunning: runs.some(isAtWork), note: null, children, ...rest,
    },
  }
}

/** The lines of these groups of runs, without those that took hardly any time. */
function listGroups(groups: Map<string, TimedRun[]>, build: (id: string, runs: TimedRun[]) => Draft): Draft[] {
  return [...groups].filter(([, runs]) => runs.some((r) => r.isOpen) || measureWork(runs) + measureOwnWaiting(runs) >= SHORTEST_LINE_MS)
    .map(([id, runs]) => build(id, runs))
}

/** A node's line, for one item or for the run itself: under it its runs, if it ran several times. */
function buildNodeLine(key: string, label: string, runs: TimedRun[]): Draft {
  if (runs.length === 1) return buildRunLine(key, label, runs[0])
  return draft(key, label, runs, finish(runs.map((r) => buildRunLine(`${key}|#${r.n}`, `Run ${r.n}`, r))), { runs: runs.length })
}

/** One run of a node, with its timed steps under it. */
function buildRunLine(key: string, label: string, run: TimedRun): Draft {
  const steps = run.steps.filter((s) => s.isRunning || s.ms >= SHORTEST_LINE_MS)
  const lines = steps.map(({ label, kind, ms, count, hasFailed, isRunning }): Draft => ({
    ms, line: { key: `${key}|${label}`, label, kind, time: sayTime(ms), waiting: '', runs: 1, count, hasFailed, isRunning, note: null, children: [] },
  }))
  const worked = steps.filter((s) => s.kind !== 'turn').reduce((sum, s) => sum + s.ms, 0)
  const note = steps.some((s) => s.kind === 'agent') ? 'What a session did is worked out from its commands, so these are close, not exact.' : saySideBySide(worked, measureWork([run]))
  return draft(key, label, [run], finish(sortLongestFirst(lines)), { note })
}

/** Said where the parts of a line add up to more than its time; a second more or less is only rounding. */
const saySideBySide = (partsMs: number, ms: number): string | null => partsMs <= ms * 1.05 + 1000 ? null
  : `Some of this ran side by side, so the parts add up to more than the ${sayDuration(ms)} on the clock.`

/** The lines under a phase: its nodes, each with the items it ran for, or its items, each with its nodes. */
function listPhaseLines(phase: string, runs: TimedRun[], grouping: Grouping): TimeLine[] {
  const named = runs.filter((r) => r.label !== null)
  const byNode = (own: TimedRun[]): Map<string, TimedRun[]> => groupBy(own, (r) => r.place)
  const byItem = (own: TimedRun[]): Map<string, TimedRun[]> => groupBy(own, (r) => `${r.block}/${r.item}`)
  const ofItems = named.filter((r) => r.title !== null)
  const drafts = listGroups(byNode(named.filter((r) => r.title === null)), (node, own) => buildNodeLine(`${phase}|${node}`, own[0].label!, own))
  if (grouping === 'node') {
    drafts.push(...listGroups(byNode(ofItems), (node, own) => {
      const key = `${phase}|${node}`
      const items = listGroups(byItem(own), (item, its) => buildNodeLine(`${key}|${item}`, its[0].title!, its))
      return draft(key, own[0].label!, own, finish(sortLongestFirst(items)), { runs: own.length })
    }))
  } else {
    drafts.push(...listGroups(byItem(ofItems), (item, own) => {
      const key = `${phase}|${item}`
      const nodes = listGroups(byNode(own), (node, its) => buildNodeLine(`${key}|${node}`, its[0].label!, its))
      return draft(key, own[0].title!, own, finish(sortLongestFirst(nodes)))
    }))
  }
  const plumbing = runs.filter((r) => r.label === null)
  const small = measureWork(plumbing) >= SHORTEST_LINE_MS ? [draft(`${phase}|`, PLUMBING, plumbing, [], { hasFailed: false })] : []
  return finish([...sortLongestFirst(drafts), ...small])
}

/** A phase's line, its time on the clock: what ran side by side in it counts once. */
function buildPhaseLine(phase: string, runs: TimedRun[], grouping: Grouping): Draft {
  const ms = measureClock(listSegments(runs, 'work'))
  return {
    ms, line: {
      key: phase, label: phase, kind: runs.length ? pickKind(runs) : 'script', time: sayTime(ms), waiting: sayTime(measureWaiting(runs)), runs: 1, count: 1,
      hasFailed: false, isRunning: runs.some(isAtWork),
      note: saySideBySide(measureWork(runs), ms),
      children: listPhaseLines(phase, runs, grouping),
    },
  }
}

/** Each run of a node the flow names, with its phase, its label and the title of its item. */
function describeRuns(flow: TopLevelNode[], state: RunState, nodeRuns: NodeRun[], runHome: string): TimedRun[] {
  const hasPhases = flow.some((n) => n.phase !== undefined)
  let phase = ''
  return flow.flatMap((top): TimedRun[] => {
    phase = top.phase ?? phase
    // As on the graph: a flow with phases names only the nodes that have a label.
    const describe = (r: NodeRun, node: FlowNode, block: string, title: string | null): TimedRun =>
      ({ ...r, phase, block, place: `${block}/${node.id}`, label: node.label ?? (hasPhases ? null : node.id), kind: toKind(node), title, steps: listTimedSteps(r, runHome, 'test' in node) })
    if (!('for_each' in top)) return nodeRuns.filter((r) => r.item === RUN_ITEM && r.node === top.id).map((r) => describe(r, top, '', null))
    const items = state.nodes[top.id]?.items ?? {}
    const nodes = new Map(listSections(top.nodes).map(({ node }) => [node.id, node]))
    return nodeRuns.filter((r) => items[r.item] !== undefined && nodes.has(r.node)).map((r) => describe(r, nodes.get(r.node)!, top.id, titleOf(r.item, items)))
  })
}

const longest = <T>(entries: T[], measure: (entry: T) => number): T | undefined =>
  entries.reduce<T | undefined>((most, e) => measure(e) >= SHORTEST_LINE_MS && (most === undefined || measure(e) > measure(most)) ? e : most, undefined)

/** The slowest node, item and recorded step, and all of the testing; those the run has. The keys are those of the lines. */
function listHighlights(runs: TimedRun[]): TimeHighlight[] {
  const named = runs.filter((r) => r.label !== null)
  const nodeKey = (r: TimedRun): string => `${r.phase}|${r.place}`
  const itemKey = (r: TimedRun): string => `${r.phase}|${r.block}/${r.item}`
  const groups = (own: TimedRun[], keyOf: (r: TimedRun) => string): TimedRun[][] => [...groupBy(own, keyOf).values()]
  const node = longest(groups(named, nodeKey), measureWork)
  const item = longest(groups(named.filter((r) => r.title !== null), itemKey), measureWork)
  // What an AI session did is only close, and adds up over all of it: no single step.
  const step = longest(named.flatMap((run) => run.steps.filter((s) => s.kind === 'checks' || s.kind === 'test').map((s) => ({ ...s, run }))), (s) => s.ms)
  const tests = groups(named.filter((r) => r.kind === 'test' && measureWork([r]) >= SHORTEST_LINE_MS), nodeKey)
  const listStepLines = (run: TimedRun): string[] => {
    const line = run.title === null ? nodeKey(run) : `${itemKey(run)}|${run.place}`
    const isOnlyRun = named.filter((r) => nodeKey(r) === nodeKey(run) && r.item === run.item).length === 1
    return [run.phase, ...run.title === null ? [] : [itemKey(run)], line, ...isOnlyRun ? [] : [`${line}|#${run.n}`]]
  }
  return [
    ...node === undefined ? [] : [{ title: 'Slowest node', label: node[0].label!, time: sayTime(measureWork(node)), grouping: 'node' as const, opens: [node[0].phase, nodeKey(node[0])] }],
    ...item === undefined ? [] : [{ title: 'Longest item', label: item[0].title!, time: sayTime(measureWork(item)), grouping: 'item' as const, opens: [item[0].phase, itemKey(item[0])] }],
    ...step === undefined ? [] : [{
      title: 'Longest single step', label: step.run.title === null ? step.label : `${step.label}, in ${step.run.title}`, time: sayTime(step.ms),
      grouping: step.run.title === null ? 'node' as const : 'item' as const, opens: listStepLines(step.run),
    }],
    ...!tests.length ? [] : [{
      title: 'Testing in the app', label: [...new Set(tests.map(([r]) => r.phase || r.label!))].join(' and '), time: sayTime(measureWork(tests.flat())),
      grouping: 'node' as const, opens: tests.flatMap(([r]) => [r.phase, nodeKey(r)]),
    }],
  ].map((h) => ({ ...h, opens: [...new Set(h.opens)].filter((key) => key !== '') }))
}

export function buildTimeView(repo: string, { runHome, state }: StoredRun, now = Date.now()): TimeView {
  const { whole, off, waits, nodeRuns } = measureRun(readEvents(runHome), state, now)
  const flow = readFlowNodes(runHome)
  const runs = describeRuns(flow, state, nodeRuns, runHome)
  const phases = flow.map((n) => n.phase).filter((p) => p !== undefined)
  const list = (grouping: Grouping): TimeLine[] => phases.length
    ? finish(phases.map((phase) => buildPhaseLine(phase, runs.filter((r) => r.phase === phase), grouping)))
    : listPhaseLines('', runs, grouping)
  return {
    type: 'time', repo, id: state.id, isLive: state.status === 'running',
    work: sayDuration(measureClock(listSegments(runs, 'work'))),
    waiting: sayDuration(measureWaiting(runs, waits)),
    off: sayDuration(sumLengths(off)),
    total: sayDuration(sumLengths([whole])),
    highlights: listHighlights(runs),
    byNode: list('node'),
    byItem: runs.some((r) => r.title !== null) ? list('item') : null,
  }
}
