// The tickets of a map, as GitHub has them now: the map's sub-issues, each with the tickets of the map
// that block it. A map is an issue labelled `wayfinder:map`, charted as the `wayfinder` skill does it.
// Read again after each planning session, so that tickets added, changed or removed on GitHub show up.
// Usage: node read-map.mjs <map> <map.json>
// <map> is the map the run started from, or "null"; then it is the one the charting session wrote to
// <map.json> as {"map": <number>}. Prints {"map": <number>, "tickets": [{"id", "title", "kind", "body",
// "depends_on", "done"}]}: `kind` is the ticket's `wayfinder:` label (grilling, research, prototype or
// task), a closed ticket is done, and one the map's "Decisions so far" names has what was decided as `decided`.
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'

const [mapArg, mapFile] = process.argv.slice(2)
if (!mapArg || !mapFile) {
  console.error('usage: node read-map.mjs <map> <map.json>')
  process.exit(2)
}
const map = /^\d+$/.test(mapArg) ? Number(mapArg) : existsSync(mapFile) ? Number(JSON.parse(readFileSync(mapFile, 'utf8')).map) : NaN
if (!Number.isInteger(map)) {
  console.error(`no map: the run started from none, and ${mapFile} names none`)
  process.exit(1)
}

const gh = (...args) => JSON.parse(execFileSync('gh', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }))

/** What was decided on each closed ticket, by its number: the map's `- [title](…/issues/<n>): gist` lines. */
function readDecisions(body) {
  const decided = new Map()
  for (const m of String(body ?? '').matchAll(/^\s*[-*]\s*\[[^\]]*\]\([^)]*\/issues\/(\d+)[^)]*\)\s*:\s*(.+)$/gm)) decided.set(Number(m[1]), m[2].trim())
  return decided
}

const decisions = readDecisions(gh('issue', 'view', String(map), '--json', 'body').body)
// GitHub keeps at most 100 sub-issues per issue.
const children = gh('api', `repos/{owner}/{repo}/issues/${map}/sub_issues?per_page=100`)
const numbers = new Set(children.map((c) => c.number))
const tickets = children
  .map((c) => {
    const blockers = gh('api', `repos/{owner}/{repo}/issues/${c.number}/dependencies/blocked_by?per_page=100`)
    const kind = (c.labels ?? []).map((l) => l.name).find((name) => name.startsWith('wayfinder:'))?.slice('wayfinder:'.length) ?? 'grilling'
    const done = c.state === 'closed'
    return {
      id: c.number, title: c.title, kind, body: c.body ?? '',
      depends_on: blockers.map((b) => b.number).filter((b) => numbers.has(b)),
      done, ...done && decisions.has(c.number) && { decided: decisions.get(c.number) },
    }
  })
  .sort((a, b) => a.id - b.id)
console.log(JSON.stringify({ map, tickets }))
