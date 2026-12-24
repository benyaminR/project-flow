// Terminal views of the debug command: the exit summary printed when `start` ends and the dry-run trace.
import { NAMES } from './names.ts'
import { buildLogFolderPath, readOpenQuestions, RUN_ITEM, type RunState } from './store.ts'

/**
 * One exit code per outcome. A run still `running` when `start` exits has crashed, and so has
 * one `stopped` for any reason other than the user, a usage limit or its PR closed on GitHub, as the user stops it there.
 */
export const EXIT_CODES = { finished: 0, crashed: 1, refused: 2, waiting: 4, stoppedByUsageLimit: 75, stoppedByUser: 130 } as const

export function computeExitCode(state: Pick<RunState, 'status' | 'reason'>): number {
  if (state.status === 'stopped') {
    return state.reason === 'user' || state.reason === 'pr-closed' ? EXIT_CODES.stoppedByUser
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
  lines.push(`  logs     ${runHome}/`)
  return lines
}

export function formatDuration(ms: number): string {
  const s = Math.round(ms / 1000)
  if (s < 60) return `${s}s`
  const m = Math.floor(s / 60)
  if (m < 60) return `${m}m${String(s % 60).padStart(2, '0')}s`
  return `${Math.floor(m / 60)}h${String(m % 60).padStart(2, '0')}m`
}

const two = (n: number): string => String(n).padStart(2, '0')

export function formatLocalDateTime(at: Date): string {
  return `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())} ${two(at.getHours())}:${two(at.getMinutes())}`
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
