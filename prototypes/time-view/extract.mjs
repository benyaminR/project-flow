// PROTOTYPE, throwaway. Reads the times of one real run from its run home and writes data.json.
// Usage: node extract.mjs <run home>
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseFlow } from '../../src/flow.ts'
import { parseEvent } from '../../src/store.ts'

const home = process.argv[2]
const read = (p) => readFileSync(join(home, p), 'utf8')
const flow = parseFlow(read('flow.yaml'), 'flow.yaml', { isPromptFileRead: false }).flow
const state = JSON.parse(read('state.json'))
const events = read('events.log').split('\n').map(parseEvent).filter(Boolean).map((e) => ({ ...e, t: e.at.getTime() / 1000 }))
const t0 = events[0].t

// When the run was off: from a stop, or the last thing before a resume with no wait, to the resume.
const off = []
events.forEach((e, k) => {
  if (e.node !== '-' || e.item !== 'run' || !e.text.includes(' resumed on ')) return
  const before = events[k - 1]
  if (!(before.node === '-' && before.mark === 'wait') && e.t - before.t > 5) off.push([before.t, e.t])
})

// Every node, with its phase and the for-each it is in.
const nodes = new Map()
let phase = 'Run'
const add = (n, block) => {
  if (n.nodes) return n.nodes.forEach((c) => add(c, block))
  if (n.locked) return n.locked.forEach?.((c) => add(c, block))
  nodes.set(`${block ?? ''}/${n.id}`, { phase, block, label: n.label, kind: n.gate ? 'checks' : n.test ? 'test' : n.ask !== undefined ? 'you' : n.prompt || n.agent ? 'agent' : 'script' })
}
for (const n of flow.nodes) {
  if (n.phase) phase = n.phase
  if ('for_each' in n) {
    nodes.set(`/${n.id}`, { phase, label: n.label, kind: 'each' })
    const walk = (list) => list.forEach((c) => { if (Array.isArray(c.nodes)) walk(c.nodes); else add(c, n.id) })
    walk(n.nodes)
  } else add(n)
}
const itemsOf = {}
for (const [block, n] of Object.entries(state.nodes)) for (const [id, it] of Object.entries(n.items ?? {})) itemsOf[id] = { block, title: it.fields.title }

/** What a tool call was for, by its command. */
function sortCall(name, input) {
  if (['Write', 'Edit', 'MultiEdit'].includes(name)) return 'Writing files'
  if (['WebFetch', 'WebSearch'].includes(name)) return 'Looking things up online'
  if (name === 'Agent' || name === 'Task') return 'Working with helper agents'
  if (name !== 'Bash') return 'Reading and thinking'
  const c = input?.command ?? ''
  if (/simctl|xcrun|xcodebuild|expo (run|start)|screenshot|maestro|\baxe\b|idb/.test(c)) return 'Trying it in the simulator'
  if (/vitest|jest|npm (run )?(test|gate|lint|type)|tsc|eslint|stryker|node --test/.test(c)) return 'Running tests and checks'
  if (/npm (i|install|ci)\b|npx expo install|pod install/.test(c)) return 'Installing packages'
  if (/git (commit|add|merge|rebase)/.test(c)) return 'Saving the work'
  if (/cat\s*>|<<|tee |sed -i|python3? .*-c|\.py\b|apply_patch/.test(c)) return 'Writing files'
  return 'Reading and thinking'
}
function listCalls(dir) {
  const files = []
  const walk = (d) => { for (const f of readdirSync(d, { withFileTypes: true })) f.isDirectory() ? walk(join(d, f.name)) : f.name === 'transcript.jsonl' && files.push(join(d, f.name)) }
  if (existsSync(dir)) walk(dir)
  files.sort((a, b) => statSync(a).mtimeMs - statSync(b).mtimeMs)
  return files.flatMap((f) => readFileSync(f, 'utf8').split('\n').filter(Boolean).flatMap((l) => {
    const o = JSON.parse(l)
    return o.type === 'assistant' ? (o.message.content ?? []).filter((c) => c.type === 'tool_use') : []
  }))
}

const runs = new Map()
for (const e of events) {
  const m = /^(.+)#(\d+)$/.exec(e.node)
  if (!m) continue
  const key = `${e.item} ${e.node}`
  if (!runs.has(key)) runs.set(key, { item: e.item, id: m[1], n: Number(m[2]), events: [] })
  runs.get(key).events.push(e)
}
const round = (x) => Math.round((x - t0) * 10) / 10
const out = []
for (const r of runs.values()) {
  const block = r.item === 'run' ? undefined : itemsOf[r.item]?.block
  const node = nodes.get(`${block ?? ''}/${r.id}`)
  const own = r.events.filter((e) => e.mark !== 'tool')
  if (!node) { console.warn('no node', r.item, r.id); continue }
  if (node.kind === 'each' || own.every((e) => e.mark === 'skip')) continue
  const start = own[0].t, last = own.at(-1)
  const isOpen = last.mark === 'wait'
  const end = isOpen ? null : last.t
  // Work, waiting for you, and waiting for another part; without the time the run was off.
  const segs = []
  let at = start, kind = node.kind === 'you' ? 'you' : 'work'
  for (const e of own.slice(1)) {
    const next = e.mark === 'wait' ? (e.text.startsWith('asking') ? 'you' : 'queue') : 'work'
    if (next !== kind && e !== last || e === last) { segs.push([at, e.t, kind]); at = e.t; kind = next }
  }
  if (own.length === 1 || isOpen) segs.push([at, null, 'you'])
  const cut = segs.flatMap(([a, b, k]) => {
    const gap = b !== null && off.find(([x, y]) => x >= a && y <= b)
    return gap ? [[a, gap[0], k], [gap[1], b, k]] : [[a, b, k]]
  }).filter(([a, b]) => b === null || b > a)

  const steps = []
  if (node.kind === 'checks') {
    const dir = join(home, 'logs', r.item, `${r.id}-${r.n}`)
    const names = { node_modules_ignored: 'Set-up check', install: 'Install packages', gate: 'Types, lint and tests', mutation: 'Mutation testing' }
    const ends = readdirSync(dir).filter((f) => f.endsWith('.log')).map((f) => ({ id: f.slice(0, -4), end: statSync(join(dir, f)).mtimeMs / 1000 }))
    const install = ends.find((x) => x.id === 'install')?.end ?? start
    const lead = ends.find((x) => x.id === 'node_modules_ignored')?.end ?? start
    for (const x of ends) steps.push({ label: names[x.id] ?? x.id, s: x.id === 'node_modules_ignored' ? start : x.id === 'install' ? lead : install, e: Math.max(x.end, start), failed: last.text === `check ${x.id} failed` })
  } else if (node.kind === 'test') {
    const titles = {}
    for (const e of own) { const m2 = /test path (\d+) (?:of \d+ )?· (.+?) · (passed|mismatch|not-tested)$/.exec(e.text); if (m2) titles[e.t] = [...titles[e.t] ?? [], [m2[2], m2[3]]] }
    for (const e of own) {
      const m2 = /^time · (?:lane (\d+) · )?(.+) · ([\d.]+) s$/.exec(e.text)
      if (!m2) continue
      const walk = m2[2].startsWith('walk')
      const result = walk ? titles[e.t]?.shift() : null
      const names = { 'simulator start': 'Start the simulator', build: 'Build the app', 'test data': 'Prepare test data', install: 'Install the app' }
      steps.push({ label: walk ? result?.[0] ?? m2[2].slice(5) : names[m2[2]] ?? m2[2], s: e.t - Number(m2[3]), e: e.t, lane: m2[1] ? Number(m2[1]) : undefined, walk: walk || undefined, failed: result ? result[1] !== 'passed' : undefined })
    }
  } else if (node.kind === 'agent' || (node.kind === 'script' && r.events.some((e) => e.mark === 'tool'))) {
    const calls = listCalls(join(home, 'logs', r.item, `${r.id}-${r.n}`))
    const tools = r.events.filter((e) => e.mark === 'tool')
    let c = 0
    const marks = tools.map((e) => {
      const name = e.text.split(' ')[0]
      while (c < calls.length && calls[c].name !== name) c++
      return { t: e.t, what: sortCall(name, calls[c++]?.input ?? { command: e.text }) }
    })
    for (const [a, b, k] of cut) {
      if (k !== 'work' || b === null) continue
      let from = a, what = 'Reading and thinking'
      for (const mk of [...marks.filter((x) => x.t >= a && x.t <= b), { t: b, what: null }]) {
        if (mk.t > from) steps.push({ label: what, s: from, e: mk.t })
        from = Math.max(from, mk.t); what = mk.what
      }
    }
  }
  out.push({
    phase: node.phase, block, item: r.item === 'run' ? undefined : r.item, node: r.id, label: node.label ?? null, kind: node.kind === 'you' ? 'you' : node.kind === 'script' && steps.length ? 'agent' : node.kind, n: r.n,
    segs: cut.map(([a, b, k]) => [round(a), b === null ? null : round(b), k]), failed: last.mark === 'fail' || undefined, why: last.mark === 'fail' ? last.text.slice(0, 60) : undefined,
    steps: steps.map((s) => ({ ...s, s: round(s.s), e: round(s.e) })),
  })
}
const phases = [...new Set(flow.nodes.map((n) => n.phase).filter(Boolean))]
const data = { t0, name: 'guitar3', phases, items: itemsOf, off: off.map(([a, b]) => [round(a), round(b)]), runs: out }
writeFileSync(new URL('data.json', import.meta.url), JSON.stringify(data))

// Sums, to check against.
const flat = out.flatMap((r) => r.segs.map((s) => [...s, r.phase, r.label ?? `(${r.node})`, r.kind]))
const union = (list) => { let sum = 0, to = -Infinity; for (const [a, b] of list.sort((x, y) => x[0] - y[0])) { if (b > to) { sum += b - Math.max(a, to); to = b } } return sum }
const mm = (s) => (s / 60).toFixed(1)
console.log('items', Object.keys(itemsOf).length, 'runs', out.length, 'off', data.off)
for (const p of [undefined, ...phases]) {
  const w = flat.filter((s) => s[2] === 'work' && (!p || s[3] === p)), y = flat.filter((s) => s[2] === 'you' && s[1] !== null && (!p || s[3] === p))
  const u = union(w.map((s) => [s[0], s[1]])), both = union([...w, ...y].map((s) => [s[0], s[1]]))
  console.log(p ?? 'ALL', 'clock at work', mm(u), 'only you', mm(both - u), 'summed work', mm(w.reduce((a, s) => a + s[1] - s[0], 0)))
}
const by = {}
for (const s of flat) if (s[2] !== 'you') by[`${s[3]} ${s[4]} ${s[5]} ${s[2]}`] = (by[`${s[3]} ${s[4]} ${s[5]} ${s[2]}`] ?? 0) + s[1] - s[0]
for (const [k, v] of Object.entries(by).sort((a, b) => b[1] - a[1])) if (v > 5) console.log(mm(v).padStart(7), k)
const st = {}; for (const r of out) for (const s of r.steps) if (r.kind === 'agent') st[s.label] = (st[s.label] ?? 0) + s.e - s.s
console.log(st)
