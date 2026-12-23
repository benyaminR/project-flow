// The phases of a run, each as a graph ready to draw: the flow's nodes from left to right, nodes that run
// together or lie on different paths side by side, and the items of a for-each as boxes of their own.
import type { TopLevelNode } from './flow.ts'
import type { ViewEdge, ViewGraph, ViewItem, ViewNode, ViewStatus } from './run-view.ts'

/** Where a top-level node's box is in its phase; what it shows is in the view's `nodes`. */
export interface ViewPlace { id: string, x: number, y: number }

/** An item of a for-each in its phase; `block` is the for-each's id. */
export type ViewPhaseItem = ViewItem & { block: string }

/** One phase of the flow, or all of a flow that names none (`name` is then empty). */
export interface ViewPhase {
  name: string, status: ViewStatus
  /** How many of its boxes are done, of those that are needed in this run. */
  done: number, total: number
  width: number, height: number
  nodes: ViewPlace[], items: ViewPhaseItem[]
  /** From one box to the next, each named by its node's id, or `<block>/<id>` for an item. */
  edges: ViewEdge[]
  /** What the graph opens centred on: the boxes of what is at work or needs you; null when nothing is. */
  focus: { x: number, y: number, width: number, height: number } | null
}

/** The size of a box, and the room between columns and between rows. */
export const BOX = { width: 182, height: 48 }
export const GAP = { x: 52, y: 12 }

/** What is at work, or needs you. */
const LOUD: ViewStatus[] = ['running', 'asking', 'gaveUp']

/** A part of a phase laid out from its own corner, with the boxes its edges come in at and go out from. */
interface Part {
  width: number, height: number
  nodes: ViewPlace[], items: ViewPhaseItem[], edges: ViewEdge[]
  entries: Port[], exits: Port[]
}

/** A box an edge starts or ends at. */
interface Port { key: string, x: number, y: number }

function placeNode(node: ViewNode, graph: ViewGraph | undefined): Part {
  if (graph === undefined || graph.items.length === 0) {
    const port = { key: node.id, x: 0, y: 0 }
    return { ...BOX, nodes: [{ id: node.id, x: 0, y: 0 }], items: [], edges: [], entries: [port], exits: [port] }
  }
  const key = (id: string): string => `${node.id}/${id}`
  const isTarget = new Set(graph.edges.map((e) => e.to))
  const isSource = new Set(graph.edges.map((e) => e.from))
  const toPort = (i: ViewItem): Port => ({ key: key(i.id), x: i.x, y: i.y })
  // In a dependency cycle nothing comes first; then every item does.
  const pick = (taken: Set<string>): Port[] => {
    const free = graph.items.filter((i) => !taken.has(i.id))
    return (free.length ? free : graph.items).map(toPort)
  }
  return {
    width: graph.width, height: graph.height, nodes: [],
    items: graph.items.map((i) => ({ ...i, block: node.id })),
    edges: graph.edges.map((e) => ({ ...e, from: key(e.from), to: key(e.to) })),
    entries: pick(isTarget), exits: pick(isSource),
  }
}

function move(part: Part, dx: number, dy: number): Part {
  const shift = <T extends { x: number, y: number }>(at: T): T => ({ ...at, x: at.x + dx, y: at.y + dy })
  return {
    ...part, nodes: part.nodes.map(shift), items: part.items.map(shift), entries: part.entries.map(shift), exits: part.exits.map(shift),
    edges: part.edges.map((e) => ({ ...e, x1: e.x1 + dx, y1: e.y1 + dy, x2: e.x2 + dx, y2: e.y2 + dy })),
  }
}

/** Every way from one part into the next: from the right edge of each last box to the left edge of each first one. */
function connect(from: Port[], to: Port[]): ViewEdge[] {
  return from.flatMap((a) => to.map((b): ViewEdge => ({
    from: a.key, to: b.key, x1: a.x + BOX.width, y1: a.y + BOX.height / 2, x2: b.x, y2: b.y + BOX.height / 2, gaveUp: false,
  })))
}

const EMPTY: Part = { width: 0, height: 0, nodes: [], items: [], edges: [], entries: [], exits: [] }

/** Parts one after the other, each centred on the tallest. */
function inRow(parts: Part[]): Part {
  const height = Math.max(0, ...parts.map((p) => p.height))
  let row = EMPTY
  for (const part of parts) {
    const placed = move(part, row.width ? row.width + GAP.x : 0, (height - part.height) / 2)
    row = {
      width: (row.width ? row.width + GAP.x : 0) + part.width, height,
      nodes: [...row.nodes, ...placed.nodes], items: [...row.items, ...placed.items],
      edges: [...row.edges, ...connect(row.exits, placed.entries), ...placed.edges],
      entries: row.width ? row.entries : placed.entries, exits: placed.exits,
    }
  }
  return row
}

/** Parts under each other, all between the same boxes before and after. */
function sideBySide(parts: Part[]): Part {
  let y = 0
  let all = EMPTY
  for (const part of parts) {
    const placed = move(part, 0, y)
    y += part.height + GAP.y * 2
    all = {
      width: Math.max(all.width, part.width), height: y - GAP.y * 2,
      nodes: [...all.nodes, ...placed.nodes], items: [...all.items, ...placed.items], edges: [...all.edges, ...placed.edges],
      entries: [...all.entries, ...placed.entries], exits: [...all.exits, ...placed.exits],
    }
  }
  return all
}

function layOutPhase(flow: TopLevelNode[], nodes: Map<string, ViewNode>, graphs: Map<string, ViewGraph>): Part {
  const place = (node: TopLevelNode): Part => placeNode(nodes.get(node.id)!, graphs.get(node.id))
  const row: Part[] = []
  for (let i = 0; i < flow.length;) {
    const { path, together } = flow[i]
    let end = i + 1
    if (path !== undefined) {
      while (flow[end]?.path !== undefined) end++
      const names = [...new Set(flow.slice(i, end).map((n) => n.path))]
      row.push(sideBySide(names.map((name) => inRow(flow.slice(i, end).filter((n) => n.path === name).map(place)))))
    } else if (together !== undefined) {
      while (flow[end]?.together === together) end++
      row.push(sideBySide(flow.slice(i, end).map(place)))
    } else row.push(place(flow[i]))
    i = end
  }
  return inRow(row)
}

function summarise(statuses: ViewStatus[]): ViewStatus {
  const loud = (['asking', 'gaveUp', 'running', 'interrupted'] as const).find((s) => statuses.includes(s))
  if (loud !== undefined) return loud
  if (statuses.every((s) => s === 'skipped')) return statuses.length ? 'skipped' : 'pending'
  return statuses.every((s) => s === 'done' || s === 'skipped') ? 'done' : 'pending'
}

/**
 * The flow's phases, in order. In a flow that names its phases, a node without a label is plumbing and
 * is left out until it fails; any other flow is one phase with all of its nodes.
 */
export function buildPhases(flow: TopLevelNode[], viewNodes: ViewNode[], graphs: Map<string, ViewGraph>): { phases: ViewPhase[], currentPhase: number } {
  const nodes = new Map(viewNodes.map((n) => [n.id, n]))
  const hasPhases = flow.some((n) => n.phase !== undefined)
  const groups: { name: string, flow: TopLevelNode[] }[] = []
  for (const node of flow) {
    if (node.phase !== undefined || !groups.length) groups.push({ name: node.phase ?? '', flow: [] })
    if (!hasPhases || node.label !== undefined || nodes.get(node.id)!.status === 'gaveUp') groups.at(-1)!.flow.push(node)
  }
  const phases = groups.filter((g) => g.flow.length).map(({ name, flow }): ViewPhase => {
    const { width, height, nodes: places, items, edges } = layOutPhase(flow, nodes, graphs)
    const boxes = [...places.map((p) => ({ ...p, status: nodes.get(p.id)!.status })), ...items]
    const loud = boxes.filter((b) => LOUD.includes(b.status))
    const [x, y] = [Math.min(...loud.map((b) => b.x)), Math.min(...loud.map((b) => b.y))]
    return {
      // A for-each that asks which item comes next says so itself: none of its items does.
      name, status: summarise([...boxes.map((b) => b.status), ...flow.map((n) => nodes.get(n.id)!.status).filter((s) => s === 'asking')]),
      done: boxes.filter((b) => b.status === 'done').length, total: boxes.filter((b) => b.status !== 'skipped').length,
      width, height, nodes: places, items, edges,
      focus: loud.length ? { x, y, width: Math.max(...loud.map((b) => b.x)) + BOX.width - x, height: Math.max(...loud.map((b) => b.y)) + BOX.height - y } : null,
    }
  })
  // Where the run is: what is at work or needs you, else the first phase that isn't over, else the last.
  const at = phases.findIndex((p) => LOUD.includes(p.status) || p.status === 'interrupted')
  const next = phases.findIndex((p) => p.status !== 'done' && p.status !== 'skipped')
  return { phases, currentPhase: at !== -1 ? at : next !== -1 ? next : Math.max(0, phases.length - 1) }
}
