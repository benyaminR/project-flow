// Pushes the run branch, then opens its pull request against the base, or updates the open one.
// Never merges. The body lists the Units, the gaps as a checklist, the minor points and disproved
// findings, any review that failed to run, and each report the flow passes in the env.
// Usage: node open-pr.mjs <spec> <run-branch> <base>
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'

const [spec, runBranch, base] = process.argv.slice(2)
if (!spec || !runBranch || !base) {
  console.error('usage: node open-pr.mjs <spec> <run-branch> <base>')
  process.exit(2)
}
const run = (file, args) => execFileSync(file, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).trim()

/** A report's section: its text when its node is done, else one line on why it is missing. */
function buildReport(title, name) {
  const status = process.env[`${name}_STATUS`] ?? 'skipped'
  const text = (process.env[name] ?? '').trim()
  if (status === 'done' && text) return text
  return `## ${title}\n\nThe ${title.toLowerCase()} is missing: its node is ${status === 'done' ? 'done but returned nothing' : status}.`
}

/** The gaps the checking session wrote, one checkbox each; a check that didn't run says so. */
function buildGaps() {
  const status = process.env.GAPS_STATUS ?? 'skipped'
  if (status !== 'done') return `## Gaps\n\nThe findings were not checked: the checking session is ${status}. Read the reports below.`
  const gaps = JSON.parse(process.env.GAPS || '[]')
  if (!gaps.length) return '## Gaps\n\nNone: no finding needs a decision.'
  return ['## Gaps', '', ...gaps.map((gap, i) => `- [ ] ${gap.title}${gap.label ? ` — ${gap.label}` : ''}\n\n  ${(gap.question ?? '').replaceAll('\n', '\n  ')}\n\n  Evidence ${gap.number ?? i + 1}: ${(gap.evidence ?? []).map((e) => `${e.file}:${e.line}`).join(', ') || 'none given'}`)].join('\n')
}

/** The minor points and the disproved findings, as the checking session wrote them in the run home. */
function buildFindings() {
  const path = process.env.FINDINGS
  if (path && existsSync(path)) return readFileSync(path, 'utf8').trim()
  return '## Minor points\n\nThe checking session wrote no minor points.'
}

/** Each review that failed to run, so that a short list never looks like a clean result. */
function buildFailedReviews() {
  const failed = [['Naming fix', 'NAMING_FIX'], ['Spec review', 'SPEC_REVIEW'], ['Architecture review', 'ARCHITECTURE_REVIEW'], ['Finding check', 'GAPS']]
    .filter(([, name]) => (process.env[`${name}_STATUS`] ?? 'skipped') !== 'done')
    .map(([title, name]) => `- ${title}: ${process.env[`${name}_STATUS`] ?? 'skipped'}`)
  return failed.length ? `## Reviews that failed to run\n\n${failed.join('\n')}` : ''
}

const units = JSON.parse(process.env.UNITS || '[]')
const specTitle = run('gh', ['issue', 'view', spec, '--json', 'title', '--jq', '.title'])
const title = `#${spec} — ${specTitle}`
const body = [
  `Closes #${spec}`,
  '',
  '## Units',
  '',
  ...units.map((unit) => `- #${unit.id} — ${unit.title}`),
  '',
  '---',
  '',
  buildGaps(),
  '',
  buildFailedReviews(),
  '',
  buildFindings(),
  '',
  '---',
  '',
  ...[['Naming', 'NAMING_FIX'], ['Spec review', 'SPEC_REVIEW'], ['Architecture', 'ARCHITECTURE_REVIEW']]
    .flatMap(([reportTitle, name]) => [buildReport(reportTitle, name), '', '---', '']),
  'Built by `project-flow`. Every Unit passed its gate before it merged, and the full gate passed',
  `again on \`${runBranch}\` after every merge. Each Unit issue was closed at its own merge.`,
].join('\n')

run('git', ['push', '-q', '-u', 'origin', `${runBranch}:${runBranch}`])
const open = JSON.parse(run('gh', ['pr', 'list', '--head', runBranch, '--base', base, '--state', 'open', '--json', 'number,url']))
if (open.length) {
  run('gh', ['pr', 'edit', String(open[0].number), '--title', title, '--body', body])
  console.log(`updated ${open[0].url}`)
} else {
  console.log(`opened ${run('gh', ['pr', 'create', '--head', runBranch, '--base', base, '--title', title, '--body', body])}`)
}
