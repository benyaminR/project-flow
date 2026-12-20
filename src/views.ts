// Terminal views: the plain exit summary printed when `start` ends.
import { NAMES } from './names.ts'
import { logFolder, RUN_ITEM, type RunState, type RunStatus } from './store.ts'

/** One exit code per outcome. A run still `running` when `start` exits has crashed. */
export const EXIT_CODES = { finished: 0, crashed: 1, refused: 2, waiting: 4 } as const

export function exitCode(status: RunStatus): number {
  return status === 'running' ? EXIT_CODES.crashed : EXIT_CODES[status]
}

export function exitSummary(state: RunState, runHome: string, elapsedMs: number): string[] {
  const code = exitCode(state.status)
  const lines = ['━'.repeat(72)]
  if (state.status === 'finished') {
    lines.push(`finished  ${state.id} in ${formatDuration(elapsedMs)}   exit ${code}`)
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
