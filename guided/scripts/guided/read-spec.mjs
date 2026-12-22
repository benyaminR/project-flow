// The spec as it is on GitHub: the spec issue, and its open issues, each with the issues of the spec it
// is blocked by. An issue of the spec is an open issue whose `## Parent` section names the spec; its
// depends_on are the issues of the spec its `## Blocked by` section names.
// Usage: node read-spec.mjs <spec>   Prints {"number", "title", "body", "issues": [{"id", "title", "body", "depends_on"}]}.
import { execFileSync } from 'node:child_process'

const spec = Number(process.argv[2])
if (!Number.isInteger(spec)) {
  console.error('usage: node read-spec.mjs <spec>')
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

const specIssue = gh('issue', 'view', String(spec), '--json', 'number,title,body,state')
if (specIssue.state !== 'OPEN') {
  console.error(`spec #${spec} is not open`)
  process.exit(1)
}

const open = gh('issue', 'list', '--state', 'open', '--limit', '1000', '--json', 'number,title,body')
const children = open.filter((issue) => readIssueNumbers(readSection(issue.body, '## Parent'))[0] === spec)
const numbers = new Set(children.map((issue) => issue.number))
const issues = children
  .map((issue) => ({ id: issue.number, title: issue.title, body: issue.body, depends_on: readIssueNumbers(readSection(issue.body, '## Blocked by')).filter((b) => numbers.has(b)) }))
  .sort((a, b) => a.id - b.id)
console.log(JSON.stringify({ number: specIssue.number, title: specIssue.title, body: specIssue.body, issues }))
