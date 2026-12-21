// Discovery: the Units of a spec, as the item list of the flow's for-each.
// A Unit is an open issue labelled ready-for-agent whose `## Parent` section names the spec.
// Its depends_on are the Units its `## Blocked by` section names. A blocker outside the spec that
// is still open fails discovery: no Unit can wait on work this run does not do.
// Usage: node discover.mjs <spec>   Prints [{"id", "title", "body", "depends_on"}, ...].
import { execFileSync } from 'node:child_process'

const UNIT_LABEL = 'ready-for-agent'
const spec = Number(process.argv[2])
if (!Number.isInteger(spec)) {
  console.error('usage: node discover.mjs <spec>')
  process.exit(2)
}

const gh = (...args) => JSON.parse(execFileSync('gh', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }))

/** The text under a `## Heading` line, up to the next `## `. */
function readSection(body, heading) {
  const lines = String(body ?? '').split('\n')
  const start = lines.findIndex((line) => line.trim().toLowerCase() === heading.toLowerCase())
  if (start === -1) return ''
  const rest = lines.slice(start + 1)
  const end = rest.findIndex((line) => /^##\s/.test(line))
  return (end === -1 ? rest : rest.slice(0, end)).join('\n')
}

const readIssueNumbers = (text) => [...new Set([...text.matchAll(/#(\d+)/g)].map((m) => Number(m[1])))]

const specIssue = gh('issue', 'view', String(spec), '--json', 'number,state')
if (specIssue.state !== 'OPEN') {
  console.error(`spec #${spec} is not open`)
  process.exit(1)
}

const open = gh('issue', 'list', '--state', 'open', '--label', UNIT_LABEL, '--limit', '1000', '--json', 'number,title,body')
const units = open.filter((issue) => readIssueNumbers(readSection(issue.body, '## Parent'))[0] === spec)
const unitNumbers = new Set(units.map((unit) => unit.number))

const unresolved = []
const items = units.map((unit) => {
  const blockers = readIssueNumbers(readSection(unit.body, '## Blocked by'))
  for (const blocker of blockers.filter((b) => !unitNumbers.has(b))) {
    const issue = gh('issue', 'view', String(blocker), '--json', 'state')
    if (issue.state === 'OPEN') unresolved.push(`#${unit.number} is blocked by open #${blocker}, which is not a Unit of #${spec}`)
  }
  return { id: unit.number, title: unit.title, body: unit.body, depends_on: blockers.filter((b) => unitNumbers.has(b)) }
})

if (unresolved.length) {
  console.error(unresolved.join('\n'))
  process.exit(1)
}
if (!items.length) {
  console.error(`spec #${spec} has no open ${UNIT_LABEL} issue whose ## Parent is #${spec}`)
  process.exit(1)
}
console.log(JSON.stringify(items.sort((a, b) => a.id - b.id)))
