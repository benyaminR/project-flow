// Terminal views: the plain exit summary printed when `start` ends.
import { join } from 'node:path'
import { NAMES } from './names.ts'
import { formatDuration } from './orchestrator.ts'
import type { RunState } from './store.ts'

export const EXIT_CODES = { finished: 0, running: 1, waiting: 4 } as const

export function exitSummary(state: RunState, runHome: string, elapsedMs: number): string[] {
  const code = EXIT_CODES[state.status]
  const lines = ['━'.repeat(72)]
  if (state.status === 'finished') {
    lines.push(`finished  ${state.id} in ${formatDuration(elapsedMs)}   exit ${code}`)
  } else {
    lines.push(`${state.status} · ${state.reason}  ${state.id} · a top-level node failed   exit ${code}`)
    for (const [id, node] of Object.entries(state.nodes)) {
      if (node.status !== 'failed') continue
      lines.push(`  ✗ ${id} failed`)
      for (const [i, line] of (node.failure ?? '').split('\n').entries()) {
        lines.push(`      ${i === 0 ? 'last failure' : '            '}  ${line}`)
      }
      lines.push(`      logs          ${join(runHome, 'logs', 'run', `${id}-${node.runs}`)}/`)
    }
    lines.push(`  next     fix it in ${state.worktree}, then ${NAMES.cli} resume ${state.id}`)
  }
  lines.push(`  logs     ${runHome}/   (${NAMES.cli} logs ${state.id})`)
  return lines
}
