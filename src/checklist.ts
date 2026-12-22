// The PR checklist: one box per gap in the description of the run branch's pull request, ticked with
// the gap's decision under it. Plain code writes it from what the run home holds, and never reads it
// back: what the run home says is written over whatever a gap's own lines say on GitHub.
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'

/** One gap of the checklist: its number, as the PR shows it, and its decision; null while it has none. */
export interface ChecklistGap { number: number, decision: string | null }

/** What the checklist of one question should say, kept in the run home until GitHub has it. */
interface ChecklistFile { repo: string, branch: string, gaps: ChecklistGap[], isWritten: boolean }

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
    return { number: typeof q.number === 'number' ? q.number : i + 1, decision: text || null }
  })
}

/** The description with each gap's box ticked or not, and its decision under it; every other line stays. */
export function applyChecklist(body: string, gaps: ChecklistGap[]): string {
  const lines = body.split('\n')
  for (const { number, decision } of gaps) {
    const box = new RegExp(`^(\\s*[-*] )\\[[ xX]\\]( \\*\\*${number}\\. )`)
    const at = lines.findIndex((line) => box.test(line))
    if (at === -1) continue
    const indent = `${lines[at].match(/^\s*/)![0]}  `
    lines[at] = lines[at].replace(box, `$1[${decision === null ? ' ' : 'x'}]$2`)
    let end = at + 1
    while (end < lines.length && /^\s+\*\*Decision:\*\* /.test(lines[end])) end++
    lines.splice(at + 1, end - at - 1, ...decision === null ? [] : [`${indent}**Decision:** ${decision}`])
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

/** How long one call to GitHub may take before it counts as GitHub not answering. */
const GH_TIMEOUT_MS = 30_000

/**
 * Saves what the question's checklist should say, then writes it to the run branch's pull request.
 * Nothing waits on GitHub for long: if it can't be reached, the checklist stays unwritten in the run
 * home, and `writeChecklist` writes it later.
 */
export async function keepChecklist(runHome: string, id: string, target: { repo: string, branch: string }, gaps: ChecklistGap[], env: NodeJS.ProcessEnv): Promise<void> {
  const path = buildChecklistPath(runHome, id)
  mkdirSync(dirname(path), { recursive: true })
  writeWhole(path, { ...target, gaps, isWritten: false })
  await writeChecklist(runHome, id, env)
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

/** Writes the question's checklist to the PR, unless GitHub already has it; one write at a time per question. */
export async function writeChecklist(runHome: string, id: string, env: NodeJS.ProcessEnv): Promise<void> {
  const path = buildChecklistPath(runHome, id)
  if (writing.has(path)) {
    writing.set(path, true)
    return
  }
  try {
    do {
      writing.set(path, false)
      await writeOnce(path, env)
    } while (writing.get(path))
  } finally {
    writing.delete(path)
  }
}

async function writeOnce(path: string, env: NodeJS.ProcessEnv): Promise<void> {
  let text: string
  try {
    text = readFileSync(path, 'utf8')
  } catch {
    return
  }
  const file = JSON.parse(text) as ChecklistFile
  if (file.isWritten) return
  const viewed = await runGh(['pr', 'view', file.branch, '--json', 'body', '--jq', '.body'], file.repo, env)
  if (viewed === null) return
  const body = viewed.replace(/\n$/, '')
  const written = applyChecklist(body, file.gaps)
  if (written !== body && await runGh(['pr', 'edit', file.branch, '--body-file', '-'], file.repo, env, written) === null) return
  // A newer decision saved meanwhile is still to be written.
  if (readFileSync(path, 'utf8') === text) writeWhole(path, { ...file, isWritten: true })
}

/** Writes a file whole, as it is read at any moment. */
function writeWhole(path: string, file: ChecklistFile): void {
  const tmp = `${path}.${process.pid}.tmp`
  writeFileSync(tmp, JSON.stringify(file, null, 2) + '\n')
  renameSync(tmp, path)
}
