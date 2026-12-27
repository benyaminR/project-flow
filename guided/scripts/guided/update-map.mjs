// Changes the map on GitHub, one session at a time: sessions settle its tickets in parallel, and each adds
// what it decided to the same issue. It takes the map's lock, reads the map as it is now, and writes it back
// with the change, so that no change overwrites another. The same change made again, as after a session was
// killed, adds nothing twice.
// Usage: node update-map.mjs <run home> <map> < change.json
// The change, each part optional:
//   {"decided": {"ticket": <number>, "answer": "<one line>"},         its line under "Decisions so far"
//    "tickets": [{"title", "kind", "question", "blocked_by", "blocks"}],     new tickets: `kind` is grilling,
//      research, prototype or task; `blocked_by` lists tickets of the map by number and earlier new ones by title,
//      `blocks` the tickets of the map, by number, that wait for this one
//    "changed": [{"ticket": <number>, "note": "<text>"}],              a note added to a ticket's text
//    "specified": ["<text>"],                                         points that leave "Not yet specified"
//    "not_yet_specified": ["<text>"], "out_of_scope": ["<text>"]}     points added to these headings
// Prints {"tickets": [{"number", "title"}]}, the new tickets; one the map already has by its title is not made again.
import { readFileSync } from 'node:fs'
import { lockMap } from './map-lock.mjs'

const [runHome, map] = process.argv.slice(2)
if (!runHome || !/^\d+$/.test(map ?? '')) {
  console.error('usage: node update-map.mjs <run home> <map> < change.json')
  process.exit(2)
}

const KINDS = ['grilling', 'research', 'prototype', 'task']
const PARTS = ['decided', 'tickets', 'changed', 'specified', 'not_yet_specified', 'out_of_scope']
const isText = (value) => typeof value === 'string' && value.trim() !== ''
const toLine = (text) => text.replace(/\s*\n\s*/g, ' ').trim()

/** The body with the section's lines changed; a section it doesn't have yet is added at the end. */
function changeSection(body, heading, change) {
  const lines = body.split('\n')
  let start = lines.findIndex((line) => line.trim().toLowerCase() === `## ${heading}`.toLowerCase())
  if (start === -1) {
    lines.push('', `## ${heading}`)
    start = lines.length - 1
  }
  const next = lines.findIndex((line, i) => i > start && /^##? /.test(line))
  const end = next === -1 ? lines.length : next
  const text = lines.slice(start + 1, end).join('\n').trim()
  const section = change(text === '' ? [] : text.split('\n'))
  return [...lines.slice(0, start + 1), '', ...section.length ? [...section, ''] : [], ...lines.slice(end)].join('\n').trimEnd() + '\n'
}

const addPoints = (points) => (lines) => [...lines, ...points.map((p) => `- ${toLine(p)}`).filter((p) => !lines.includes(p))]

function updateMap(change) {
  const unknown = Object.keys(change).find((part) => !PARTS.includes(part))
  if (unknown !== undefined) throw new Error(`unknown "${unknown}"; a change has ${PARTS.map((p) => `"${p}"`).join(', ')}`)
  const { decided, tickets = [], changed = [], specified = [], not_yet_specified: notYetSpecified = [], out_of_scope: outOfScope = [] } = change
  if (decided !== undefined && !(Number.isInteger(decided?.ticket) && isText(decided.answer))) throw new Error('"decided" needs a "ticket" and an "answer"')
  for (const [part, points] of Object.entries({ specified, not_yet_specified: notYetSpecified, out_of_scope: outOfScope })) {
    if (!Array.isArray(points) || !points.every(isText)) throw new Error(`"${part}" must be a list of texts`)
  }

  const gh = lockMap(runHome)
  const issues = 'repos/{owner}/{repo}/issues'
  const send = (method, path, fields) => gh(['api', '-X', method, path, '--input', '-'], JSON.stringify(fields))
  // GitHub keeps at most 100 sub-issues per issue.
  const onMap = gh(['api', `${issues}/${map}/sub_issues?per_page=100`])
  const find = (number) => {
    const ticket = onMap.find((t) => t.number === number)
    if (ticket === undefined) throw new Error(`ticket #${number} is not on the map`)
    return ticket
  }

  // Everything is checked before anything is changed.
  const earlier = new Set()
  for (const { title, kind, question, blocked_by: blockedBy = [], blocks = [] } of tickets) {
    if (!isText(title) || !isText(question)) throw new Error('each of "tickets" needs a "title" and a "question"')
    if (!KINDS.includes(kind)) throw new Error(`"${title}" needs a "kind": grilling, research, prototype or task`)
    for (const blocker of blockedBy) {
      if (!earlier.has(blocker) && !onMap.some((t) => t.number === blocker)) throw new Error(`"${title}" is blocked by "${blocker}", which is no ticket of the map and none listed before it`)
    }
    blocks.forEach(find)
    earlier.add(title)
  }
  for (const { ticket, note } of changed) {
    if (!isText(note)) throw new Error('each of "changed" needs a "ticket" and a "note"')
    find(ticket)
  }
  const before = String(gh(['api', `${issues}/${map}`]).body ?? '').replaceAll('\r\n', '\n')
  let body = before
  if (decided !== undefined) {
    const { title, html_url: url, number } = find(decided.ticket)
    const line = `- [${title}](${url}): ${toLine(decided.answer)}`
    body = changeSection(body, 'Decisions so far', (lines) => {
      const at = lines.findIndex((l) => new RegExp(`^\\s*[-*]\\s*\\[.*\\]\\([^)]*/issues/${number}\\)`).test(l))
      return at === -1 ? [...lines, line] : lines.with(at, line)
    })
  }
  const isRepeated = tickets.length > 0 && tickets.every((t) => onMap.some((o) => o.title === t.title))
  body = changeSection(body, 'Not yet specified', (lines) => {
    const kept = [...lines]
    for (const point of specified) {
      const at = kept.findIndex((line) => line.includes(point.trim()))
      if (at !== -1) kept.splice(at, 1)
      else if (!isRepeated) throw new Error(`"${point}" is not under "Not yet specified"; it has:\n${lines.join('\n')}`)
    }
    return addPoints(notYetSpecified)(kept)
  })
  if (outOfScope.length) body = changeSection(body, 'Out of scope', addPoints(outOfScope))

  // A new ticket is put on the map last, once what blocks it is wired: from then on a session may start on it.
  const byTitle = new Map()
  const wire = (ticket, blockers) => {
    const known = blockers.length ? gh(['api', `${issues}/${ticket.number}/dependencies/blocked_by?per_page=100`]).map((b) => b.number) : []
    for (const blocker of blockers) if (!known.includes(blocker.number)) send('POST', `${issues}/${ticket.number}/dependencies/blocked_by`, { issue_id: blocker.id })
  }
  const added = tickets.map(({ title, kind, question, blocked_by: blockedBy = [], blocks = [] }) => {
    const known = onMap.find((t) => t.title === title)
    const ticket = known ?? send('POST', issues, { title, body: `## Question\n\n${question.trim()}\n`, labels: [`wayfinder:${kind}`] })
    byTitle.set(title, ticket)
    wire(ticket, blockedBy.map((b) => byTitle.get(b) ?? find(b)))
    for (const blocked of blocks) wire(find(blocked), [ticket])
    if (known === undefined) send('POST', `${issues}/${map}/sub_issues`, { sub_issue_id: ticket.id })
    return { number: ticket.number, title }
  })
  for (const { ticket, note } of changed) {
    const text = String(gh(['api', `${issues}/${ticket}`]).body ?? '').trimEnd()
    if (!text.includes(note.trim())) send('PATCH', `${issues}/${ticket}`, { body: `${text}\n\n${note.trim()}\n` })
  }
  if (body !== before) send('PATCH', `${issues}/${map}`, { body })
  return { tickets: added }
}

try {
  console.log(JSON.stringify(updateMap(JSON.parse(readFileSync(0, 'utf8')))))
} catch (err) {
  console.error(err.message)
  process.exit(1)
}
