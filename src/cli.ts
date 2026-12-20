// CLI: `project-flow start <flow|path>`.
import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { loadFlow } from './flow.ts'
import { repoRoot } from './git.ts'
import { NAMES } from './names.ts'
import { liveOrchestrator, resolveRun, startRun } from './orchestrator.ts'
import { isAlive, KILL_AFTER_MS } from './supervisor.ts'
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
  process.exitCode = exitCode(state)
}

/** `stop [run]`: asks the live orchestrator to stop, as Ctrl-C would, and waits until it has. */
async function stop(given?: string): Promise<void> {
  const repo = repoRoot(process.cwd())
  const resolved = resolveRun(repo, given)
  if (!resolved.ok) return refuse(resolved.errors)
  const { state, runHome } = resolved
  const pid = liveOrchestrator(runHome, state)
  if (pid === null) {
    return refuse([`${NAMES.cli}: run "${state.id}" is not running (${state.status}${state.reason ? ` · ${state.reason}` : ''})`])
  }
  process.kill(pid, 'SIGTERM')
  const deadline = Date.now() + KILL_AFTER_MS + 10_000
  while (isAlive(pid) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 100))
  if (isAlive(pid)) return refuse([`${NAMES.cli}: run "${state.id}" (pid ${pid}) did not stop`])
  console.log(`stopped ${state.id}`)
}

/** `start <name>` finds the flow in the flows folder; anything that looks like a path is a path. */
function flowPath(repo: string, target: string): string {
  if (target.includes('/') || /\.ya?ml$/.test(target)) return resolve(process.cwd(), target)
  return join(repo, NAMES.flowsDir, `${target}.yaml`)
}

const [command, target] = process.argv.slice(2)

async function main(): Promise<void> {
  if (command === 'start' && target) return start(target)
  if (command === 'stop') return stop(target)
  refuse([`usage: ${NAMES.cli} start <flow|path> | stop [run]`])
}

try {
  await main()
} catch (err) {
  console.error(`${NAMES.cli}: crashed: ${(err as Error).message}`)
  process.exitCode = EXIT_CODES.crashed
}
