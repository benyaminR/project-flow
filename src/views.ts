// Terminal views: the plain exit summary printed when `start` ends, the `runs` table and `logs` lines on a TTY.
import { NAMES } from './names.ts'
import { logFolder, RUN_ITEM, type LoggedEvent, type Mark, type RunState } from './store.ts'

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
export function formatEventForTty(e: LoggedEvent): string {
  return `${localTime(e.at)}  ${e.item.padEnd(6)}  ${e.node.padEnd(20)}  ${MARK_GLYPHS[e.mark]} ${e.text}`
}

function localTime(at: Date): string {
  return `${two(at.getHours())}:${two(at.getMinutes())}:${two(at.getSeconds())}`
}

/** What a dry run did with a node: stubbed it, ran it for real (`dry_run: run`), skipped it, or failed it. */
export type TraceTag = 'STUBBED' | 'RUN' | 'SKIPPED' | 'FAILED' | ''

/** One dry-run trace line: `TAG  item  node  text`, in fixed columns. */
export function traceLine(tag: TraceTag, item: string, node: string, text: string): string {
  return `${tag.padEnd(7)}  ${item.padEnd(11)}  ${node.padEnd(14)}  ${text}`
}

/** A dry run completes only if the flow's logic reached its end. */
export function dryRunExitCode(state: Pick<RunState, 'status' | 'reason'>): number {
  if (state.status === 'stopped' && state.reason === 'user') return EXIT_CODES.stopped
  return state.status === 'finished' ? EXIT_CODES.finished : EXIT_CODES.crashed
}

/** A dry run's last lines: whether the flow's logic completes, and the exit code. */
export function dryRunSummary(state: RunState): string[] {
  const code = dryRunExitCode(state)
  const how = state.status === 'finished' ? '✓ dry run ok · flow logic completes'
    : state.status === 'stopped' ? `■ dry run stopped · ${state.reason}`
    : '✗ dry run failed · flow logic does not complete'
  return ['━'.repeat(72), `${how}   exit ${code}`]
}
