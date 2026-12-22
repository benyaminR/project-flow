// Terminal views: the item × node grid of `status` and the live `start`, the plain exit summary printed when `start` ends, the `runs` table and `logs` lines on a TTY.
import { listSections, type Flow, type FlowNode, type ForEachBlock, type TopLevelNode } from './flow.ts'
import { NAMES } from './names.ts'
import { readOpenQuestions } from './run-view.ts'
import { buildLogFolderPath, RUN_ITEM, type ItemState, type ParsedRunEvent, type EventMark, type NodeState, type RunState } from './store.ts'

/**
 * One exit code per outcome. A run still `running` when `start` exits has crashed, and so has
 * one `stopped` for any reason other than the user or a usage limit.
 */
export const EXIT_CODES = { finished: 0, crashed: 1, refused: 2, waiting: 4, stoppedByUsageLimit: 75, stoppedByUser: 130 } as const

export function computeExitCode(state: Pick<RunState, 'status' | 'reason'>): number {
  if (state.status === 'stopped') {
    return state.reason === 'user' ? EXIT_CODES.stoppedByUser
      : state.reason === 'usage-limit' ? EXIT_CODES.stoppedByUsageLimit
      : EXIT_CODES.crashed
  }
  return state.status === 'running' ? EXIT_CODES.crashed : EXIT_CODES[state.status]
}

export function buildExitSummary(state: RunState, runHome: string, elapsedMs: number): string[] {
  const code = computeExitCode(state)
  const lines = ['━'.repeat(72)]
  if (state.status === 'finished') {
    lines.push(`finished  ${state.id} in ${formatDuration(elapsedMs)}   exit ${code}`)
  } else if (state.status === 'stopped' && state.reason === 'usage-limit') {
    const resets = state.resetsAt ? `resets ${formatLocalDateTime(new Date(state.resetsAt))}` : 'reset time unknown'
    lines.push(`stopped · ${state.reason}  ${state.id} · ${resets}   exit ${code}`)
    lines.push(`  next     after the reset, ${NAMES.cli} resume ${state.id}`)
  } else if (state.status === 'stopped') {
    lines.push(`stopped · ${state.reason}  ${state.id} after ${formatDuration(elapsedMs)}   exit ${code}`)
    for (const [id, node] of Object.entries(state.nodes)) if (node.status === 'interrupted') lines.push(`  ■ ${id} interrupted`)
    lines.push(`  next     ${NAMES.cli} resume ${state.id}`)
  } else if (state.reason === 'question') {
    const open = readOpenQuestions(runHome, state)
    lines.push(`${state.status} · ${state.reason}  ${state.id} · ${open.length === 1 ? 'a question is open' : `${open.length} questions are open`}   exit ${code}`)
    for (const q of open) lines.push(`  ? ${q.id} · ${q.label}`)
    lines.push(`  next     answer in the app, which continues the run; or write ${runHome}/answers/<question>.json, then ${NAMES.cli} resume ${state.id}`)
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
      if (failed) lines.push(`      logs          ${buildLogFolderPath(runHome, id, failed[0], failed[1].runs)}/`)
    }
    for (const [id, node] of Object.entries(state.nodes)) {
      if (node.status !== 'failed' || node.items) continue
      lines.push(`  ✗ ${id} failed`)
      for (const [i, line] of (node.failure ?? '').split('\n').entries()) {
        lines.push(`      ${i === 0 ? 'last failure' : '            '}  ${line}`)
      }
      lines.push(`      logs          ${buildLogFolderPath(runHome, RUN_ITEM, id, node.runs)}/`)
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
export function buildRunsTable(runs: { state: RunState, elapsedMs: number }[]): string[] {
  const rows = runs.map(({ state, elapsedMs }) => {
    const items = Object.values(state.nodes).flatMap((node) => Object.values(node.items ?? {}))
    return [
      state.id,
      `${state.status}${state.reason ? `·${state.reason}` : ''}`,
      `${items.filter((i) => i.status === 'done').length}/${items.length}`,
      formatLocalDateTime(new Date(state.startedAt)),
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

export function formatLocalDateTime(at: Date): string {
  return `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())} ${two(at.getHours())}:${two(at.getMinutes())}`
}

const MARK_GLYPHS: Record<EventMark, string> = {
  start: '\x1b[36m▶\x1b[0m',
  ok: '\x1b[32m✓\x1b[0m',
  fail: '\x1b[31m✗\x1b[0m',
  wait: '\x1b[35m⏸\x1b[0m',
  skip: '\x1b[90m–\x1b[0m',
  stop: '\x1b[33m◼\x1b[0m',
  tool: '\x1b[90m·\x1b[0m',
}

/** An `events.log` line for a terminal: local `HH:MM:SS` and a glyph for its mark. */
export function formatEventForTty(e: ParsedRunEvent): string {
  return `${formatLocalTime(e.at)}  ${e.item.padEnd(6)}  ${e.node.padEnd(20)}  ${MARK_GLYPHS[e.mark]} ${e.text}`
}

function formatLocalTime(at: Date): string {
  return `${two(at.getHours())}:${two(at.getMinutes())}:${two(at.getSeconds())}`
}

/** What a dry run did with a node: stubbed it, ran it for real (`dry_run: run`), skipped it, or failed it. */
export type TraceTag = 'STUBBED' | 'RUN' | 'SKIPPED' | 'FAILED' | ''

/** One dry-run trace line: `TAG  item  node  text`, in fixed columns. */
export function formatTraceLine(tag: TraceTag, item: string, node: string, text: string): string {
  return `${tag.padEnd(7)}  ${item.padEnd(11)}  ${node.padEnd(14)}  ${text}`
}

/** A dry run completes only if the flow's logic reached its end. */
export function computeDryRunExitCode(state: Pick<RunState, 'status' | 'reason'>): number {
  if (state.status === 'stopped' && state.reason === 'user') return EXIT_CODES.stoppedByUser
  return state.status === 'finished' ? EXIT_CODES.finished : EXIT_CODES.crashed
}

/** A dry run's last lines: whether the flow's logic completes, and the exit code. */
export function buildDryRunSummary(state: RunState): string[] {
  const code = computeDryRunExitCode(state)
  const how = state.status === 'finished' ? '✓ dry run ok · flow logic completes'
    : state.status === 'stopped' ? `■ dry run stopped · ${state.reason}`
    : '✗ dry run failed · flow logic does not complete'
  return ['━'.repeat(72), `${how}   exit ${code}`]
}

const SGR = { bold: 1, red: 31, green: 32, yellow: 33, magenta: 35, cyan: 36, gray: 90 } as const
type Style = keyof typeof SGR

/** Styles a piece of the grid: in colour on a terminal, as plain text otherwise. */
interface Paint { (style: Style, text: string): string }

/** What every part of the grid draws from. */
interface GridContext {
  state: RunState
  events: ParsedRunEvent[]
  /** The flow's handlers, by id. */
  handlers: Map<string, FlowNode>
  paint: Paint
  now: number
}

/** Every mark a grid cell or line can show. */
type CellMark = NodeState['status'] | 'waiting' | 'stopped' | 'willRunAgain' | 'handlerRunning' | 'waitingForLock'

/** Each mark's glyph, its style and its legend text. The legend lists them in this order. */
const GRID_MARKS: Record<CellMark, { glyph: string, style: Style, legend: string }> = {
  done: { glyph: '✓', style: 'green', legend: '✓ done' },
  running: { glyph: '●', style: 'cyan', legend: '● running' },
  failed: { glyph: '✗', style: 'red', legend: '✗ failed' },
  willRunAgain: { glyph: '↻', style: 'yellow', legend: '↻ will run again' },
  waiting: { glyph: '⏸', style: 'magenta', legend: '⏸ needs you' },
  asking: { glyph: '?', style: 'magenta', legend: '? asks you' },
  skipped: { glyph: '–', style: 'gray', legend: '– skipped (when)' },
  interrupted: { glyph: '◌', style: 'yellow', legend: '◌ interrupted' },
  stopped: { glyph: '◼', style: 'yellow', legend: '◼ stopped' },
  handlerRunning: { glyph: '⚑', style: 'red', legend: '⚑ on_failure running' },
  waitingForLock: { glyph: '⧗', style: 'yellow', legend: '⧗ waiting for lock' },
  pending: { glyph: '·', style: 'gray', legend: '· not yet' },
}

const ESC = String.fromCharCode(27)
/** A colour code; built from a string, as a regex literal may not hold the escape character. */
const COLOR_CODE = `${ESC}\\[[0-9;]*m`
const stripColor = (text: string): string => text.replace(new RegExp(COLOR_CODE, 'g'), '')

/** The visible length of a line, without colour codes. */
const measureVisibleLength = (text: string): number => [...stripColor(text)].length
/** A line cut to `width` visible characters, keeping its colour codes and ending with a reset. */
export function fitLine(line: string, width: number): string {
  if (measureVisibleLength(line) <= width) return line
  let out = ''
  let n = 0
  for (const part of line.split(new RegExp(`(${COLOR_CODE})`))) {
    if (part.startsWith(`${ESC}[`)) { out += part; continue }
    for (const ch of part) {
      if (n >= width - 1) return `${out}…${ESC}[0m`
      out += ch
      n++
    }
  }
  return out
}

const pad = (text: string, width: number): string => text + ' '.repeat(Math.max(0, width - measureVisibleLength(text)))

/** How long a node's latest run took, or has been going. */
function formatNodeElapsed(node: NodeState, now: number): string {
  const started = node.startedAt === undefined ? now : Date.parse(node.startedAt)
  return formatDuration((node.endedAt === undefined ? now : Date.parse(node.endedAt)) - started)
}

/**
 * `status` and the live `start` view: the run as an item × node grid. Two lines on the run, one
 * line per top-level node with one row per item under a for-each, a legend of the marks in the
 * rows and the last events.
 */
export function buildGrid(state: RunState, flow: Flow, events: ParsedRunEvent[], hasColor: boolean, now = Date.now()): string[] {
  const paint: Paint = (style, text) => hasColor ? `${ESC}[${SGR[style]}m${text}${ESC}[0m` : text
  const ctx: GridContext = { state, events, handlers: new Map(flow.handlers.map((h) => [h.id, h])), paint, now }
  const ended = state.endedAt === undefined || state.status === 'running' ? now : Date.parse(state.endedAt)
  const items = Object.values(state.nodes).flatMap((node) => Object.values(node.items ?? {}))
  const quarantined = items.filter((i) => i.status === 'quarantined').length
  const turns = Object.values(state.nodes).flatMap((node) => [node, ...Object.values(node.items ?? {}).flatMap((i) => Object.values(i.nodes))])
    .flatMap((node) => node.sessions ?? []).reduce((sum, s) => sum + (s.turns ?? 0), 0)
  const inputs = Object.entries(state.inputs).map(([name, value]) => `${name}=${value}`).join(' ')
  const lines = [
    `${paint('bold', state.id)}  ${formatRunBadge(state, paint)}${state.reason ? ` · ${state.reason}` : ''}  ${paint('gray', `${formatDuration(ended - Date.parse(state.startedAt))} elapsed · started ${formatLocalTime(new Date(state.startedAt))}`)}`,
    paint('gray', [
      `flow ${state.flowName}.yaml`, ...inputs ? [inputs] : [], `run branch ${state.branch}`, `last green ${state.lastGreen.slice(0, 7)}`,
      `items ${items.filter((i) => i.status === 'done').length}/${items.length} done`, ...quarantined ? [`${quarantined} quarantined`] : [], `${turns} turns`,
    ].join(' · ')),
    '',
  ]
  const idWidth = Math.max(10, ...flow.nodes.map((node) => node.id.length + 2))
  for (const node of flow.nodes) {
    const nodeState = state.nodes[node.id] ?? { status: 'pending', runs: 0 }
    const { glyph, style } = GRID_MARKS[computeTopMark(node, nodeState, state)]
    lines.push(`${paint(style, glyph)} ${pad(paint('bold', node.id), idWidth)}${paint('gray', describeTopNode(node, nodeState, now))}`)
    if (!('for_each' in node) || !nodeState.items) continue
    // The legend under the rows explains the marks in them.
    const used = new Set<CellMark>()
    lines.push(...buildItemRows(node, nodeState.items, ctx, used))
    const legend = (Object.keys(GRID_MARKS) as CellMark[]).filter((mark) => mark === 'done' || (mark !== 'pending' && used.has(mark)))
    lines.push(paint('gray', `  ${legend.map((mark) => GRID_MARKS[mark].legend).join('  ')}  ·  ² = 2nd run`))
  }
  lines.push('', paint('gray', `── recent ${'─'.repeat(40)}`))
  for (const e of events.filter((e) => e.mark !== 'tool').slice(-6)) lines.push(formatRecentLine(e, hasColor))
  return lines
}

/** An event under the grid: local time, the item, `node#n` (blank for the run's own events), its glyph and text. */
function formatRecentLine(e: ParsedRunEvent, hasColor: boolean): string {
  const glyph = hasColor ? MARK_GLYPHS[e.mark] : stripColor(MARK_GLYPHS[e.mark])
  return `${formatLocalTime(e.at)}  ${e.item.padEnd(4)} ${(e.node === '-' ? '' : e.node).padEnd(14)} ${glyph} ${e.text}`
}

/**
 * A top-level node's mark follows the run: a node still in flight, or the failure the run waits
 * on, shows ⏸ while the run is waiting and ◼ while it is stopped.
 */
function computeTopMark(node: TopLevelNode, nodeState: NodeState, state: RunState): CellMark {
  const isInFlight = nodeState.status === 'running' || nodeState.status === 'interrupted'
  if (state.status === 'waiting' && (isInFlight || (nodeState.status === 'failed' && !node.continue_on_error))) return 'waiting'
  if (state.status === 'stopped' && isInFlight) return 'stopped'
  return nodeState.status
}

const COLUMN_WIDTH = 6
const SUPERSCRIPTS = '⁰¹²³⁴⁵⁶⁷⁸⁹'

/** A node id short enough for its column: `implement` → `impl`, `unit_gate` → `ugate`, `close_issue` → `close`. */
function buildColumnLabel(id: string): string {
  if (id.length <= 5) return id
  const parts = id.split(/[_-]/).filter(Boolean)
  const last = parts.at(-1) ?? id
  if (parts.length > 1 && last.length <= 4) return (parts.slice(0, -1).map((p) => p[0]).join('') + last).slice(0, 5)
  return parts.length > 1 ? parts[0].slice(0, 5) : id.slice(0, 4)
}

/** The column labels of a for-each's body; two ids that would share a label get numbered ones instead. */
function buildColumnLabels(ids: string[]): string[] {
  const labels = ids.map(buildColumnLabel)
  return labels.map((label, i) => labels.indexOf(label) === labels.lastIndexOf(label) ? label
    : `${label.slice(0, 4)}${labels.slice(0, i).filter((l) => l === label).length + 1}`)
}

const center = (text: string, width = COLUMN_WIDTH): string => {
  const left = Math.max(0, Math.floor((width - measureVisibleLength(text)) / 2))
  return ' '.repeat(left) + pad(text, width - left)
}

/** A for-each's items as rows under its line, one column per body node, a bracket over each locked section. */
function buildItemRows(
  block: ForEachBlock, items: Record<string, ItemState>, ctx: GridContext, used: Set<CellMark>,
): string[] {
  const { state, paint } = ctx
  const columns = listSections(block.nodes).map(({ node, sectionId, lock }) => ({ node, section: sectionId, lock }))
  const labels = buildColumnLabels(columns.map((c) => c.node.id))
  // A stop puts an item it caught midway back to pending, for resume; it is drawn as the in-flight item it was.
  const titled = Object.entries(items).map(([id, stored]) => {
    const item = stored.status === 'pending' && stored.startSha !== undefined ? { ...stored, status: 'running' as const } : stored
    const title = typeof item.fields.title === 'string' ? item.fields.title.slice(0, 30) : ''
    return { id, item, title }
  })
  const nameWidth = Math.max(0, ...titled.map(({ id, title }) => 4 + id.length + (title ? 1 + title.length : 0)))
  // A locked section is drawn between a bar left of its first column and right of its last.
  const isSectionStart = (i: number): boolean => columns[i].section !== undefined && columns[i - 1]?.section !== columns[i].section
  const isSectionEnd = (i: number): boolean => columns[i].section !== undefined && columns[i + 1]?.section !== columns[i].section
  const cells = (cell: (i: number) => string): string =>
    columns.map((_, i) => `${isSectionStart(i) ? paint('yellow', '│') : ''}${cell(i)}${isSectionEnd(i) ? paint('yellow', '│') : ''}`).join('')

  let bracket = ' '.repeat(nameWidth)
  for (let i = 0; i < columns.length; i++) {
    if (!isSectionStart(i)) {
      if (columns[i].section === undefined) bracket += ' '.repeat(COLUMN_WIDTH)
      continue
    }
    const span = columns.filter((c) => c.section === columns[i].section).length * COLUMN_WIDTH
    const lock = columns[i].lock!
    const holder = state.locks?.[lock]
    // The widest label that fits over the section: a narrow one names only the holder, or only the lock.
    const label = [
      ...holder === undefined ? [] : [` lock ${lock} ▸${holder} `, ` ▸${holder} `], ` lock ${lock} `, ` ${lock} `,
    ].find((l) => measureVisibleLength(l) <= span) ?? ''
    const dash = span - measureVisibleLength(label)
    bracket += paint('yellow', `┌${'─'.repeat(Math.floor(dash / 2))}${label}${'─'.repeat(Math.ceil(dash / 2))}┐`)
  }
  const lines = [
    ...columns.some((c) => c.section !== undefined) ? [bracket] : [],
    ' '.repeat(nameWidth) + cells((i) => paint('gray', center(labels[i]))) + `  ${paint('gray', 'now')}`,
  ]

  for (const { id, item, title } of titled) {
    const [glyph, style] = item.awaitedLock !== undefined ? ['⧗', 'yellow'] as const : ITEM_MARKS[item.status]
    const name = pad(`  ${paint(style, glyph)} ${paint('bold', id)}${title ? ` ${title}` : ''}`, nameWidth)
    const runningHandlerId = Object.keys(item.nodes).find((n) => !columns.some((c) => c.node.id === n) && item.nodes[n].status === 'running'
      && !block.nodes.some((b) => b.id === n))
    const current = columns.findIndex((c) => item.nodes[c.node.id]?.status === 'running' || item.nodes[c.node.id]?.status === 'interrupted')
    // The failed node whose on_failure handler is running.
    const callerColumn = runningHandlerId === undefined ? -1
      : columns.findIndex((c) => c.node.on_failure?.includes(runningHandlerId) && ['failed', 'running'].includes(item.nodes[c.node.id]?.status))
    const at = callerColumn !== -1 ? callerColumn : current
    const row = cells((i) => {
      const node = item.nodes[columns[i].node.id] ?? { status: 'pending', runs: 0 }
      let mark: CellMark = node.status
      if (i === callerColumn) mark = 'handlerRunning'
      else if (item.awaitedLock !== undefined && columns[i].lock === item.awaitedLock && isSectionStart(i)) mark = 'waitingForLock'
      // A node past the one running passed before; the retry runs it again. A failed one keeps its ✗ until then.
      else if (item.status === 'running' && at !== -1 && i > at && node.status === 'done') mark = 'willRunAgain'
      used.add(mark)
      const { glyph, style } = GRID_MARKS[mark]
      const count = node.runs > 1 ? [...String(node.runs)].map((d) => SUPERSCRIPTS[Number(d)]).join('') : ''
      return center(paint(style, glyph) + (count ? paint('yellow', count) : ' '))
    })
    lines.push(`${name}${row}  ${describeItemNow(id, item, block, columns.map((c) => c.node), runningHandlerId, callerColumn, ctx)}`)
  }
  return lines
}

const ITEM_MARKS: Record<ItemState['status'], [string, Style]> = {
  done: ['✓', 'green'], running: ['●', 'cyan'], quarantined: ['✗', 'red'], pending: ['·', 'gray'],
}

/** What an item is doing, or why it isn't moving. */
function describeItemNow(
  id: string, item: ItemState, block: ForEachBlock, body: FlowNode[], handler: string | undefined, caller: number, ctx: GridContext,
): string {
  const { state, events, paint, now } = ctx
  /** An agent's last tool call in its current session, or that it is still thinking before the first. */
  const lastTool = (node: FlowNode | undefined, n: number): string => {
    if (node === undefined || !('agent' in node)) return ''
    const tool = events.findLast((e) => e.item === id && e.node === `${node.id}#${n}` && e.mark === 'tool')
    return paint('gray', `  ▸ ${tool?.text ?? 'thinking…'}`)
  }
  if (item.status === 'done') return paint('gray', `done in ${formatDuration(Date.parse(item.endedAt!) - Date.parse(item.startedAt!))}`)
  if (item.status === 'quarantined') return paint('red', `quarantined: ${item.reason}`)
  if (item.status === 'pending') {
    const after = item.dependsOn.filter((d) => state.nodes[block.id].items?.[d]?.status !== 'done')
    return paint('gray', after.length ? `pending · after ${after.join(', ')}` : 'pending')
  }
  if (item.awaitedLock !== undefined) {
    return paint('yellow', `waiting for lock ${item.awaitedLock} (held by ${state.locks?.[item.awaitedLock] ?? 'nobody'})`)
  }
  if (handler !== undefined) {
    const node = item.nodes[handler]
    const of = caller === -1 ? '' : paint('red', ` ← on_failure of ${body[caller].id}`)
    return `${handler}${of} ${paint('gray', formatNodeElapsed(node, now))}${lastTool(ctx.handlers.get(handler), node.runs)}`
  }
  const at = body.find((n) => ['running', 'interrupted'].includes(item.nodes[n.id]?.status))
  if (at === undefined) return ''
  const node = item.nodes[at.id]
  if (node.status === 'interrupted') return `${at.id} ${paint('gray', formatNodeElapsed(node, now))}`
  const repeat = node.runs > 1 ? paint('yellow', ` #${node.runs}`) : ''
  const budget = at.max_runs !== undefined && node.runs > 1 ? paint('yellow', ` run ${node.runs}/${at.max_runs}`) : ''
  return `${at.id}${repeat}${budget} ${paint('gray', formatNodeElapsed(node, now))}${lastTool(at, node.runs)}`
}

const RUN_BADGES: Record<RunState['status'], [string, Style]> = {
  running: ['● running', 'cyan'], waiting: ['⏸ waiting', 'magenta'], stopped: ['◼ stopped', 'yellow'], finished: ['✓ finished', 'green'],
}

function formatRunBadge(state: RunState, paint: Paint): string {
  const [text, style] = RUN_BADGES[state.status]
  return paint(style, text)
}

/** What a top-level line says beside its node's id: what it will do, how long it took, or how far its items are. */
function describeTopNode(node: TopLevelNode, nodeState: NodeState, now: number): string {
  if ('for_each' in node && nodeState.items) {
    const items = Object.values(nodeState.items)
    return `for_each · concurrency ${node.concurrency ?? 1} · ${items.filter((i) => i.status === 'done').length}/${items.length} done`
  }
  if (nodeState.status === 'skipped') return 'skipped'
  if (nodeState.status === 'pending') return [describeNode(node), ...node.when === undefined ? [] : [`when ${node.when.replace(/^\{\{\s*|\s*\}\}$/g, '')}`]].join(' · ')
  const took = formatNodeElapsed(nodeState, now)
  if (nodeState.status === 'failed') return `failed · ${took}`
  const list = readListLength(nodeState.output)
  return list === undefined ? took : `${list} items · ${took}`
}

/** What a node does, in a few words: its command's first line, its prompt, its gate or its merge. */
function describeNode(node: TopLevelNode): string {
  if ('shell' in node) return node.shell.trim().split('\n')[0]
  if ('agent' in node) return node.agent.endsWith('.md') ? `agent ${node.agent}` : 'agent'
  if ('gate' in node) return `gate ${node.gate}`
  if ('merge' in node) return 'merge'
  return 'for_each'
}

/** The length of an output that is a JSON list, such as the items a discovery node found. */
function readListLength(output: string | undefined): number | undefined {
  try {
    const value: unknown = JSON.parse(output ?? '')
    return Array.isArray(value) ? value.length : undefined
  } catch {
    return undefined
  }
}
