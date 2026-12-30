// The times of a run, read back from its event log: when each run of a node worked, waited for the user or
// waited for its turn, and when the run itself was not running. The run view and the time view both count with them.
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseEvent, RUN_ITEM, type NodeState, type ParsedRunEvent, type RunState } from './store.ts'

/** A stretch of time, in milliseconds since 1970. */
export interface Span { from: number, to: number }

/** What a node did for a while: `work`, waiting for `you`, or for its `turn`, such as at a lock another item holds. */
export interface Segment extends Span { kind: 'work' | 'you' | 'turn' }

/** One run of a node: what the log says of it, and how its time went. */
export interface NodeRun {
  item: string, node: string, n: number
  /** Its events, the tool calls of its sessions among them. */
  events: ParsedRunEvent[]
  segments: Segment[]
  /** Whether it still goes on, at work or waiting. */
  isOpen: boolean
  hasFailed: boolean
}

export interface RunTimes {
  /** From the run's first event until now, or until it finished. */
  whole: Span
  /** When the run was not running: from a stop, or from the last sign of a run that died, until it was continued. */
  off: Span[]
  /** When the whole run waited for the user. */
  waits: Span[]
  nodeRuns: NodeRun[]
}

export function readEvents(runHome: string): ParsedRunEvent[] {
  const path = join(runHome, 'events.log')
  if (!existsSync(path)) return []
  return readFileSync(path, 'utf8').split('\n').map(parseEvent).filter((e) => e !== null)
}

export const lengthOf = (span: Span): number => span.to - span.from

export const sumLengths = (spans: Span[]): number => spans.reduce((sum, s) => sum + lengthOf(s), 0)

/** The time these stretches cover on the clock: what overlaps counts once. */
export function measureClock(spans: Span[]): number {
  let covered = 0
  let end = -Infinity
  for (const { from, to } of [...spans].sort((a, b) => a.from - b.from)) {
    if (to <= end) continue
    covered += to - Math.max(from, end)
    end = to
  }
  return covered
}

/** What is left of a stretch without those in `gaps`, which are in order and don't overlap. */
function cutOut<T extends Span>(span: T, gaps: Span[]): T[] {
  const left: T[] = []
  let from = span.from
  for (const gap of gaps) {
    if (gap.to <= from || gap.from >= span.to) continue
    if (gap.from > from) left.push({ ...span, from, to: gap.from })
    from = gap.to
  }
  if (from < span.to) left.push({ ...span, from })
  return left
}

export function findNodeState(state: RunState, item: string, node: string): NodeState | undefined {
  if (item === RUN_ITEM) return state.nodes[node]
  return Object.values(state.nodes).map((block) => block.items?.[item]?.nodes[node]).find((n) => n !== undefined)
}

/** What a node does from this event on. Most of its `wait` events tell of a hitch in its work, such as a try that failed. */
function toSegmentKind({ mark, text }: ParsedRunEvent): Segment['kind'] {
  if (mark !== 'wait') return 'work'
  return text.startsWith('asking') ? 'you' : text.startsWith('waiting for lock ') || text.includes(' is testing on this Mac') ? 'turn' : 'work'
}

export function measureRun(events: ParsedRunEvent[], state: RunState, now = Date.now()): RunTimes {
  if (!events.length) return { whole: { from: now, to: now }, off: [], waits: [], nodeRuns: [] }
  const last = events.at(-1)!.at.getTime()
  const end = state.status === 'finished' ? last : Math.max(now, last)
  const off: Span[] = []
  const waits: Span[] = []
  // A run that waits said so last; one that was stopped, or died, stands still since its last event.
  const standStill = (since: ParsedRunEvent, to: number): void => {
    const gap = { from: since.at.getTime(), to }
    if (gap.to > gap.from) (since.item === RUN_ITEM && since.node === '-' && since.mark === 'wait' ? waits : off).push(gap)
  }
  events.forEach((e, k) => {
    if (k > 0 && e.item === RUN_ITEM && e.node === '-' && e.mark === 'start' && e.text.includes(' resumed on ')) standStill(events[k - 1], e.at.getTime())
  })
  if (state.status === 'waiting' || state.status === 'stopped') standStill(events.at(-1)!, end)

  const byRun = new Map<string, ParsedRunEvent[]>()
  for (const e of events) {
    if (e.node === '-') continue
    const key = `${e.item} ${e.node}`
    const own = byRun.get(key)
    if (own === undefined) byRun.set(key, [e])
    else own.push(e)
  }
  const nodeRuns = [...byRun.values()].flatMap((all): NodeRun[] => {
    const told = all.filter((e) => e.mark !== 'tool')
    if (!told.length || told.every((e) => e.mark === 'skip')) return []
    const [, node, n] = /^(.+)#(\d+)$/.exec(all[0].node) ?? [null, all[0].node, '1']
    const { item } = all[0]
    const nodeState = findNodeState(state, item, node)
    const isOpen = (state.status === 'running' || state.status === 'waiting') && nodeState?.runs === Number(n) && (nodeState.status === 'running' || nodeState.status === 'asking')
    const to = isOpen ? end : all.at(-1)!.at.getTime()
    const segments: Segment[] = []
    told.forEach((e, k) => {
      const kind = toSegmentKind(e)
      const from = e.at.getTime()
      const until = told[k + 1]?.at.getTime() ?? to
      const before = segments.at(-1)
      if (before?.kind === kind) before.to = until
      else segments.push({ kind, from, to: until })
    })
    return [{
      item, node, n: Number(n), events: all, isOpen, hasFailed: !isOpen && told.at(-1)!.mark === 'fail',
      segments: segments.flatMap((s) => cutOut(s, off)).filter((s) => s.to > s.from),
    }]
  })
  return { whole: { from: events[0].at.getTime(), to: end }, off, waits, nodeRuns }
}
