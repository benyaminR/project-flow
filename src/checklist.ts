// The PR checklist: one box per gap in the description of the run branch's pull request, ticked with
// the gap's decision under it. Plain code writes it from what the run home holds, and never reads it
// back: what the run home says is written over whatever a gap's own lines say on GitHub.
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import type { RunState } from './store.ts'

/** One gap of the checklist: its number, as the PR shows it, and its decision; null while it has none. `isFixed` once its change is on the PR. */
export interface ChecklistGap { number: number | string, decision: string | null, isFixed?: boolean }

/** Where the checklist of the question `id` waits to be written: `checklists/<id>.json`. */
function buildChecklistPath(runHome: string, id: string): string {
  return join(runHome, 'checklists', `${id}.json`)
}

/** The gaps of a question list with their decisions, one per question: the user's words or the options
 * they picked, or null for a gap that is skipped or not decided yet. A gap's number is its own, or its place. */
export function buildChecklistGaps(questions: Record<string, unknown>[], decisions: (string | string[] | null)[]): ChecklistGap[] {
  return questions.map((q, i) => {
    const decision = decisions[i] ?? null
    const text = decision === null ? null : (Array.isArray(decision) ? decision.join(', ') : decision).replace(/\s*\n\s*/g, ' ').trim()
    // Numbered as the PR script numbers them: the gap's own number, or its place.
    return { number: (q.number ?? i + 1) as number | string, decision: text || null }
  })
}

/** The description with each gap's box ticked or not, and its decision under it; every other line stays. */
export function applyChecklist(body: string, gaps: ChecklistGap[]): string {
  const lines = body.split('\n')
  for (const { number, decision, isFixed } of gaps) {
    const box = new RegExp(`^(\\s*[-*] )\\[[ xX]\\]( \\*\\*${String(number).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\. )`)
    const at = lines.findIndex((line) => box.test(line))
    if (at === -1) continue
    const indent = `${lines[at].match(/^\s*/)![0]}  `
    lines[at] = lines[at].replace(box, `$1[${decision === null ? ' ' : 'x'}]$2`)
    let end = at + 1
    while (end < lines.length && /^\s+\*\*(?:Decision|Fixed):\*\* /.test(lines[end])) end++
    lines.splice(at + 1, end - at - 1, ...decision === null ? [] : [`${indent}**${isFixed ? 'Fixed' : 'Decision'}:** ${decision}`])
  }
  return lines.join('\n')
}

/** Runs `gh` in `cwd` with `env`, `input` on its stdin; resolves with its stdout, or null when it failed. */
function runGh(args: string[], cwd: string, env: NodeJS.ProcessEnv, input = ''): Promise<string | null> {
  return new Promise((resolve) => {
    const child = spawn('gh', args, { cwd, env, stdio: ['pipe', 'pipe', 'ignore'] })
    let stdout = ''
    const timer = setTimeout(() => child.kill('SIGKILL'), GH_TIMEOUT_MS)
    child.stdout.setEncoding('utf8').on('data', (d: string) => { stdout += d })
    child.on('error', () => { clearTimeout(timer); resolve(null) })
    child.on('close', (code) => { clearTimeout(timer); resolve(code === 0 ? stdout : null) })
    child.stdin.on('error', () => { /* gh ended without reading it */ })
    child.stdin.end(input)
  })
}

/** The address of the run branch's pull request, or null when GitHub can't say. */
export async function readPrUrl(target: PrTarget, env: NodeJS.ProcessEnv): Promise<string | null> {
  const url = await runGh(['pr', 'view', target.branch, '--json', 'url', '--jq', '.url'], target.repo, env)
  return url?.trim() || null
}

/** How long one call to GitHub may take before it counts as GitHub not answering. */
const GH_TIMEOUT_MS = 30_000

/** The run branch's pull request, in the repo whose `gh` reaches it. */
export interface PrTarget { repo: string, branch: string }

/** What the checklist of one question should say, kept in the run home until GitHub has it. */
interface ChecklistFile extends PrTarget { gaps: ChecklistGap[], isWritten: boolean }

/** The run's pull request: its run branch, reached from the repo the run was started in. */
export function buildPrTarget(state: RunState): PrTarget {
  return { repo: state.repo ?? state.worktree, branch: state.branch }
}

/**
 * Saves what the question's checklist should say, then starts writing it to the run branch's pull
 * request. Nothing waits on GitHub: if it can't be reached, the checklist stays unwritten in the run
 * home, and `writeChecklist` writes it later.
 */
export function keepChecklist(runHome: string, id: string, target: PrTarget, gaps: ChecklistGap[], env: NodeJS.ProcessEnv): void {
  const path = buildChecklistPath(runHome, id)
  mkdirSync(dirname(path), { recursive: true })
  writeWhole(path, { ...target, gaps, isWritten: false })
  void writeChecklist(runHome, id, env)
}

/** The questions whose checklist the run home holds but GitHub doesn't have yet, by id. */
export function listUnwrittenChecklists(runHome: string): string[] {
  const root = join(runHome, 'checklists')
  if (!existsSync(root)) return []
  return (readdirSync(root, { recursive: true }) as string[]).filter((f) => f.endsWith('.json')).flatMap((f) => {
    try {
      const file = JSON.parse(readFileSync(join(root, f), 'utf8')) as ChecklistFile
      return file.isWritten ? [] : [relative(root, join(root, f)).replace(/\.json$/, '')]
    } catch {
      return []
    }
  })
}

/** The checklists being written now, by path: true when another write asked for meanwhile has to follow. */
const writing = new Map<string, boolean>()

/**
 * Writes the question's checklist to the PR, unless GitHub already has it; one write at a time per
 * question in this process. Never fails: a checklist it couldn't write stays unwritten in the run home.
 */
export async function writeChecklist(runHome: string, id: string, env: NodeJS.ProcessEnv): Promise<void> {
  const path = buildChecklistPath(runHome, id)
  if (writing.has(path)) {
    writing.set(path, true)
    return
  }
  try {
    let isStale = false
    do {
      writing.set(path, false)
      isStale = await writeOnce(path, env)
    } while (writing.get(path) || isStale)
  } catch {
    // An unreadable checklist file is left as it is.
  } finally {
    writing.delete(path)
  }
}

/**
 * Writes the checklist once; true when a newer decision was saved meanwhile, by this process or
 * another, so that the PR may now show older decisions than the run home and is written again.
 */
async function writeOnce(path: string, env: NodeJS.ProcessEnv): Promise<boolean> {
  if (!existsSync(path)) return false
  const text = readFileSync(path, 'utf8')
  const file = JSON.parse(text) as ChecklistFile
  if (file.isWritten) return false
  const viewed = await runGh(['pr', 'view', file.branch, '--json', 'body', '--jq', '.body'], file.repo, env)
  if (viewed === null) return false
  const body = viewed.replace(/\n$/, '')
  const edited = applyChecklist(body, file.gaps)
  if (edited !== body && await runGh(['pr', 'edit', file.branch, '--body-file', '-'], file.repo, env, edited) === null) return false
  const now = readFileSync(path, 'utf8')
  if (now === text) {
    writeWhole(path, { ...file, isWritten: true })
    return false
  }
  // Another process may have written the newer decisions before this edit landed over them.
  writeWhole(path, { ...JSON.parse(now) as ChecklistFile, isWritten: false })
  return true
}

/** Writes a file whole, as it is read at any moment. */
function writeWhole(path: string, file: ChecklistFile): void {
  const tmp = `${path}.${process.pid}.tmp`
  writeFileSync(tmp, JSON.stringify(file, null, 2) + '\n')
  renameSync(tmp, path)
}
