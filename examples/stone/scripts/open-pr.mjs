// Pushes the run branch, then opens its pull request against the base, or updates the open one.
// Never merges. The body lists the Units and carries each report the flow passes in the env.
// Usage: node open-pr.mjs <spec> <run-branch> <base>
import { execFileSync } from 'node:child_process'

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
  ...[['Spec review', 'SPEC_REVIEW'], ['Naming audit', 'NAMING_AUDIT'], ['Architecture', 'ARCHITECTURE_REVIEW']]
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
