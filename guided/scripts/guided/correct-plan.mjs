// Applies what an issue's agent decided where the plan couldn't work as written during the build: the spec's
// new body, and each changed issue's. An issue not yet built takes its new title and body, on GitHub
// and in the plan, keeping its `## Test mic`, `## Parent` and `## Blocked by`; an issue already merged into the run
// branch stays as it is, and the agent that decided makes the change in its own issue. Without a plan correction, the plan is unchanged.
// Usage: node correct-plan.mjs <spec> <plan.json> <correction.json> <built>
//   <correction.json> is {"why", "less"?, "spec"?, "issues": [{"number", "title"?, "body"}]}; <built> lists the
//   issues merged into the run branch, one per line. The plan correction is kept as <correction>.applied.json,
//   a later one of the same issue as <correction>.applied-2.json, for the pull request.
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'

const [spec, planPath, correctionPath, builtPath] = process.argv.slice(2)
if (!spec || !planPath || !correctionPath || !builtPath) {
  console.error('usage: node correct-plan.mjs <spec> <plan.json> <correction.json> <built>')
  process.exit(2)
}
if (!existsSync(correctionPath)) {
  console.log('the plan is unchanged')
  process.exit(0)
}

const correction = JSON.parse(readFileSync(correctionPath, 'utf8'))
const plan = JSON.parse(readFileSync(planPath, 'utf8'))
const built = new Set(existsSync(builtPath) ? readFileSync(builtPath, 'utf8').split('\n').filter(Boolean).map(Number) : [])
const gh = (args, input) => execFileSync('gh', args, { encoding: 'utf8', input, maxBuffer: 64 * 1024 * 1024 })

/** The `## Test mic`, `## Parent` and `## Blocked by` sections of an issue's body, which the run wrote and keeps. */
function readKeptSections(body) {
  const sections = String(body ?? '').split(/\n(?=## )/)
  return sections.filter((section) => /^## (Test mic|Parent|Blocked by)\s*$/im.test(section.split('\n')[0])).map((s) => s.trim())
}

const told = []
if (typeof correction.spec === 'string' && correction.spec.trim()) {
  gh(['issue', 'edit', spec, '--body-file', '-'], correction.spec)
  // Publishing the plan once more would put a spec the run created back as the plan had it.
  if (plan.spec) plan.spec.body = correction.spec
  told.push(`spec #${spec} updated`)
}
for (const entry of correction.issues ?? []) {
  const number = Number(entry.number)
  const issue = plan.issues.find((i) => Number(i.number ?? i.id) === number)
  if (!issue) {
    told.push(`#${entry.number} is not an issue of the plan, left as it is`)
    continue
  }
  if (built.has(number)) {
    told.push(`#${number} is merged, left as it is: make its change as part of your issue`)
    continue
  }
  const now = JSON.parse(gh(['issue', 'view', String(number), '--json', 'body'])).body
  const body = [String(entry.body).trim(), ...readKeptSections(now)].join('\n\n')
  const title = entry.title ?? issue.title
  gh(['issue', 'edit', String(number), '--title', title, '--body-file', '-'], body)
  issue.title = title
  issue.body = String(entry.body).trim()
  told.push(`#${number} updated`)
}

writeFileSync(`${planPath}.tmp`, JSON.stringify(plan, null, 2) + '\n')
renameSync(`${planPath}.tmp`, planPath)
let kept = correctionPath.replace(/\.json$/, '.applied.json')
for (let n = 2; existsSync(kept); n++) kept = correctionPath.replace(/\.json$/, `.applied-${n}.json`)
renameSync(correctionPath, kept)
console.log(told.join('\n') || 'the plan is unchanged')
