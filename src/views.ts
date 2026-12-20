// Terminal views: the item × node grid of `status` and the live `start`, the plain exit summary printed when `start` ends, the `runs` table and `logs` lines on a TTY.
import { parse as parseYaml } from 'yaml'
import { NAMES } from './names.ts'
import { logFolder, RUN_ITEM, type ItemState, type LoggedEvent, type Mark, type NodeState, type RunState } from './store.ts'

/**
 * One exit code per outcome. A run still `running` when `start` exits has crashed, and so has
 * one `stopped` for any reason other than the user or a usage limit.
 */
export const EXIT_CODES = { finished: 0, crashed: 1, refused: 2, waiting: 4, 'usage-limit': 75, stopped: 130 } as const

export function exitCode(state: Pick<RunState, 'status' | 'reason'>): number {
  if (state.status === 'stopped') {
    return state.reason === 'user' ? EXIT_CODES.stopped
      : state.reason === 'usage-limit' ? EXIT_CODES['usage-limit']
      : EXIT_CODES.crashed
  }
  return state.status === 'running' ? EXIT_CODES.crashed : EXIT_CODES[state.status]
}

export function exitSummary(state: RunState, runHome: string, elapsedMs: number): string[] {
  const code = exitCode(state)
  const lines = ['━'.repeat(72)]
  if (state.status === 'finished') {
    lines.push(`finished  ${state.id} in ${formatDuration(elapsedMs)}   exit ${code}`)
  } else if (state.status === 'stopped' && state.reason === 'usage-limit') {
    const resets = state.resetsAt ? `resets ${new Date(state.resetsAt).toLocaleString()}` : 'reset time unknown'
    lines.push(`stopped · ${state.reason}  ${state.id} · ${resets}   exit ${code}`)
    lines.push(`  next     after the reset, ${NAMES.cli} resume ${state.id}`)
  } else if (state.status === 'stopped') {
    lines.push(`stopped · ${state.reason}  ${state.id} after ${formatDuration(elapsedMs)}   exit ${code}`)
    for (const [id, node] of Object.entries(state.nodes)) if (node.status === 'interrupted') lines.push(`  ■ ${id} interrupted`)
    lines.push(`  next     ${NAMES.cli} resume ${state.id}`)
  } else {
    const quarantined = Object.values(state.nodes).flatMap((node) => Object.entries(node.items ?? {}))
      .filter(([, item]) => item.status === 'quarantined')
    const why = quarantined.length ? 'items are quarantined' : 'a top-level node failed'
    lines.push(`${state.status} · ${state.reason}  ${state.id} · ${why}   exit ${code}`)
    for (const [id, item] of quarantined) {
      lines.push(`  ✗ ${id} · ${item.reason}`)
      for (const [i, line] of (item.failure?.split('\n') ?? []).entries()) {
        lines.push(`      ${i === 0 ? 'last failure' : '            '}  ${line}`)
      }
      // An item that never started has no worktree or branch to keep.
      if (item.startSha !== undefined) lines.push(`      worktree      ${item.worktree} (kept) · branch ${item.branch}`)
      const failed = Object.entries(item.nodes).find(([, node]) => node.status === 'failed')
      if (failed) lines.push(`      logs          ${logFolder(runHome, id, failed[0], failed[1].runs)}/`)
    }
    for (const [id, node] of Object.entries(state.nodes)) {
      if (node.status !== 'failed' || node.items) continue
      lines.push(`  ✗ ${id} failed`)
      for (const [i, line] of (node.failure ?? '').split('\n').entries()) {
        lines.push(`      ${i === 0 ? 'last failure' : '            '}  ${line}`)
      }
      lines.push(`      logs          ${logFolder(runHome, RUN_ITEM, id, node.runs)}/`)
    }
    const where = quarantined.length ? 'the quarantined worktrees' : state.worktree
    lines.push(`  next     fix it in ${where}, then ${NAMES.cli} resume ${state.id}`)
  }
  lines.push(`  logs     ${runHome}/   (${NAMES.cli} logs ${state.id})`)
  return lines
}

export function formatDuration(ms: number): string {
  const s = Math.round(ms / 1000)
  if (s < 60) return `${s}s`
  const m = Math.floor(s / 60)
  if (m < 60) return `${m}m${String(s % 60).padStart(2, '0')}s`
  return `${Math.floor(m / 60)}h${String(m % 60).padStart(2, '0')}m`
}

/** `runs`: one row per run, `run-id  status·reason  items done/total  started  elapsed`, and the next command for a waiting run. */
export function runsTable(runs: { state: RunState, elapsedMs: number }[]): string[] {
  const rows = runs.map(({ state, elapsedMs }) => {
    const items = Object.values(state.nodes).flatMap((node) => Object.values(node.items ?? {}))
    return [
      state.id,
      `${state.status}${state.reason ? `·${state.reason}` : ''}`,
      `${items.filter((i) => i.status === 'done').length}/${items.length}`,
      localDateTime(new Date(state.startedAt)),
      formatDuration(elapsedMs),
    ]
  })
  const widths = rows[0]?.map((_, col) => Math.max(...rows.map((r) => r[col].length))) ?? []
  const lines: string[] = []
  for (const [n, row] of rows.entries()) {
    lines.push(row.map((cell, col) => col === row.length - 1 ? cell : cell.padEnd(widths[col])).join('  '))
    if (runs[n].state.status === 'waiting') lines.push(`  next  ${NAMES.cli} resume ${runs[n].state.id}`)
  }
  return lines
}

const two = (n: number): string => String(n).padStart(2, '0')

function localDateTime(at: Date): string {
  return `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())} ${two(at.getHours())}:${two(at.getMinutes())}`
}

const MARK_GLYPHS: Record<Mark, string> = {
  start: '\x1b[36m▶\x1b[0m',
  ok: '\x1b[32m✓\x1b[0m',
  fail: '\x1b[31m✗\x1b[0m',
  wait: '\x1b[35m⏸\x1b[0m',
  skip: '\x1b[90m–\x1b[0m',
  stop: '\x1b[33m◼\x1b[0m',
  tool: '\x1b[90m·\x1b[0m',
}

/** An `events.log` line for a terminal: local `HH:MM:SS` and a glyph for its mark. */
export function formatEventForTty(e: LoggedEvent, color = true): string {
  const glyph = color ? MARK_GLYPHS[e.mark] : uncolored(MARK_GLYPHS[e.mark])
  return `${localTime(e.at)}  ${e.item.padEnd(6)}  ${e.node.padEnd(20)}  ${glyph} ${e.text}`
}

function localTime(at: Date): string {
  return `${two(at.getHours())}:${two(at.getMinutes())}:${two(at.getSeconds())}`
}

/** What the grid needs to know of a flow, read back from the run's flow-file snapshot. */
interface GridNode {
  id: string
  shell?: string, agent?: string, gate?: string, merge?: unknown, when?: string
  for_each?: string, concurrency?: number, lock?: string, nodes?: GridNode[]
  max_runs?: number, on_failure?: string[], continue_on_error?: boolean
}

const SGR = { bold: 1, red: 31, green: 32, yellow: 33, magenta: 35, cyan: 36, gray: 90 } as const
type Style = keyof typeof SGR

/** The grid as lines, with or without colour. */
interface Paint { (style: Style, text: string): string }

const NODE_MARKS: Record<string, [string, Style]> = {
  done: ['✓', 'green'], running: ['●', 'cyan'], failed: ['✗', 'red'], skipped: ['–', 'gray'],
  interrupted: ['◌', 'yellow'], pending: ['·', 'gray'],
}

const ESC = String.fromCharCode(27)
/** A colour code; built from a string, as a regex literal may not hold the escape character. */
const COLOR_CODE = `${ESC}\\[[0-9;]*m`
const uncolored = (text: string): string => text.replace(new RegExp(COLOR_CODE, 'g'), '')

/** The visible length of a line, without colour codes. */
const visible = (text: string): number => [...uncolored(text)].length
/** A line cut to `width` visible characters, keeping its colour codes and ending with a reset. */
export function fitLine(line: string, width: number): string {
  if (visible(line) <= width) return line
  let out = ''
  let n = 0
  for (const part of line.split(new RegExp(`(${COLOR_CODE})`))) {
    if (part.startsWith(`${ESC}[`)) { out += part; continue }
    for (const ch of part) {
      if (n >= width - 1) return `${out}…\x1b[0m`
      out += ch
      n++
    }
  }
  return out
}

const pad = (text: string, width: number): string => text + ' '.repeat(Math.max(0, width - visible(text)))

/**
 * `status` and the live `start` view: the run as an item × node grid. The header, one line per
 * top-level node with one row per item under a for-each, a legend of the marks on screen and the
 * last events.
 */
export function runGrid(state: RunState, flowSource: string, events: LoggedEvent[], color: boolean, now = Date.now()): string[] {
  const paint: Paint = (style, text) => color ? `\x1b[${SGR[style]}m${text}\x1b[0m` : text
  const flow = parseYaml(flowSource) as { nodes: GridNode[] }
  const ended = state.endedAt === undefined || state.status === 'running' ? now : Date.parse(state.endedAt)
  const items = Object.values(state.nodes).flatMap((node) => Object.values(node.items ?? {}))
  const quarantined = items.filter((i) => i.status === 'quarantined').length
  const turns = Object.values(state.nodes).flatMap((node) => [node, ...Object.values(node.items ?? {}).flatMap((i) => Object.values(i.nodes))])
    .flatMap((node) => node.sessions ?? []).reduce((sum, s) => sum + (s.turns ?? 0), 0)
  const inputs = Object.entries(state.inputs).map(([name, value]) => `${name}=${value}`).join(' ')
  const lines = [
    `${paint('bold', state.id)}  ${runBadge(state, paint)}${state.reason ? ` · ${state.reason}` : ''}  ${paint('gray', `${formatDuration(ended - Date.parse(state.startedAt))} elapsed · started ${localTime(new Date(state.startedAt))}`)}`,
    paint('gray', [
      `flow ${state.flow}.yaml`, ...inputs ? [inputs] : [], `run branch ${state.branch}`, `last green ${state.lastGreen.slice(0, 7)}`,
      `items ${items.filter((i) => i.status === 'done').length}/${items.length} done`, ...quarantined ? [`${quarantined} quarantined`] : [], `${turns} turns`,
    ].join(' · ')),
    '',
  ]
  const idWidth = Math.max(10, ...flow.nodes.map((node) => node.id.length + 2))
  const used = new Set<string>()
  let legendAt = -1
  for (const node of flow.nodes) {
    const nodeState = state.nodes[node.id] ?? { status: 'pending', runs: 0 }
    const mark = topMark(node, nodeState, state)
    const [glyph, style] = CELL_MARKS[mark]
    used.add(mark)
    lines.push(`${paint(style, glyph)} ${pad(paint('bold', node.id), idWidth)}${paint('gray', topDetail(node, nodeState, now))}`)
    if (node.for_each !== undefined && nodeState.items) {
      lines.push(...itemGrid(node, nodeState.items, state, events, paint, used, now))
      legendAt = lines.length
    }
  }
  if (legendAt === -1) legendAt = lines.length
  const legend = LEGEND.filter(([mark]) => mark !== 'done' && used.has(mark)).map(([, text]) => text)
  const repeats = used.has('repeat') ? '  ·  ² = 2nd execution' : ''
  lines.splice(legendAt, 0, paint('gray', `  ${['✓ done', ...legend].join('  ')}${repeats}`))
  lines.push('', paint('gray', `── recent ${'─'.repeat(40)}`))
  for (const e of events.filter((e) => e.mark !== 'tool').slice(-6)) lines.push(formatEventForTty(e, color))
  return lines
}

/**
 * A top-level node's mark follows the run: a node still in flight, or the failure the run waits
 * on, shows ⏸ while the run is waiting and ◼ while it is stopped.
 */
function topMark(node: GridNode, nodeState: NodeState, state: RunState): string {
  const inFlight = nodeState.status === 'running' || nodeState.status === 'interrupted'
  if (state.status === 'waiting' && (inFlight || (nodeState.status === 'failed' && !node.continue_on_error))) return 'waiting'
  if (state.status === 'stopped' && inFlight) return 'stopped'
  return nodeState.status
}

const LEGEND: [string, string][] = [
  ['done', '✓ done'], ['running', '● running'], ['failed', '✗ failed'], ['stale', '↻ will re-run'], ['waiting', '⏸ needs you'],
  ['skipped', '– skipped'], ['interrupted', '◌ interrupted'], ['stopped', '◼ stopped'], ['onfail', '⚑ on_failure running'], ['lock', '⧗ waiting for lock'],
]

const COLUMN_WIDTH = 6
const SUPERSCRIPTS = '⁰¹²³⁴⁵⁶⁷⁸⁹'

/** A node id short enough for its column: `implement` → `impl`, `unit_gate` → `ugate`, `close_issue` → `close`. */
function columnLabel(id: string): string {
  if (id.length <= 5) return id
  const parts = id.split(/[_-]/).filter(Boolean)
  const last = parts.at(-1) ?? id
  if (parts.length > 1 && last.length <= 4) return (parts.slice(0, -1).map((p) => p[0]).join('') + last).slice(0, 5)
  return parts.length > 1 ? parts[0].slice(0, 5) : id.slice(0, 4)
}

const center = (text: string, width = COLUMN_WIDTH): string => {
  const left = Math.max(0, Math.floor((width - visible(text)) / 2))
  return ' '.repeat(left) + pad(text, width - left)
}

/** A for-each's items as rows under its line, one column per body node, a bracket over each locked section. */
function itemGrid(
  block: GridNode, items: Record<string, ItemState>, state: RunState, events: LoggedEvent[], paint: Paint, used: Set<string>, now: number,
): string[] {
  const columns = (block.nodes ?? []).flatMap((node) => node.nodes && node.lock !== undefined
    ? node.nodes.map((inner) => ({ node: inner, section: node.id, lock: node.lock }))
    : [{ node, section: node.lock === undefined ? undefined : node.id, lock: node.lock }])
  const titled = Object.entries(items).map(([id, item]) => {
    const title = typeof item.fields.title === 'string' ? item.fields.title.slice(0, 30) : ''
    return { id, item, title }
  })
  const nameWidth = Math.max(0, ...titled.map(({ id, title }) => 4 + id.length + (title ? 1 + title.length : 0)))
  // A locked section is drawn between a bar left of its first column and right of its last.
  const opens = (i: number): boolean => columns[i].section !== undefined && columns[i - 1]?.section !== columns[i].section
  const closes = (i: number): boolean => columns[i].section !== undefined && columns[i + 1]?.section !== columns[i].section
  const cells = (cell: (i: number) => string): string =>
    columns.map((_, i) => `${opens(i) ? paint('yellow', '│') : ''}${cell(i)}${closes(i) ? paint('yellow', '│') : ''}`).join('')

  let bracket = ' '.repeat(nameWidth)
  for (let i = 0; i < columns.length; i++) {
    if (!opens(i)) {
      if (columns[i].section === undefined) bracket += ' '.repeat(COLUMN_WIDTH)
      continue
    }
    const span = columns.filter((c) => c.section === columns[i].section).length * COLUMN_WIDTH
    const holder = state.locks?.[columns[i].lock!]
    const label = ` lock ${columns[i].lock}${holder === undefined ? '' : ` ▸${holder}`} `
    const dash = Math.max(0, span - visible(label))
    bracket += paint('yellow', `┌${'─'.repeat(Math.floor(dash / 2))}${label}${'─'.repeat(Math.ceil(dash / 2))}┐`)
  }
  const lines = [...columns.some((c) => c.section !== undefined) ? [bracket] : [], ' '.repeat(nameWidth) + cells((i) => paint('gray', center(columnLabel(columns[i].node.id)))) + `  ${paint('gray', 'now')}`]

  for (const { id, item, title } of titled) {
    const [glyph, style] = item.waitingFor !== undefined ? ['⧗', 'yellow'] as const : ITEM_MARKS[item.status]
    const name = pad(`  ${paint(style, glyph)} ${paint('bold', id)}${title ? ` ${title}` : ''}`, nameWidth)
    const handler = Object.keys(item.nodes).find((n) => !columns.some((c) => c.node.id === n) && item.nodes[n].status === 'running'
      && !(block.nodes ?? []).some((b) => b.id === n))
    const current = columns.findIndex((c) => item.nodes[c.node.id]?.status === 'running' || item.nodes[c.node.id]?.status === 'interrupted')
    const rescued = handler === undefined ? -1
      : columns.findIndex((c) => c.node.on_failure?.includes(handler) && ['failed', 'running'].includes(item.nodes[c.node.id]?.status))
    const at = rescued !== -1 ? rescued : current
    const row = cells((i) => {
      const node = item.nodes[columns[i].node.id] ?? { status: 'pending', runs: 0 }
      let mark: string = node.status
      if (i === rescued) mark = 'onfail'
      else if (item.waitingFor !== undefined && columns[i].lock === item.waitingFor && opens(i)) mark = 'lock'
      else if (item.status === 'running' && at !== -1 && i > at && (node.status === 'done' || node.status === 'failed')) mark = 'stale'
      used.add(mark)
      const [g, s] = CELL_MARKS[mark]
      const count = node.runs > 1 ? [...String(node.runs)].map((d) => SUPERSCRIPTS[Number(d)]).join('') : ''
      if (count) used.add('repeat')
      return center(paint(s, g) + (count ? paint('yellow', count) : ' '))
    })
    lines.push(`${name}${row}  ${itemNow(id, item, block, columns.map((c) => c.node), handler, rescued, state, events, paint, now)}`)
  }
  return lines
}

const ITEM_MARKS: Record<ItemState['status'], [string, Style]> = {
  done: ['✓', 'green'], running: ['●', 'cyan'], quarantined: ['✗', 'red'], pending: ['·', 'gray'],
}

const CELL_MARKS: Record<string, [string, Style]> = {
  ...NODE_MARKS, waiting: ['⏸', 'magenta'], stopped: ['◼', 'yellow'], stale: ['↻', 'yellow'], onfail: ['⚑', 'red'], lock: ['⧗', 'yellow'],
}

/** What an item is doing, or why it isn't moving. */
function itemNow(
  id: string, item: ItemState, block: GridNode, body: GridNode[], handler: string | undefined, rescued: number,
  state: RunState, events: LoggedEvent[], paint: Paint, now: number,
): string {
  const since = (node: NodeState): string => formatDuration((node.endedAt ? Date.parse(node.endedAt) : now) - Date.parse(node.startedAt ?? new Date(now).toISOString()))
  const lastTool = (node: string, n: number): string => {
    const tool = events.findLast((e) => e.item === id && e.node === `${node}#${n}` && e.mark === 'tool')
    return tool ? paint('gray', `  ▸ ${tool.text}`) : ''
  }
  if (item.status === 'done') return paint('gray', `done in ${formatDuration(Date.parse(item.endedAt!) - Date.parse(item.startedAt!))}`)
  if (item.status === 'quarantined') return paint('red', `quarantined: ${item.reason}`)
  if (item.status === 'pending') {
    const after = item.dependsOn.filter((d) => state.nodes[block.id].items?.[d]?.status !== 'done')
    return paint('gray', after.length ? `queued · after ${after.join(', ')}` : 'queued')
  }
  if (item.waitingFor !== undefined) {
    return paint('yellow', `waiting for lock ${item.waitingFor} (held by ${state.locks?.[item.waitingFor] ?? 'nobody'})`)
  }
  if (handler !== undefined) {
    const node = item.nodes[handler]
    const of = rescued === -1 ? '' : paint('red', ` ← on_failure of ${body[rescued].id}`)
    return `${handler}${of} ${paint('gray', since(node))}${lastTool(handler, node.runs)}`
  }
  const at = body.find((n) => ['running', 'interrupted'].includes(item.nodes[n.id]?.status))
  if (at === undefined) return ''
  const node = item.nodes[at.id]
  if (node.status === 'interrupted') return paint('yellow', `${at.id} interrupted`)
  const run = at.max_runs !== undefined ? paint('yellow', ` run ${node.runs}/${at.max_runs}`)
    : node.runs > 1 ? paint('yellow', ` #${node.runs}`) : ''
  return `${at.id}${run} ${paint('gray', since(node))}${lastTool(at.id, node.runs)}`
}

const RUN_BADGES: Record<RunState['status'], [string, Style]> = {
  running: ['● running', 'cyan'], waiting: ['⏸ waiting', 'magenta'], stopped: ['◼ stopped', 'yellow'], finished: ['✓ finished', 'green'],
}

function runBadge(state: RunState, paint: Paint): string {
  const [text, style] = RUN_BADGES[state.status]
  return paint(style, text)
}

/** What a top-level line says beside its node's id. */
function topDetail(node: GridNode, nodeState: NodeState, now: number): string {
  const took = (): string => formatDuration((nodeState.endedAt ? Date.parse(nodeState.endedAt) : now) - Date.parse(nodeState.startedAt ?? new Date(now).toISOString()))
  if (node.for_each !== undefined && nodeState.items) {
    const items = Object.values(nodeState.items)
    return `for_each · concurrency ${node.concurrency ?? 1} · ${items.filter((i) => i.status === 'done').length}/${items.length} done`
  }
  if (nodeState.status === 'skipped') return 'skipped'
  if (nodeState.status === 'done') return took()
  return ''
}
