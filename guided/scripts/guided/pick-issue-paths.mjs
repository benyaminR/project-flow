// Picks the test paths to walk with one issue, before it joins the rest: the approved ones that name it as their
// `issue`. Each carries the issue's text and the issues it doesn't wait for (`built_with`), whose work may not be on its
// branch, also when they are merged by now: the tester takes what is missing of them as right. One that lacks something it needs is left out: it could not be walked anyway.
// Usage: node pick-issue-paths.mjs <plan.json> <test-paths.json> <issue> <out.json>   Prints how many.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

const [planPath, approvedPath, item, out] = process.argv.slice(2)
if (!planPath || !approvedPath || !item || !out) {
  console.error('usage: node pick-issue-paths.mjs <plan.json> <test-paths.json> <issue> <out.json>')
  process.exit(2)
}

const plan = JSON.parse(readFileSync(planPath, 'utf8'))
const approved = JSON.parse(readFileSync(approvedPath, 'utf8')).test_paths
const numberOf = (issue) => String(issue.number ?? issue.id)
const issue = plan.issues.find((i) => numberOf(i) === item)
/** This issue and every one it waits for, directly or through another. */
const present = new Set()
const addWithBlockers = (id) => {
  const found = plan.issues.find((i) => [String(i.id), numberOf(i)].includes(String(id)))
  if (found === undefined || present.has(found)) return
  present.add(found)
  for (const blocker of found.depends_on ?? []) addWithBlockers(blocker)
}
addWithBlockers(item)
/** Whether a test path names this issue, by its id in the plan or by its number. */
const isWithIssue = (path) => issue !== undefined && path.issue != null && [String(issue.id), item].includes(String(path.issue))
const later = plan.issues.filter((i) => !present.has(i)).map((i) => ({ number: numberOf(i), title: i.title }))
const paths = approved
  .filter((path) => isWithIssue(path) && !path.missing?.length)
  .map((path) => ({ ...path, built_with: { number: item, title: issue.title, body: issue.body ?? '', later } }))
mkdirSync(dirname(out), { recursive: true })
writeFileSync(out, `${JSON.stringify({ test_paths: paths, no_test_paths: 'no test path is walked with this issue' }, null, 2)}\n`)
console.log(`${paths.length} test path${paths.length === 1 ? ' is' : 's are'} walked with #${item}`)
