// CLI: `project-flow start <flow|path>`.
import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { loadFlow } from './flow.ts'
import { repoRoot } from './git.ts'
import { NAMES } from './names.ts'
import { startRun } from './orchestrator.ts'
import { EXIT_CODES, exitCode, exitSummary } from './views.ts'

function refuse(lines: string[]): void {
  for (const line of lines) console.error(line)
  process.exitCode = EXIT_CODES.refused
}

async function start(target: string): Promise<void> {
  const repo = repoRoot(process.cwd())
  const path = flowPath(repo, target)
  if (!existsSync(path)) return refuse([`${NAMES.cli}: no flow "${target}" (looked for ${path})`])
  const loaded = loadFlow(path)
  if (!loaded.ok) return refuse([`${NAMES.cli}: ${path} is not a valid flow:`, ...loaded.errors.map((e) => `  - ${e}`)])
  const started = await startRun(loaded.flow, repo, (line) => console.log(line))
  if (!started.ok) return refuse(started.errors)
  const { state, runHome, elapsedMs } = started.run
  for (const line of exitSummary(state, runHome, elapsedMs)) console.log(line)
  process.exitCode = exitCode(state.status)
}

/** `start <name>` finds the flow in the flows folder; anything that looks like a path is a path. */
function flowPath(repo: string, target: string): string {
  if (target.includes('/') || /\.ya?ml$/.test(target)) return resolve(process.cwd(), target)
  return join(repo, NAMES.flowsDir, `${target}.yaml`)
}

const [command, target] = process.argv.slice(2)

if (command === 'start' && target) {
  try {
    await start(target)
  } catch (err) {
    console.error(`${NAMES.cli}: crashed: ${(err as Error).message}`)
    process.exitCode = EXIT_CODES.crashed
  }
} else refuse([`usage: ${NAMES.cli} start <flow|path>`])
