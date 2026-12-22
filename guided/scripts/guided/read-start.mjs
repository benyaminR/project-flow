// What a run of the guided flow starts from, as the start field took it: a spec issue or a map (its
// number or its link), a file (its path), a link to anything else, or an idea in the user's own words.
// A map is an issue labelled `wayfinder:map`; planning goes on at its next open ticket. A spec issue
// comes with its open issues, each with the issues of the spec it is blocked by. An issue of the spec
// is an open issue whose `## Parent` section names the spec; its depends_on are the issues of the spec
// its `## Blocked by` section names.
// Usage: START=<what you start from> node read-start.mjs
// Prints {"from": "spec" | "map" | "file" | "link" | "idea", "number", ..., "map"}: a spec has "number",
// "title", "body" and "issues" ([{"id", "title", "body", "depends_on"}]); a map "title" and "body"; a
// file "path" and "text"; a link "url"; an idea "text". "number" is null unless it is a spec, and "map"
// is the map's number, null unless it is a map.
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { resolve } from 'node:path'

const start = String(process.env.START ?? '').trim()
if (!start) {
  console.error('usage: START=<an idea, a file, a link or a spec issue> node read-start.mjs')
  process.exit(2)
}

const gh = (...args) => JSON.parse(execFileSync('gh', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }))

/** The text under a `## Heading` line, up to the next `## `. */
function readSection(body, heading) {
  const lines = String(body ?? '').split('\n')
  const first = lines.findIndex((line) => line.trim().toLowerCase() === heading.toLowerCase())
  if (first === -1) return ''
  const rest = lines.slice(first + 1)
  const end = rest.findIndex((line) => /^##\s/.test(line))
  return (end === -1 ? rest : rest.slice(0, end)).join('\n')
}

const readIssueNumbers = (text) => [...new Set([...text.matchAll(/#(\d+)/g)].map((m) => Number(m[1])))]

/**
 * The issue a number or link names: a map, which planning goes on with, or a spec issue with its open
 * issues, as GitHub has them.
 */
function readIssue(spec) {
  const specIssue = gh('issue', 'view', String(spec), '--json', 'number,title,body,state,labels')
  if ((specIssue.labels ?? []).some((label) => label.name === 'wayfinder:map')) {
    return { from: 'map', number: null, title: specIssue.title, body: specIssue.body, map: specIssue.number }
  }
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
  return { from: 'spec', number: specIssue.number, title: specIssue.title, body: specIssue.body, issues, map: null }
}

/** The file a path names, with `~` as the home folder, or null when there is none. */
function findFile(text) {
  if (text.includes('\n')) return null
  const path = resolve(text.replace(/^~(?=$|\/)/, homedir()))
  return existsSync(path) && statSync(path).isFile() ? path : null
}

const issue = start.match(/^#?(\d+)$/) ?? start.match(/^https:\/\/github\.com\/[^/]+\/[^/]+\/issues\/(\d+)\/?(?:[?#].*)?$/)
const file = issue ? null : findFile(start)
const read = issue ? readIssue(Number(issue[1]))
  : file ? { from: 'file', number: null, path: file, text: readFileSync(file, 'utf8') }
  : /^https?:\/\/\S+$/.test(start) ? { from: 'link', number: null, url: start }
  : { from: 'idea', number: null, text: start }
console.log(JSON.stringify({ ...read, map: read.map ?? null }))
