// Terminal views: the plain exit summary printed when `start` ends.
import { NAMES } from './names.ts'
import { logFolder, RUN_ITEM, type RunState } from './store.ts'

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
    lines.push(`${state.status} · ${state.reason}  ${state.id} · a top-level node failed   exit ${code}`)
    for (const [id, node] of Object.entries(state.nodes)) {
      if (node.status !== 'failed') continue
      lines.push(`  ✗ ${id} failed`)
      for (const [i, line] of (node.failure ?? '').split('\n').entries()) {
        lines.push(`      ${i === 0 ? 'last failure' : '            '}  ${line}`)
      }
      lines.push(`      logs          ${logFolder(runHome, RUN_ITEM, id, node.runs)}/`)
    }
    lines.push(`  next     fix it in ${state.worktree}, then ${NAMES.cli} resume ${state.id}`)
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
