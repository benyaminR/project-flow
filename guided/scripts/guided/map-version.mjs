// A version of a map, for one request to GitHub: it changes when the map or one of its tickets changes,
// and when what blocks a ticket does. While a run waits on its map, only another version than before has
// the run read the map again, which takes a request per ticket.
// Usage: node map-version.mjs <map> <map.json>, as read-map.mjs
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'

const [mapArg, mapFile] = process.argv.slice(2)
if (!mapArg || !mapFile) {
  console.error('usage: node map-version.mjs <map> <map.json>')
  process.exit(2)
}
const map = /^\d+$/.test(mapArg) ? Number(mapArg) : existsSync(mapFile) ? Number(JSON.parse(readFileSync(mapFile, 'utf8')).map) : NaN
if (!Number.isInteger(map)) {
  console.error(`no map: the run started from none, and ${mapFile} names none`)
  process.exit(1)
}

// GitHub keeps at most 100 sub-issues per issue, and 50 issues that block one.
const query = `query($owner: String!, $repo: String!, $map: Int!) {
  repository(owner: $owner, name: $repo) {
    issue(number: $map) {
      updatedAt
      subIssues(first: 100) { nodes { number state updatedAt blockedBy(first: 50) { nodes { number } } } }
    }
  }
}`
const reply = JSON.parse(execFileSync('gh', ['api', 'graphql', '-F', 'owner={owner}', '-F', 'repo={repo}', '-F', `map=${map}`, '-f', `query=${query}`], { encoding: 'utf8' }))
const issue = reply.data?.repository?.issue
if (!issue) {
  console.error(`GitHub has no map #${map}`)
  process.exit(1)
}
const tickets = issue.subIssues.nodes
  .map((t) => [t.number, t.state, t.updatedAt, t.blockedBy.nodes.map((b) => b.number).sort((a, b) => a - b)])
  .sort((a, b) => a[0] - b[0])
console.log(createHash('sha256').update(JSON.stringify([issue.updatedAt, tickets])).digest('hex').slice(0, 16))
