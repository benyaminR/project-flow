// Creates the approved plan's new issues on GitHub, each with `## Parent` naming the spec and
// `## Blocked by` naming the issues it waits for, and prints every issue of the plan as the build's
// list. Each new issue's number is written back to the plan as soon as it exists, so that a run that
// stopped halfway creates none twice.
// Usage: node create-issues.mjs <spec> <plan.json>   Prints [{"id", "title", "body", "depends_on"}, ...].
import { execFileSync } from 'node:child_process'
import { readFileSync, renameSync, writeFileSync } from 'node:fs'

const [spec, planPath] = process.argv.slice(2)
if (!spec || !planPath) {
  console.error('usage: node create-issues.mjs <spec> <plan.json>')
  process.exit(2)
}

const plan = JSON.parse(readFileSync(planPath, 'utf8'))
// An issue that exists has its number as its id, also when the planning agent left out its `number`.
for (const issue of plan.issues) if (issue.number === undefined && /^\d+$/.test(String(issue.id))) issue.number = Number(issue.id)
const byId = new Map(plan.issues.map((issue) => [String(issue.id), issue]))
const savePlan = () => {
  writeFileSync(`${planPath}.tmp`, JSON.stringify(plan, null, 2) + '\n')
  renameSync(`${planPath}.tmp`, planPath)
}

/** Creates an issue once the issues it waits for exist, so that its `## Blocked by` can name them. */
function create(issue, path = []) {
  if (issue.number !== undefined) return issue.number
  if (path.includes(issue.id)) throw new Error(`the plan's issues wait for each other in a circle: ${[...path, issue.id].join(' → ')}`)
  const blockers = (issue.depends_on ?? []).map((id) => {
    const blocker = byId.get(String(id))
    if (!blocker) throw new Error(`issue "${issue.id}" waits for "${id}", which is not in the plan`)
    return create(blocker, [...path, issue.id])
  })
  const body = [
    String(issue.body ?? '').trim(),
    `## Parent\n\n#${spec}`,
    `## Blocked by\n\n${blockers.length ? blockers.map((n) => `- #${n}`).join('\n') : 'None - can start immediately'}`,
  ].filter(Boolean).join('\n\n')
  const url = execFileSync('gh', ['issue', 'create', '--title', issue.title, '--body', body], { encoding: 'utf8' }).trim()
  const number = Number(url.match(/(\d+)\s*$/)?.[1])
  if (!Number.isInteger(number)) throw new Error(`gh issue create printed no issue: ${url}`)
  issue.number = number
  savePlan()
  return number
}

try {
  for (const issue of plan.issues) create(issue)
} catch (err) {
  console.error(err.message)
  process.exit(1)
}
const numberOf = (id) => byId.get(String(id)).number
console.log(JSON.stringify(plan.issues.map((issue) => ({
  id: issue.number, title: issue.title, body: issue.body, depends_on: (issue.depends_on ?? []).map(numberOf),
}))))
