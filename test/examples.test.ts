import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { NAMES } from '../src/names.ts'
import { TestRepo, waitFor } from './test-repo.ts'

const STONE_EXAMPLE = join(dirname(fileURLToPath(import.meta.url)), '..', 'examples', 'stone')

test('the Stone example flow loads with its own prompts, and its dry run walks every node', () => {
  const repo = new TestRepo()
  repo.git('branch', 'master')
  repo.writeFlow('stone', readFileSync(join(STONE_EXAMPLE, 'flows', 'stone.yaml'), 'utf8'))
  for (const prompt of readdirSync(join(STONE_EXAMPLE, 'flows', 'prompts'))) {
    repo.write(join(NAMES.flowsFolder, 'prompts', prompt), readFileSync(join(STONE_EXAMPLE, 'flows', 'prompts', prompt), 'utf8'))
  }
  // The real discovery asks GitHub; this one prints two Units.
  repo.write('.project-flow/scripts/discover.mjs', `console.log(JSON.stringify([
  { id: 101, title: 'Domain', body: 'Add the domain', depends_on: [] },
  { id: 102, title: 'Endpoint', body: 'Add the endpoint', depends_on: [101] },
]))\n`)

  const r = repo.cli('start', 'stone', '--spec', '412', '--dry-run')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  assert.match(r.stdout, /for-each over 2 items: 101 102/)
  assert.match(r.stdout, /STUBBED\s+101\s+implement\s+agent prompt:\n\s+Implement issue #101 of spec #412/)
  assert.match(r.stdout, /STUBBED\s+101\s+simplify\s+agent prompt/)
  assert.match(r.stdout, /STUBBED\s+102\s+full_gate\s+gate full/)
  assert.match(r.stdout, /STUBBED\s+run\s+architecture_review\s+agent prompt/)
  assert.match(r.stdout, /STUBBED\s+run\s+describe\s+agent prompt:\n\s+Describe the change on `claude\/project-stone-412`/)
  assert.match(r.stdout, /STUBBED\s+run\s+pr\s+\$ node \.project-flow\/scripts\/open-pr\.mjs 412 claude\/project-stone-412 master/)
  assert.match(r.stdout, /STUBBED\s+run\s+changes\s+agent prompt:\n\s+Make the changes the user decided on/)
  assert.match(r.stdout, /STUBBED\s+run\s+push_changes\s+\$ node \.project-flow\/scripts\/push-changes\.mjs claude\/project-stone-412/)
  assert.match(r.stdout, /STUBBED\s+run\s+merge_approval\s+ask: Merge these changes\? · taken as approved/)
  assert.doesNotMatch(r.stdout, /design/i)
  assert.deepEqual(repo.claudeSessions(), [])
  assert.equal(existsSync(join(repo.home, NAMES.homeFolder)), false)
})

/**
 * The Stone example run for real: every tool it calls is a fake first on PATH (docker, npm, dotnet,
 * gh), git is real with a local bare remote, and every agent session plays `agent.mjs`, chosen by
 * the first words of its prompt. With `$HOME/naming-red`, `npm run naming` fails once names were
 * fixed; with `$HOME/spec-review-fails`, the spec review session fails; with `$HOME/long-architecture`,
 * the spec and architecture reports are too long to share one comment; with `$HOME/huge-architecture`,
 * the architecture report alone is too long for one comment.
 */
function stoneExampleRepo(): TestRepo {
  const repo = new TestRepo()
  const h = repo.home
  repo.git('branch', 'master')
  const remote = join(h, 'origin.git')
  spawnSync('git', ['init', '-q', '--bare', remote])
  repo.git('remote', 'add', 'origin', remote)
  repo.writeFlow('stone', readFileSync(join(STONE_EXAMPLE, 'flows', 'stone.yaml'), 'utf8'))
  for (const prompt of readdirSync(join(STONE_EXAMPLE, 'flows', 'prompts'))) {
    repo.write(join(NAMES.flowsFolder, 'prompts', prompt), readFileSync(join(STONE_EXAMPLE, 'flows', 'prompts', prompt), 'utf8'))
  }
  for (const script of readdirSync(join(STONE_EXAMPLE, 'scripts'))) {
    repo.write(join('.project-flow', 'scripts', script), readFileSync(join(STONE_EXAMPLE, 'scripts', script), 'utf8'))
  }
  repo.write('services/api/README.md', 'The checks of the gates run here.\n')
  repo.write('.project-flow/scripts/discover.mjs', `console.log(JSON.stringify([{ id: 101, title: 'Orders', body: 'Add orders', depends_on: [] }]))\n`)
  repo.git('add', '-A')
  repo.git('commit', '-q', '-m', 'add the stone example')
  repo.git('branch', '-f', 'master', 'main')
  const bin = join(repo.claudeDir, 'bin')
  const fake = (name: string, body: string): void => {
    writeFileSync(join(bin, name), body)
    chmodSync(join(bin, name), 0o755)
  }
  fake('docker', '#!/bin/sh\nexit 0\n')
  fake('dotnet', '#!/bin/sh\nexit 0\n')
  fake('npm', `#!/bin/sh\nif [ "$2" = naming ] && [ -f renamed.txt ] && [ -f ${h}/naming-red ]; then echo "orderNo breaks naming.md"; exit 1; fi\nexit 0\n`)
  fake('gh', FAKE_GH(h))
  writeFileSync(join(h, 'agent.mjs'), `
import { appendFileSync, existsSync, writeFileSync } from 'node:fs'
const h = ${JSON.stringify(h)}
const prompt = process.env.FAKE_CLAUDE_PROMPT
const kind = prompt.split('\\n')[0]
appendFileSync(h + '/sessions', kind + '\\n')
if (/^Implement issue/.test(kind)) {
  writeFileSync('orders.txt', 'orders\\n')
  console.log('implemented')
} else if (/^Review (and fix|the work on issue)/.test(kind)) {
  console.log('Not fixed: the order total is computed twice in orders.txt, left because the issue did not ask.')
} else if (/^Fix the names/.test(kind)) {
  writeFileSync('renamed.txt', 'orderNo became orderNumber\\n')
  console.log('Renamed orderNo to orderNumber.\\n\\n## Hard to change after release\\n\\n- The JSON field order_no (wire).')
} else if (/^Review the completed run branch/.test(kind)) {
  if (existsSync(h + '/spec-review-fails')) process.exit(1)
  const long = existsSync(h + '/long-architecture') ? '\\n\\n' + 'The spec review is long. '.repeat(1500) : ''
  console.log('## Spec review\\n\\nThe spec asks for a receipt; nothing sends one.' + long)
} else if (/^Review the architecture/.test(kind)) {
  const long = existsSync(h + '/long-architecture') ? '\\n\\n' + 'The orders module is long. '.repeat(2000) : ''
  const huge = existsSync(h + '/huge-architecture') ? '\\n\\n\x60\x60\x60text\\n' + 'The orders module is huge.\\n'.repeat(6000) + '\x60\x60\x60' : ''
  console.log('## Architecture\\n\\n1. Orders module, Strong: the total lives in two places.' + long + huge)
} else if (/^Describe the change/.test(kind)) {
  writeFileSync(h + '/describe-prompt', prompt)
  console.log(DESCRIPTION)
} else if (/^Make the changes/.test(kind)) {
  writeFileSync(h + '/changes-prompt', prompt)
  writeFileSync('charged-once.txt', 'one tap, one charge\\n')
  console.log('## 1. Customers can be charged twice\\n\\nA test taps Order twice and sees one charge.')
} else if (/^Check every finding/.test(kind)) {
  writeFileSync(h + '/check-prompt', prompt)
  const findings = prompt.match(/\`([^\`]*findings\\.md)\`/)[1]
  writeFileSync(findings, '## Minor points\\n\\n1. The total is computed twice.\\n\\n## Not real\\n\\n1. "No receipt": the receipt is sent in orders.txt.\\n')
  console.log('<questions>\\n' + JSON.stringify([GAP]) + '\\n</questions>')
}
`.replace('GAP', JSON.stringify(STONE_GAP)).replace('DESCRIPTION', JSON.stringify(STONE_DESCRIPTION)).replace('RECORD_STARTED', JSON.stringify(join(repo.claudeDir, 'record-started'))))
  repo.scriptClaude({ sessions: [{ run: `node ${join(h, 'agent.mjs')}` }] })
  return repo
}

/**
 * A fake `gh` that keeps what GitHub would hold in `$HOME/github.json`: the pull requests and their
 * comments. Every call is logged to `$HOME/gh.jsonl`. With `$HOME/github.json` written before the
 * run, the run finds a PR and comments a previous run left.
 */
const FAKE_GH = (h: string): string => `#!/usr/bin/env node
const { appendFileSync, existsSync, readFileSync, writeFileSync } = require('node:fs')
const args = process.argv.slice(2)
appendFileSync(${JSON.stringify(join(h, 'gh.jsonl'))}, JSON.stringify(args) + '\\n')
const file = ${JSON.stringify(join(h, 'github.json'))}
const github = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : { prs: [], comments: [], nextComment: 1001 }
const save = () => writeFileSync(file, JSON.stringify(github, null, 2))
const flag = (name) => args[args.indexOf(name) + 1]
const field = () => { const f = args[args.indexOf('-f') + 1]; return f.slice(f.indexOf('=') + 1) }
const issues = github.issues ?? []
// A description from --body-file (a file, or stdin for "-") or --body. Files given with --attach are
// uploaded: one named in $HOME/gh-refuses is refused and nothing at all is posted, as gh does with a file
// too big; the others are kept in \`uploads\` and the description's ./<name> points at them. One named in
// $HOME/gh-loses fails while the rest is posted: its ./<name> stays, and gh ends with 1 after printing the URL.
let lost = false
const bodyFile = () => flag('--body-file') === '-' ? readFileSync(0, 'utf8') : readFileSync(flag('--body-file'), 'utf8')
const describe = () => {
  let body = args.includes('--body-file') ? bodyFile() : flag('--body')
  const attached = args.flatMap((a, i) => args[i - 1] === '--attach' ? [a.split('#')[0]] : [])
  const refuses = existsSync(${JSON.stringify(join(h, 'gh-refuses'))}) ? readFileSync(${JSON.stringify(join(h, 'gh-refuses'))}, 'utf8').split('\\n').filter(Boolean) : []
  for (const a of attached) {
    const name = a.split('/').at(-1)
    if (refuses.includes(name)) { console.error('failed to upload ' + a + ': file too large'); process.exit(1) }
  }
  const loses = existsSync(${JSON.stringify(join(h, 'gh-loses'))}) ? readFileSync(${JSON.stringify(join(h, 'gh-loses'))}, 'utf8').split('\\n').filter(Boolean) : []
  for (const a of attached) {
    const name = a.split('/').at(-1)
    if (loses.includes(name)) { lost = true; console.error('failed to upload ' + a); continue }
    const at = require('node:path').resolve(args.includes('--body-file') && flag('--body-file') !== '-' ? require('node:path').dirname(flag('--body-file')) : '.', a)
    github.uploads = { ...github.uploads, [name]: readFileSync(at, 'utf8') }
    const url = 'https://github.com/user-attachments/assets/' + name
    // A video becomes a bare link on its own line, which GitHub turns into a player.
    const ref = '](' + a + ')'
    body = body.includes(ref) ? body.split('\\n').map((line) => !line.includes(ref) ? line : name.endsWith('.mp4') ? url : line.replace(ref, '](' + url + ')')).join('\\n') : body + '\\n\\n' + url
  }
  return body
}
if (args[0] === 'repo' && args[1] === 'view') console.log('example/stone')
// An issue GitHub holds is printed as JSON, or as its title for \`--jq .title\`; any other is 'A spec'.
const viewed = issues.find((i) => i.number === Number(args[2]))
if (args[0] === 'issue' && args[1] === 'view') console.log(!viewed ? 'A spec' : args.includes('--jq') ? viewed.title : JSON.stringify(viewed))
if (args[0] === 'issue' && args[1] === 'list') console.log(JSON.stringify(issues.filter((i) => i.state === 'OPEN')))
if (args[0] === 'issue' && args[1] === 'create') {
  const number = Math.max(0, ...issues.map((i) => i.number)) + 1
  github.issues = [...issues, { number, title: flag('--title'), body: flag('--body'), state: 'OPEN' }]
  save()
  console.log('https://github.com/example/stone/issues/' + number)
}
if (args[0] === 'issue' && args[1] === 'edit') {
  if (args.includes('--title')) viewed.title = flag('--title')
  viewed.body = flag('--body-file') === '-' ? readFileSync(0, 'utf8') : flag('--body')
  save()
}
if (args[0] === 'pr' && args[1] === 'list') {
  console.log(JSON.stringify(github.prs.filter((pr) => pr.state === 'open' && pr.head === flag('--head')).map((pr) => ({ number: pr.number, url: 'https://github.com/example/stone/pull/' + pr.number }))))
}
if (args[0] === 'pr' && args[1] === 'create') {
  github.prs.push({ number: 7, head: flag('--head'), base: flag('--base'), state: 'open', isDraft: args.includes('--draft'), title: flag('--title'), body: describe() })
  save()
  console.log('https://github.com/example/stone/pull/7')
  if (lost) process.exit(1)
}
// A pull request is named by its number or its branch.
const named = () => github.prs.find((p) => String(p.number) === args[2] || p.head === args[2])
if (args[0] === 'pr' && args[1] === 'view') {
  const pr = named()
  if (!pr) process.exit(1)
  console.log(flag('--json') === 'url' ? 'https://github.com/example/stone/pull/' + pr.number : pr.body)
}
if (args[0] === 'pr' && args[1] === 'edit') {
  const pr = named()
  if (args.includes('--title')) pr.title = flag('--title')
  pr.body = describe()
  save()
  if (lost) { console.log('https://github.com/example/stone/pull/' + pr.number); process.exit(1) }
}
if (args[0] === 'pr' && args[1] === 'ready') { named().isDraft = false; save() }
if (args[0] === 'pr' && args[1] === 'merge') { named().state = 'merged'; save() }
if (args[0] === 'issue' && args[1] === 'edit') {
  const issue = issues.find((i) => i.number === Number(args[2]))
  if (args.includes('--title')) issue.title = flag('--title')
  if (args.includes('--body')) issue.body = flag('--body')
  save()
}
if (args[0] === 'issue' && args[1] === 'close') {
  github.closed = [...github.closed ?? [], Number(args[2])]
  const closing = issues.find((i) => i.number === Number(args[2]))
  if (closing) closing.state = 'CLOSED'
  save()
}
if (args[0] === 'api') {
  const method = args.includes('-X') ? flag('-X') : 'GET'
  const path = args.find((a) => a.startsWith('repos/'))
  // A map's tickets are its sub-issues, and what blocks a ticket is its blocked_by, as GitHub's REST API has them.
  const asRest = (i) => ({ id: 9000 + i.number, number: i.number, title: i.title, body: i.body, state: i.state.toLowerCase(), labels: (i.labels ?? []).map((l) => ({ name: l.name })) })
  const subIssues = path.match(/issues\\/(\\d+)\\/sub_issues(\\?.*)?$/)
  const blockedBy = path.match(/issues\\/(\\d+)\\/dependencies\\/blocked_by(\\?.*)?$/)
  if (method === 'GET' && subIssues) console.log(JSON.stringify(issues.filter((i) => i.parent === Number(subIssues[1])).map(asRest)))
  if (method === 'GET' && blockedBy) console.log(JSON.stringify((issues.find((i) => i.number === Number(blockedBy[1]))?.blockedBy ?? []).map((b) => asRest(issues.find((i) => i.number === b)))))
  if (subIssues || blockedBy) process.exit(0)
  const onPr = path.match(/issues\\/(\\d+)\\/comments$/)
  const one = path.match(/issues\\/comments\\/(\\d+)$/)
  if (method === 'GET' && onPr) for (const c of github.comments.filter((c) => c.pr === Number(onPr[1]))) console.log(JSON.stringify({ id: c.id, body: c.body }))
  if (method === 'POST' && onPr) { github.comments.push({ id: github.nextComment++, pr: Number(onPr[1]), body: field() }); save() }
  if (method === 'PATCH' && one) { github.comments.find((c) => c.id === Number(one[1])).body = field(); save() }
  if (method === 'DELETE' && one) { github.comments = github.comments.filter((c) => c.id !== Number(one[1])); save() }
}
`

/** What GitHub holds after a run, as the fake `gh` kept it. */
interface GitHub { uploads?: Record<string, string>, issues?: { number: number, title: string, body: string, state: string, labels?: { name: string }[], parent?: number, blockedBy?: number[] }[], prs: { number: number, head: string, base: string, state: string, isDraft: boolean, title: string, body: string }[], comments: { id: number, pr: number, body: string }[], nextComment: number, closed?: number[] }
const github = (repo: TestRepo): GitHub => JSON.parse(readFileSync(join(repo.home, 'github.json'), 'utf8')) as GitHub

const STONE_DESCRIPTION = [
  '## Summary',
  '',
  'Customers can now place an order.',
  '',
  '```diff',
  '- browse the menu',
  '+ browse the menu, then order',
  '```',
  '',
  '## Evidence',
  '',
  '- **Tests:** every check of the full gate passes.',
  '',
  '## Merge Danger',
  '',
  '**Door:** two-way. Undoing it is one revert.',
  '',
  '**Blast Radius:** small. Only the order screen changes.',
].join('\n')

const STONE_GAP = {
  title: 'Customers can be charged twice',
  summary: 'A second tap on Order sends the order again.',
  question: '**Today:** a second tap sends the order again.\n\n**Why it matters:** the customer pays twice.\n\nWhat should happen?',
  options: [
    { label: 'Ignore the second tap', explanation: 'One order, however often they tap.', diagram: ['Tap', 'Tap is ignored', 'One charge'] },
    { label: 'Leave it as it is', explanation: 'Two charges stay possible.', diagram: ['Tap', 'Tap', 'Two charges'], needs_no_work: true },
  ],
  recommended: 'Ignore the second tap',
  why: 'Nobody wants to pay twice.',
  diagram: ['Tap', 'Tap', 'Two charges'],
  explain_more: 'Like pressing a lift button twice: it should still come once. The spec agreed: one tap, one order.',
  label: 'fix before merging',
  can_skip: true,
  number: 1,
  evidence: [{ file: 'orders.txt', line: 1, quote: 'orders' }],
}

const RUN_ID = 'stone-412'

test('the Stone example fixes names before the other final reviews, and one checking session turns every finding into gaps for the PR', { timeout: 120_000 }, () => {
  const repo = stoneExampleRepo()
  const h = repo.home

  const r = repo.cli('start', 'stone', '--spec', '412')

  assert.equal(r.code, 4, r.stderr + r.stdout)
  const state = JSON.parse(repo.runFile(RUN_ID, 'state.json'))
  assert.equal(state.status, 'waiting', 'it waits for the gaps to be decided')
  assert.equal(state.reason, 'question')
  // The names were fixed first, and kept because the full gate stayed green.
  const finals = readFileSync(join(h, 'sessions'), 'utf8').split('\n').filter(Boolean).slice(-5).map((l) => l.split(' ').slice(0, 3).join(' '))
  assert.deepEqual(finals, ['Fix the names', 'Review the completed', 'Review the architecture', 'Check every finding', 'Describe the change'])
  assert.equal(repo.git('show', 'claude/project-stone-412:renamed.txt'), 'orderNo became orderNumber')
  // The checking session sees every report, what the item's own review did not fix, and the names hard to change.
  const prompt = readFileSync(join(h, 'check-prompt'), 'utf8')
  assert.match(prompt, /The spec asks for a receipt; nothing sends one\./)
  assert.match(prompt, /Orders module, Strong/)
  assert.match(prompt, /The JSON field order_no \(wire\)/)
  assert.match(prompt, /Leave it as it is/)
  assert.ok(prompt.includes(repo.runHome(RUN_ID)), 'the prompt names where the item reviews are kept')
  assert.match(repo.runFile(RUN_ID, 'reviews/101.md'), /Not fixed: the order total is computed twice/)
  // Its output is the gap list; the minor points and the findings that weren't real reach the PR.
  assert.deepEqual(JSON.parse(state.nodes.check_findings.output), [STONE_GAP])
  const { prs: [pr], comments: [first] } = github(repo)
  assert.match(pr.body, /- \[ \] \*\*1\. Customers can be charged twice\.\*\*/)
  assert.match(first.body, /The total is computed twice\./)
  assert.match(first.body, /"No receipt": the receipt is sent in orders\.txt\./)
})

test('in the Stone example, a red full gate undoes the renames, and a review that failed reaches the check and the PR as failed', { timeout: 120_000 }, () => {
  const repo = stoneExampleRepo()
  const h = repo.home
  writeFileSync(join(h, 'naming-red'), '')
  writeFileSync(join(h, 'spec-review-fails'), '')

  const r = repo.cli('start', 'stone', '--spec', '412')

  assert.equal(r.code, 4, r.stderr + r.stdout)
  const state = JSON.parse(repo.runFile(RUN_ID, 'state.json'))
  assert.equal(state.status, 'waiting')
  assert.equal(state.nodes.naming_gate.status, 'failed')
  assert.equal(repo.git('ls-tree', '--name-only', 'claude/project-stone-412').split('\n').includes('renamed.txt'), false, 'the renames are undone')
  assert.equal(repo.git('show', 'claude/project-stone-412:orders.txt'), 'orders', 'the Units\' work stays')
  const prompt = readFileSync(join(h, 'check-prompt'), 'utf8')
  assert.match(prompt, /renames were undone/)
  assert.match(prompt, /### Spec review — failed/)
  assert.match(prompt, /failed to run/)
  assert.match(github(repo).prs[0].body, /\*\*Failed to run:\*\* the spec review\./)
})

test('the Stone example\'s PR description has the parts of the approved format, in order, and no file names, line numbers or reports', { timeout: 120_000 }, () => {
  const repo = stoneExampleRepo()

  const r = repo.cli('start', 'stone', '--spec', '412')

  assert.equal(r.code, 4, r.stderr + r.stdout)
  const [pr] = github(repo).prs
  const body = pr.body
  const parts = [
    '**Not ready to merge: 1 gap needs your decision.**',
    '## Summary\n\nCustomers can now place an order.',
    '## Evidence',
    '## To do',
    '<details><summary><b>Settle them with Claude</b>',
    '## Merge Danger\n\n**Door:** two-way. Undoing it is one revert.',
    '<sub>Closes #412',
  ]
  assert.ok(body.startsWith(parts[0]), body)
  const at = parts.map((part) => body.indexOf(part))
  assert.ok(at.every((i) => i >= 0), `every part is there: ${JSON.stringify(at)}\n${body}`)
  assert.deepEqual([...at].sort((a, b) => a - b), at, 'the parts are in order')
  assert.doesNotMatch(body, /orders\.txt|:\d+\b|Orders module, Strong|The spec asks for a receipt|orderNo/)
})

test('in the Stone example\'s PR, each gap is one unticked checkbox, and Evidence names what nobody saw working, the review that failed and the number of minor points', { timeout: 120_000 }, () => {
  const repo = stoneExampleRepo()
  writeFileSync(join(repo.home, 'spec-review-fails'), '')

  const r = repo.cli('start', 'stone', '--spec', '412')

  assert.equal(r.code, 4, r.stderr + r.stdout)
  const body = github(repo).prs[0].body
  const toDo = body.slice(body.indexOf('## To do'), body.indexOf('<details>'))
  assert.equal(toDo, '## To do\n\n**Fix before merging**\n\n- [ ] **1. Customers can be charged twice.** A second tap on Order sends the order again.\n\n')
  const evidence = body.slice(body.indexOf('## Evidence'), body.indexOf('## To do'))
  assert.match(evidence, /- \*\*Tests:\*\* every check of the full gate passes\./)
  assert.match(evidence, /- \*\*Not seen working:\*\* nobody has used the app with this change\./)
  assert.match(evidence, /- \*\*Failed to run:\*\* the spec review\./)
  assert.match(evidence, /- \*\*Minor points:\*\* 1, in the first comment\./)
})

test('the Stone example\'s first comment is folded and holds each gap\'s evidence under its number, the minor points, the disproved findings and the full reports', { timeout: 120_000 }, () => {
  const repo = stoneExampleRepo()

  const r = repo.cli('start', 'stone', '--spec', '412')

  assert.equal(r.code, 4, r.stderr + r.stdout)
  const { comments } = github(repo)
  assert.equal(comments.length, 1)
  const [first] = comments
  assert.equal(first.pr, 7)
  const folds = [...first.body.matchAll(/<details><summary>(.*?)<\/summary>([\s\S]*?)<\/details>/g)].map((m) => ({ summary: m[1], text: m[2] }))
  assert.deepEqual(folds.map((f) => f.summary), [
    'Evidence for gap 1',
    '1 minor point',
    '1 finding that wasn\'t real',
    'Naming fix',
    'Spec review',
    'Architecture review',
  ])
  assert.match(folds[0].text, /\*\*1\. Customers can be charged twice\.\*\*/)
  assert.match(folds[0].text, /`orders\.txt:1`/)
  assert.match(folds[0].text, /> orders/)
  assert.match(folds[1].text, /1\. The total is computed twice\./)
  assert.match(folds[2].text, /1\. "No receipt": the receipt is sent in orders\.txt\./)
  assert.match(folds[3].text, /Renamed orderNo to orderNumber\./)
  assert.match(folds[4].text, /The spec asks for a receipt; nothing sends one\./)
  assert.match(folds[5].text, /1\. Orders module, Strong: the total lives in two places\./)
})

test('the Stone example\'s first comment continues in a second one when it is too long for GitHub', { timeout: 120_000 }, () => {
  const repo = stoneExampleRepo()
  writeFileSync(join(repo.home, 'long-architecture'), '')

  const r = repo.cli('start', 'stone', '--spec', '412')

  assert.equal(r.code, 4, r.stderr + r.stdout)
  const { comments } = github(repo)
  assert.equal(comments.length, 2)
  for (const c of comments) assert.ok(c.body.length <= 65_536, `a comment holds at most 65,536 characters: ${c.body.length}`)
  assert.match(comments[0].body, /Evidence for gap 1/)
  assert.match(comments[0].body, /continues in the next comment/)
  assert.match(comments[1].body, /<summary>Architecture review<\/summary>[\s\S]*Orders module, Strong[\s\S]*The orders module is long\./)
})

test('the Stone example cuts a report too long for one comment into parts, each in its own comment', { timeout: 120_000 }, () => {
  const repo = stoneExampleRepo()
  writeFileSync(join(repo.home, 'huge-architecture'), '')

  const r = repo.cli('start', 'stone', '--spec', '412')

  assert.equal(r.code, 4, r.stderr + r.stdout)
  const { comments } = github(repo)
  assert.ok(comments.length >= 3, `the report needs two comments of its own: ${comments.length}`)
  for (const c of comments) assert.ok(c.body.length <= 65_536, `a comment holds at most 65,536 characters: ${c.body.length}`)
  const all = comments.map((c) => c.body).join('\n')
  assert.match(all, /<summary>Architecture review, part 1 of 3<\/summary>[\s\S]*Orders module, Strong/)
  assert.match(all, /<summary>Architecture review, part 3 of 3<\/summary>/)
  assert.equal(all.split('The orders module is huge.').length - 1, 6000, 'no line of the report is lost at a cut')
  for (const c of comments) assert.equal((c.body.match(/^```/gm) ?? []).length % 2, 0, 'every code block opened in a comment is closed in it')
})

test('running the Stone example again updates the open PR and its first comment instead of adding new ones', { timeout: 120_000 }, () => {
  const repo = stoneExampleRepo()
  const h = repo.home
  writeFileSync(join(h, 'long-architecture'), '')
  assert.equal(repo.cli('start', 'stone', '--spec', '412').code, 4)
  const before = github(repo)
  assert.equal(before.comments.length, 2)
  // Someone answers on the PR; then the run is removed as `start` says, and run again with shorter reports.
  before.comments.push({ id: before.nextComment++, pr: 7, body: 'Looks good to me.' })
  writeFileSync(join(h, 'github.json'), JSON.stringify(before))
  const earlier = JSON.parse(repo.runFile(RUN_ID, 'state.json'))
  repo.git('worktree', 'remove', '--force', earlier.worktree)
  repo.git('branch', '-D', 'claude/project-stone-412')
  spawnSync('git', ['--git-dir', join(h, 'origin.git'), 'branch', '-D', 'claude/project-stone-412'])
  rmSync(repo.runHome(RUN_ID), { recursive: true })
  rmSync(join(h, 'long-architecture'))
  writeFileSync(join(h, 'gh.jsonl'), '')

  const r = repo.cli('start', 'stone', '--spec', '412')

  assert.equal(r.code, 4, r.stderr + r.stdout)
  const after = github(repo)
  assert.equal(after.prs.length, 1)
  assert.match(after.prs[0].body, /\*\*1\. Customers can be charged twice\.\*\*/)
  assert.deepEqual(after.comments.map((c) => c.id), [before.comments[0].id, before.comments[2].id], 'the first comment is kept, its second part removed, and the person\'s comment untouched')
  assert.notEqual(after.comments[0].body, before.comments[0].body)
  assert.match(after.comments[0].body, /<summary>Architecture review<\/summary>[\s\S]*Orders module, Strong/)
  assert.doesNotMatch(after.comments[0].body, /continues in the next comment|is long\./)
  assert.equal(after.comments[1].body, 'Looks good to me.')
  const calls = readFileSync(join(h, 'gh.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as string[])
  assert.ok(!calls.some((c) => c[1] === 'create' || c.includes('POST')), 'nothing new is added')
})

test('the Stone example opens its PR as a draft, asks for the gaps, makes the changes, and once the gate passed the PR leaves draft with the gap Fixed', { timeout: 120_000 }, () => {
  const repo = stoneExampleRepo()
  const h = repo.home

  const r = repo.cli('start', 'stone', '--spec', '412')

  assert.equal(r.code, 4, r.stderr + r.stdout)
  assert.equal(github(repo).prs[0].isDraft, true)
  const gaps = JSON.parse(repo.runFile(RUN_ID, 'questions/run/decide-1.json'))
  assert.equal(gaps.kind, 'gaps')
  assert.equal(gaps.prChecklist, true)

  const answers = join(repo.runHome(RUN_ID), 'answers', 'run')
  mkdirSync(answers, { recursive: true })
  writeFileSync(join(answers, 'decide-1.json'), JSON.stringify({ answers: ['Ignore the second tap'] }))
  const resumed = repo.cli('resume', RUN_ID)

  assert.equal(resumed.code, 4, resumed.stderr + resumed.stdout)
  assert.match(readFileSync(join(h, 'changes-prompt'), 'utf8'), /Customers can be charged twice[\s\S]*Ignore the second tap/)
  const state = JSON.parse(repo.runFile(RUN_ID, 'state.json'))
  assert.equal(state.nodes.changes_gate.status, 'done')
  const pushed = spawnSync('git', ['--git-dir', join(h, 'origin.git'), 'show', 'claude/project-stone-412:charged-once.txt'], { encoding: 'utf8' })
  assert.equal(pushed.stdout, 'one tap, one charge\n', 'the changes are pushed')
  const [pr] = github(repo).prs
  assert.equal(pr.isDraft, false)
  assert.match(pr.body, /- \[x\] \*\*1\. Customers can be charged twice\.\*\* A second tap on Order sends the order again\.\n {2}\*\*Fixed:\*\* Ignore the second tap/)
  const [approval] = JSON.parse(repo.runFile(RUN_ID, 'questions/run/merge_approval-1.json')).questions
  assert.deepEqual(approval.changes.made.map((m: { checked: string }) => m.checked), ['A test taps Order twice and sees one charge.'])
  assert.equal(approval.changes.made[0].code, 'https://github.com/example/stone/pull/7/files')
})

test('Merge in the Stone example brings in the latest master, merges the PR, closes the spec and its issues, and the run finishes', { timeout: 120_000 }, () => {
  const repo = stoneExampleRepo()
  const h = repo.home
  assert.equal(repo.cli('start', 'stone', '--spec', '412').code, 4)
  const answers = join(repo.runHome(RUN_ID), 'answers', 'run')
  mkdirSync(answers, { recursive: true })
  writeFileSync(join(answers, 'decide-1.json'), JSON.stringify({ answers: ['Leave it as it is'] }))
  assert.equal(repo.cli('resume', RUN_ID).code, 4)
  repo.write('news.txt', 'news on master\n')
  repo.git('add', '-A')
  repo.git('commit', '-q', '-m', 'news on master')
  repo.git('push', '-q', 'origin', 'HEAD:master')

  writeFileSync(join(answers, 'merge_approval-1.json'), JSON.stringify({ answers: ['Yes'] }))
  const r = repo.cli('resume', RUN_ID)

  assert.equal(r.code, 0, r.stderr + r.stdout)
  const pushed = spawnSync('git', ['--git-dir', join(h, 'origin.git'), 'show', 'claude/project-stone-412:news.txt'], { encoding: 'utf8' })
  assert.equal(pushed.stdout, 'news on master\n', 'the latest master is brought in')
  const calls = readFileSync(join(h, 'gh.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as string[])
  assert.deepEqual(calls.filter((c) => c[1] === 'merge'), [['pr', 'merge', 'claude/project-stone-412', '--merge']])
  assert.equal(github(repo).prs[0].state, 'merged')
  assert.deepEqual([...new Set(github(repo).closed)].sort(), [101, 412])
})

const GUIDED = join(dirname(fileURLToPath(import.meta.url)), '..', 'guided')

const GUIDED_PLAN = {
  // The planning agent writes a spec number of its own; a run that starts without a spec ignores it.
  spec: { number: 40, title: 'Spec: export orders', body: '## Problem Statement\n\nCustomers can\'t take their orders with them.' },
  summary: 'Customers can export their orders as a CSV file.',
  issues: [
    { id: 'csv', title: 'Orders as CSV', body: '## What to build\n\nThe orders as CSV.', depends_on: [] as string[] },
    { id: 'button', title: 'Export button', body: '## What to build\n\nA button that downloads them.', depends_on: ['csv'] },
  ],
  test_paths: [
    { id: 'export', title: 'Export your orders', needs: 'Signed in as the test customer, with two orders.', steps: [{ do: 'Open Orders, then tap Export', see: 'A CSV file with two rows' }] },
    { id: 'empty', title: 'Export without orders', needs: 'Signed in as a new customer.', steps: [{ do: 'Open Orders', see: 'No Export button' }] },
  ],
  test_setup: { file: '.project-flow/test-setup.md', text: '# Test setup\n\nBackend: `npm run dev`, on http://localhost:8080.\nLogin: test@example.com / test1234.\n' },
}

/**
 * A repo for the guided flow: with code and checks of its own (which pass), or without any code yet,
 * where the gates are as shipped; and spec #40 without issues on a fake GitHub. Every agent session plays `agent.mjs`, chosen by
 * the first words of its prompt; the plan has two new issues, the second waiting for the first.
 */
function guidedRepo({ hasCode = true, plan = GUIDED_PLAN as typeof GUIDED_PLAN & { no_test_paths?: string } } = {}): TestRepo {
  const repo = new TestRepo()
  const h = repo.home
  if (hasCode) {
    repo.write('.project-flow/checks.json', JSON.stringify({ checks: [{ id: 'gate', run: 'true' }] }))
    repo.write('app.txt', 'the app\n')
    repo.git('add', '-A')
    repo.git('commit', '-q', '-m', 'an app')
  }
  repo.addRemote()
  repo.fakeSimulator()
  const bin = join(repo.claudeDir, 'bin')
  writeFileSync(join(bin, 'gh'), FAKE_GH(h))
  chmodSync(join(bin, 'gh'), 0o755)
  writeFileSync(join(h, 'github.json'), JSON.stringify({
    issues: [{ number: 40, title: 'Spec: export orders', body: 'Customers can export their orders as a CSV file.', state: 'OPEN' }],
    prs: [], comments: [], nextComment: 1001,
  }))
  writeFileSync(join(h, 'agent.mjs'), `
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
const h = ${JSON.stringify(h)}
const prompt = process.env.FAKE_CLAUDE_PROMPT
const kind = prompt.split('\\n')[0]
appendFileSync(h + '/sessions', kind + '\\n')
if (/^Find the commands/.test(kind)) {
  writeFileSync(h + '/finding-checks', prompt.match(/\`([^\`]*checks\\.json)\`/)[1])
  console.log('Found one.\\n<questions>\\n' + JSON.stringify([{ title: 'Your checks', question: 'After each piece of work I would run these.', options: [{ label: 'Yes, use these', explanation: 'make test' }], recommended: 'Yes, use these', why: 'CI runs them.' }]) + '\\n</questions>')
} else if (existsSync(h + '/finding-checks') && /answered your questions/.test(prompt)) {
  writeFileSync(readFileSync(h + '/finding-checks', 'utf8'), JSON.stringify({ checks: [{ id: 'test', run: 'echo checked >> ' + h + '/checks-ran', timeout: '5m' }] }))
  rmSync(h + '/finding-checks')
  console.log('One check.\\n<finished/>')
} else if (/^Settle how the screens/.test(kind) && existsSync(h + '/prototype-picked')) {
  // A prototype the user picked while planning is the design: the session keeps it in the run home, and asks nothing.
  const designPath = prompt.match(/\`([^\`]*design\\.json)\`/)[1]
  mkdirSync(dirname(designPath) + '/designs/prototype', { recursive: true })
  writeFileSync(dirname(designPath) + '/designs/prototype/orders.html', '<html>the prototype</html>')
  writeFileSync(designPath, JSON.stringify({ screens: [{ id: 'orders', title: 'Orders', file: dirname(designPath) + '/designs/prototype/orders.html', from: 'picked' }] }))
  console.log('orders: the prototype.\\n<finished/>')
} else if (/^Settle how the screens/.test(kind) && !(PLAN).screens) {
  writeFileSync(prompt.match(/\`([^\`]*design\\.json)\`/)[1], JSON.stringify({ screens: [] }))
  console.log('No screen changes.\\n<finished/>')
} else if (/^Settle how the screens/.test(kind) && !prompt.includes('\\n[]\\n')) {
  // Something was attached at the start: nothing is asked, and the screen it doesn't show is drawn to match.
  const designPath = prompt.match(/\`([^\`]*design\\.json)\`/)[1]
  mkdirSync(dirname(designPath) + '/designs/drawn', { recursive: true })
  writeFileSync(dirname(designPath) + '/designs/drawn/orders.html', '<html>drawn to match</html>')
  writeFileSync(designPath, JSON.stringify({ screens: [{ id: 'orders', title: 'Orders', file: dirname(designPath) + '/designs/drawn/orders.html', from: 'drawn' }] }))
  console.log('Drawn.\\n<finished/>')
} else if (/^Settle how the screens/.test(kind)) {
  // Three versions in the run home, each a page to open in the browser, and the pick asked as a round.
  const designs = prompt.match(/\`([^\`]*\\/designs)\`/)[1]
  writeFileSync(h + '/design-path', prompt.match(/\`([^\`]*design\\.json)\`/)[1])
  writeFileSync(h + '/designing', designs)
  const versions = ['a', 'b', 'c'].map((v) => {
    mkdirSync(designs + '/round-1/' + v, { recursive: true })
    writeFileSync(designs + '/round-1/' + v + '/orders.html', '<html>version ' + v + '</html>')
    return designs + '/round-1/' + v + '/orders.html'
  })
  console.log('Three versions.\\n<questions>\\n' + JSON.stringify([{ title: 'Design', question: 'Which version of Orders?', options: ['A', 'B', 'C'].map((label) => ({ label, explanation: 'Version ' + label })), attachments: versions }]) + '\\n</questions>')
} else if (existsSync(h + '/designing') && /answered your questions/.test(prompt)) {
  const designs = readFileSync(h + '/designing', 'utf8')
  writeFileSync(readFileSync(h + '/design-path', 'utf8'), JSON.stringify({ screens: [{ id: 'orders', title: 'Orders', file: designs + '/round-1/b/orders.html', from: 'picked' }] }))
  rmSync(h + '/designing')
  console.log('orders: version B, an Export button above the list.\\n<finished/>')
} else if (/^Suggest how to plan/.test(kind)) {
  console.log('A small idea.\\n<questions>\\n' + JSON.stringify([SUGGESTION]) + '\\n</questions>')
} else if (/^Chart the map/.test(kind)) {
  // Charting creates the map and its tickets on GitHub, and says which issue the map is.
  const github = JSON.parse(readFileSync(h + '/github.json', 'utf8'))
  const map = Math.max(...github.issues.map((i) => i.number)) + 1
  github.issues.push({ number: map, title: 'Map: export orders', body: '## Destination\\n\\nA spec.\\n\\n## Decisions so far\\n', state: 'OPEN', labels: [{ name: 'wayfinder:map' }] })
  for (const [k, title, kind, blockedBy] of TICKETS) github.issues.push({ number: map + k, title, body: '## Question\\n\\n' + title, state: 'OPEN', labels: [{ name: 'wayfinder:' + kind }], parent: map, blockedBy: blockedBy.map((b) => map + b) })
  writeFileSync(h + '/github.json', JSON.stringify(github, null, 2))
  writeFileSync(prompt.match(/\`([^\`]*map\\.json)\`/)[1], JSON.stringify({ map }))
  console.log('Charted.\\n<finished/>')
} else if (/^Work on ticket #(\\d+)/.test(kind)) {
  // A session resolves its ticket: it closes it, notes the decision on the map, and may add a ticket.
  const n = Number(kind.match(/#(\\d+)/)[1])
  // Tickets are settled at the same time: one session at a time changes the fake GitHub, whole.
  for (;;) try { mkdirSync(h + '/github.lock'); break } catch { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10) }
  const github = JSON.parse(readFileSync(h + '/github.json', 'utf8'))
  const ticket = github.issues.find((i) => i.number === n)
  const map = github.issues.find((i) => i.number === ticket.parent)
  ticket.state = 'CLOSED'
  map.body += '- [' + ticket.title + '](https://github.com/example/stone/issues/' + n + '): decided ' + n + '\\n'
  if (existsSync(h + '/adds-' + n)) github.issues.push({ ...JSON.parse(readFileSync(h + '/adds-' + n, 'utf8')), state: 'OPEN', parent: map.number })
  writeFileSync(h + '/github.json.tmp', JSON.stringify(github, null, 2))
  renameSync(h + '/github.json.tmp', h + '/github.json')
  rmSync(h + '/github.lock', { recursive: true })
  console.log('decided ' + n + '\\n<finished/>')
} else if (/^Grill the user/.test(kind) && existsSync(h + '/grill-suggests-map')) {
  // The idea turns out bigger than one session: the grilling suggests a map, with a button.
  writeFileSync(h + '/grilling', '')
  console.log('This is bigger than it looked.\\n<questions>\\n' + JSON.stringify([{ title: 'Plan on a map?', question: 'Exports touch billing, privacy and the admin panel. Plan it on a map?', options: [{ label: 'On a map', explanation: 'One ticket per decision.' }, { label: 'Keep grilling', explanation: 'Go on here.' }], recommended: 'On a map', why: 'Three areas, each with its own decisions.' }]) + '\\n</questions>')
} else if (/^The user answered your questions/.test(kind) && existsSync(h + '/grilling')) {
  rmSync(h + '/grilling')
  console.log((/On a map/.test(prompt) ? 'On a map\\n' : '') + 'Settled so far: customers get a CSV file.\\n<finished/>')
} else if (/^Grill the user/.test(kind)) {
  console.log('Settled: customers get a CSV file of all their orders.\\n<finished/>')
} else if (/^Make the plan/.test(kind) || /Build this plan\\?/.test(prompt) || /^The user answered your questions/.test(kind)) {
  // A change asked for at the plan comes back to the same session, which knows where its plan is.
  if (/^Make the plan/.test(kind)) writeFileSync(h + '/plan-path', prompt.match(/\`([^\`]*plan\\.json)\`/)[1])
  if (/^Make the plan/.test(kind) && existsSync(h + '/asks-first')) {
    console.log('Two things are open.\\n<questions>\\n' + JSON.stringify(ROUND) + '\\n</questions>')
  } else {
    const plan = PLAN
    if (/Split the button/.test(prompt)) plan.issues.push({ id: 'icon', title: 'Export icon', body: 'An icon.', depends_on: ['button'] })
    if (/Drop the button/.test(prompt)) plan.issues = [{ ...plan.issues[0], title: 'Orders as a CSV file' }]
    writeFileSync(readFileSync(h + '/plan-path', 'utf8'), JSON.stringify(plan))
    console.log('Two issues: the CSV, then the button.\\n<finished/>')
  }
} else if (/^Implement issue #(\\d+)/.test(kind)) {
  const n = kind.match(/#(\\d+)/)[1]
  // An issue with a correction-<n>.json finds that the plan can't work, decides, and writes it down.
  if (existsSync(h + '/correction-' + n + '.json')) {
    const correctionPath = prompt.match(/\`([^\`]*plan-corrections\\/\\d+\\.json)\`/)[1]
    mkdirSync(dirname(correctionPath), { recursive: true })
    writeFileSync(correctionPath, readFileSync(h + '/correction-' + n + '.json', 'utf8'))
    writeFileSync('issue-' + n + '.txt', 'built another way\\n')
    console.log('implemented another way')
  } else {
    // With $HOME/builds-skeleton, the first issue makes the shipped gates work, as an npm project of its own.
    if (n === '41' && existsSync(h + '/builds-skeleton')) {
      writeFileSync('package.json', JSON.stringify({ name: 'shop', version: '1.0.0', scripts: { gate: 'echo gate >> ' + h + '/gate-runs' } }))
      writeFileSync('package-lock.json', JSON.stringify({ name: 'shop', version: '1.0.0', lockfileVersion: 3, requires: true, packages: { '': { name: 'shop', version: '1.0.0' } } }))
      writeFileSync('.gitignore', 'node_modules/\\n')
    }
    writeFileSync('issue-' + n + '.txt', existsSync('news.txt') ? 'built on the latest main\\n' : 'built\\n')
    // The plan turned out wrong while the button was built: its test path changes with it.
    if (n === '42' && existsSync(h + '/plan-changes')) {
      const planPath = readFileSync(h + '/plan-path', 'utf8')
      const plan = JSON.parse(readFileSync(planPath, 'utf8'))
      plan.test_paths[0].steps = [{ do: 'Open Orders, then tap Export', see: 'A choice between CSV and PDF' }]
      writeFileSync(planPath, JSON.stringify(plan))
    }
    console.log('implemented\\n<finished/>')
  }
} else if (/^Read the test setup/.test(kind)) {
  writeFileSync(process.env.PROJECT_FLOW_TEST_DIR + '/start.json', JSON.stringify({ build: 'mkdir -p build/Shop.app', app: 'build/Shop.app', bundle: 'com.example.shop' }))
  console.log('The app builds with xcodebuild.')
} else if (/^Walk one test path/.test(kind)) {
  // Exporting shows an empty file, 4 seconds into the video; the new customer can't be tried, as the simulator lost its network.
  const startedAt = Number(readFileSync(RECORD_STARTED, 'utf8')) + 4
  if (existsSync(h + '/design-gap') && /Export your orders/.test(prompt)) {
    // The heading differs from the design: the session keeps the app's screenshot and its picture of the design.
    writeFileSync(process.env.PROJECT_FLOW_TEST_DIR + '/heading.png', 'the app')
    writeFileSync(process.env.PROJECT_FLOW_TEST_DIR + '/heading-design.png', 'the design')
    writeFileSync(process.env.PROJECT_FLOW_TEST_DIR + '/report.json', JSON.stringify({ steps: [{ step: 1, result: 'mismatch', retried: true, started_at: startedAt }], mismatches: [{ step: 1, kind: 'differs-from-design', expected: 'The heading Your orders', seen: 'The heading Orders', screenshot: 'heading.png', design: 'orders.html', design_screenshot: 'heading-design.png' }] }))
    console.log('Walked.')
    process.exit(0)
  }
  // Walked again after the changes, the export works, unless $HOME/still-wrong says otherwise.
  const isAgain = /The user already decided this/.test(prompt)
  const still = { step: 1, kind: 'does-not-work', expected: 'One charge', seen: 'Two charges', gap: 1 }
  // Walked with its issue, the export is wrong until its implement session was sent back as often as $HOME/early-red says.
  if (/Only part of the app is built/.test(prompt)) {
    const reds = existsSync(h + '/early-red') ? Number(readFileSync(h + '/early-red', 'utf8')) : 0
    if (reds) writeFileSync(h + '/early-red', String(reds - 1))
    writeFileSync(process.env.PROJECT_FLOW_TEST_DIR + '/report.json', JSON.stringify({ steps: [{ step: 1, result: reds ? 'mismatch' : 'passed', started_at: startedAt }], mismatches: reds ? [{ step: 1, kind: 'does-not-work', expected: 'A CSV file', seen: 'A blank page' }] : [] }))
    console.log('Walked.')
    process.exit(0)
  }
  const report = isAgain ? { steps: [{ step: 1, result: existsSync(h + '/still-wrong') ? 'mismatch' : 'passed', retried: false, started_at: startedAt }], mismatches: existsSync(h + '/still-wrong') && /Export your orders/.test(prompt) ? [still] : [] }
    : /Export your orders/.test(prompt)
    ? { steps: [{ step: 1, result: 'mismatch', retried: true, started_at: startedAt }], mismatches: [{ step: 1, kind: 'does-not-work', expected: 'A CSV file with two rows', seen: 'An empty CSV file', screenshot: 'export.png' }] }
    : { steps: [{ step: 1, result: 'not-tested', retried: false, not_tested_because: 'the simulator lost its network' }], mismatches: [] }
  writeFileSync(process.env.PROJECT_FLOW_TEST_DIR + '/report.json', JSON.stringify(report))
  console.log('Walked.')
} else if (/^Make the changes/.test(kind)) {
  writeFileSync('charged-once.txt', 'one tap, one charge\\n')
  console.log('## 1. Customers can be charged twice\\n\\nA test taps Order twice.')
} else if (/^Check every finding/.test(kind)) {
  writeFileSync(prompt.match(/\`([^\`]*findings\\.md)\`/)[1], '## Minor points\\n\\nNone.\\n')
  // With $HOME/design-gap, the tester's heading that differs from the design is the gap, its screenshot the evidence.
  const screenshot = existsSync(h + '/design-gap') && prompt.match(/"screenshot":"([^"]*heading\\.png)"/)[1]
  // With $HOME/gap-seen, the tester saw the gap; with $HOME/strong-gap, the architecture review found it.
  const stoneGap = { ...GAP, ...existsSync(h + '/gap-seen') && { mismatches: [{ path: 'export', step: 1 }] },
    ...existsSync(h + '/strong-gap') && { architecture: { before: 'flowchart LR\\n  a["Orders"] --> b["Payments"]', after: 'flowchart LR\\n  a["Orders"] --> c["Checkout"] --> b["Payments"]' } } }
  const gap = screenshot ? { ...stoneGap, title: 'The orders have the wrong heading', summary: 'The heading says Orders, not Your orders.', evidence: [{ file: screenshot, line: 1, quote: 'Export your orders: expected Your orders, seen Orders' }] } : stoneGap
  console.log('<questions>\\n' + JSON.stringify([gap]) + '\\n</questions>')
} else if (/^Describe the change/.test(kind)) {
  console.log(DESCRIPTION)
} else {
  console.log('Nothing to report.')
}
`.replace('SUGGESTION', JSON.stringify(PLANNING_SUGGESTION)).replace('TICKETS', JSON.stringify(MAP_TICKETS)).replaceAll('PLAN', JSON.stringify(plan)).replace('ROUND', JSON.stringify(PLANNING_ROUND)).replace('GAP', JSON.stringify(STONE_GAP)).replace('DESCRIPTION', JSON.stringify(STONE_DESCRIPTION)).replace('RECORD_STARTED', JSON.stringify(join(repo.claudeDir, 'record-started'))))
  repo.scriptClaude({ sessions: [{ run: `node ${join(h, 'agent.mjs')}` }] })
  return repo
}

/** The tickets the charting session puts on the map, by how far their number is from the map's: title, kind, and the tickets that block them. */
const MAP_TICKETS = [
  [1, 'Who can export?', 'grilling', []],
  [2, 'Which file format?', 'research', []],
  [3, 'Allow exports in the admin panel', 'task', [1]],
]

/** How the AI suggests to plan a small idea: plain grilling, with a map as the other button. */
const PLANNING_SUGGESTION = {
  title: 'How to plan', question: 'This idea fits in one session. How do you want to plan it?',
  options: [{ label: 'On a map', explanation: 'Sessions on GitHub tickets, one decision each.' }, { label: 'Plain grilling', explanation: 'One session asks until nothing is open.' }],
  recommended: 'Plain grilling', why: 'Exporting orders is one decision deep.',
}

/** The round the planning session asks first, when `$HOME/asks-first` is there. */
const PLANNING_ROUND = {
  questions: [{
    title: 'Format', question: 'Which file do customers get?',
    options: [{ label: 'CSV', explanation: 'Opens in every spreadsheet.' }, { label: 'Excel', explanation: 'Keeps formatting.' }],
    recommended: 'CSV', why: 'It opens everywhere.',
  }],
  decided: ['The file is named orders.csv'],
}

const GUIDED_RUN = 'guided-40'

/** Answers a question of the guided run as the helper does: a file in its run home. */
function answerGuided(repo: TestRepo, question: string, body: unknown): void {
  const answers = join(repo.runHome(GUIDED_RUN), 'answers', 'run')
  mkdirSync(answers, { recursive: true })
  writeFileSync(join(answers, `${question}.json`), JSON.stringify(body))
}

const sessionsOf = (repo: TestRepo): string[] => existsSync(join(repo.home, 'sessions')) ? readFileSync(join(repo.home, 'sessions'), 'utf8').split('\n').filter(Boolean) : []

test('the guided flow plans a spec without issues, puts its issues on GitHub before it shows the plan, and builds nothing before the approval', { timeout: 120_000 }, () => {
  const repo = guidedRepo()

  const r = repo.cli('start', 'guided', '--start', '40')

  assert.equal(r.code, 4, r.stderr + r.stdout)
  const asked = JSON.parse(repo.runFile(GUIDED_RUN, 'questions/run/approve_plan-1.json'))
  assert.equal(asked.kind, 'plan')
  assert.equal(asked.questions[0].plan.summary, 'Customers can export their orders as a CSV file.')
  assert.deepEqual(asked.questions[0].plan.issues.map((i: { title: string }) => i.title), ['Orders as CSV', 'Export button'])
  assert.deepEqual(asked.questions[0].plan.issues.map((i: { number: number }) => i.number), [41, 42])
  assert.equal(asked.questions[0].plan.spec.number, 40)
  assert.deepEqual(sessionsOf(repo).map((s) => s.split(' ').slice(0, 3).join(' ')), ['Settle how the', 'Make the plan'])
  const [spec, csv, button] = github(repo).issues!
  assert.deepEqual([spec.number, spec.body], [40, 'Customers can export their orders as a CSV file.'], 'the spec that exists keeps its text')
  assert.deepEqual([csv.number, csv.title, button.number, button.title], [41, 'Orders as CSV', 42, 'Export button'])
  assert.match(csv.body, /## Parent\n\n#40/)
  assert.match(csv.body, /## Blocked by\n\nNone/)
  assert.match(button.body, /## Blocked by\n\n- #41/)
  assert.equal(repo.git('branch', '--list', 'project-flow/*-41'), '', 'nothing is built')
})

test('a change asked for at the plan goes back to the plan, which is shown again with the change', { timeout: 120_000 }, () => {
  const repo = guidedRepo()
  assert.equal(repo.cli('start', 'guided', '--start', '40').code, 4)

  answerGuided(repo, 'approve_plan-1', { answers: ['No'], comment: 'Export button: Split the button from its icon.' })
  const r = repo.cli('resume', GUIDED_RUN)

  assert.equal(r.code, 4, r.stderr + r.stdout)
  const asked = JSON.parse(repo.runFile(GUIDED_RUN, 'questions/run/approve_plan-2.json'))
  assert.deepEqual(asked.questions[0].plan.issues.map((i: { title: string }) => i.title), ['Orders as CSV', 'Export button', 'Export icon'])
  assert.equal(sessionsOf(repo).length, 3, 'the design is not settled again')
  assert.deepEqual(github(repo).issues!.map((i) => i.title), ['Spec: export orders', 'Orders as CSV', 'Export button', 'Export icon'], 'the issue the change added is created, and none twice')
  assert.match(github(repo).issues![3].body, /## Blocked by\n\n- #42/)
})

test('approved and started later, the guided flow waits to be started, then builds the issues it created', { timeout: 120_000 }, () => {
  const repo = guidedRepo()
  assert.equal(repo.cli('start', 'guided', '--start', '40').code, 4)

  answerGuided(repo, 'approve_plan-1', { answers: ['Later'] })
  const later = repo.cli('resume', GUIDED_RUN)

  assert.equal(later.code, 4, later.stderr + later.stdout)
  assert.equal(repo.runFileExists(GUIDED_RUN, 'questions/run/start_build-1.json'), true)
  assert.equal(JSON.parse(repo.runFile(GUIDED_RUN, 'state.json')).nodes.build.status, 'pending')

  answerGuided(repo, 'start_build-1', { answers: ['Start'] })
  const started = repo.cli('resume', GUIDED_RUN)

  assert.equal(started.code, 4, started.stderr + started.stdout)
  assert.deepEqual(Object.keys(JSON.parse(repo.runFile(GUIDED_RUN, 'state.json')).nodes.build.items).sort(), ['41', '42'])
  assert.equal(github(repo).issues!.length, 3, 'no issue is created twice')
})

test('a small spec goes from the issue to a merged PR in the guided flow: the latest main and the gates before the first issue', { timeout: 180_000 }, () => {
  const repo = guidedRepo()
  const h = repo.home
  assert.equal(repo.cli('start', 'guided', '--start', '40').code, 4)
  repo.pushToRemote('main', 'news.txt', 'news on main\n')

  answerGuided(repo, 'approve_plan-1', { answers: ['Yes'] })
  const built = repo.cli('resume', GUIDED_RUN)

  assert.equal(built.code, 4, built.stderr + built.stdout)
  const state = JSON.parse(repo.runFile(GUIDED_RUN, 'state.json'))
  assert.equal(state.nodes.baseline.status, 'done')
  assert.deepEqual(Object.keys(state.nodes.build.items).sort(), ['41', '42'])
  const branch = 'project-flow/guided-40'
  assert.equal(repo.git('show', `${branch}:issue-41.txt`), 'built on the latest main')
  assert.equal(repo.git('show', `${branch}:issue-42.txt`), 'built on the latest main')
  const events = repo.runFile(GUIDED_RUN, 'events.log')
  assert.ok(events.indexOf('baseline#1') < events.indexOf('implement#1'), 'the gates run before the first issue')
  assert.equal(github(repo).prs[0].isDraft, true)

  answerGuided(repo, 'decide-1', { answers: ['Leave it as it is'] })
  assert.equal(repo.cli('resume', GUIDED_RUN).code, 4)
  answerGuided(repo, 'merge_approval-1', { answers: ['Yes'] })
  const merged = repo.cli('resume', GUIDED_RUN)

  assert.equal(merged.code, 0, merged.stderr + merged.stdout)
  assert.equal(github(repo).prs[0].state, 'merged')
  assert.deepEqual([...new Set(github(repo).closed)].sort(), [40, 41, 42])
  assert.equal(JSON.parse(repo.runFile(GUIDED_RUN, 'state.json')).status, 'finished')
  assert.ok(readFileSync(join(h, 'gh.jsonl'), 'utf8').includes('"merge"'))
})

test('in a repo without code, the guided flow as shipped skips the gates before the first issue, which makes them work for the ones after it', { timeout: 180_000 }, () => {
  const repo = guidedRepo({ hasCode: false })
  writeFileSync(join(repo.home, 'builds-skeleton'), '')
  assert.equal(repo.cli('start', 'guided', '--start', '40').code, 4)

  answerGuided(repo, 'approve_plan-1', { answers: ['Yes'] })
  const r = repo.cli('resume', GUIDED_RUN)

  assert.equal(r.code, 4, r.stderr + r.stdout)
  const state = JSON.parse(repo.runFile(GUIDED_RUN, 'state.json'))
  assert.equal(state.nodes.baseline.status, 'skipped')
  assert.equal(state.nodes.build.status, 'done')
  assert.equal(repo.runFileExists(GUIDED_RUN, 'questions/run/decide-1.json'), true)
  // Each of the two issues passes the gates once built, once reviewed and once merged.
  assert.equal(readFileSync(join(repo.home, 'gate-runs'), 'utf8').split('\n').filter(Boolean).length, 6)
})

test('in a repo without code, a first issue that builds no skeleton fails the shipped gates', { timeout: 180_000 }, () => {
  const repo = guidedRepo({ hasCode: false })
  assert.equal(repo.cli('start', 'guided', '--start', '40').code, 4)

  answerGuided(repo, 'approve_plan-1', { answers: ['Yes'] })
  repo.cli('resume', GUIDED_RUN)

  const state = JSON.parse(repo.runFile(GUIDED_RUN, 'state.json'))
  assert.equal(state.nodes.baseline.status, 'skipped')
  assert.equal(state.nodes.build.status, 'failed')
  assert.equal(github(repo).prs.length, 0)
})

test('the guided flow loads with its own prompts and scripts, and its dry run walks from the spec to the merge', { timeout: 120_000 }, () => {
  const repo = guidedRepo()

  const r = repo.cli('start', 'guided', '--start', '40', '--dry-run')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  assert.match(r.stdout, /RUN\s+run\s+read_start/)
  assert.match(r.stdout, /STUBBED\s+run\s+plan\s+agent prompt:\n\s+Make the plan for what the user wants to build/)
  assert.match(r.stdout, /STUBBED\s+run\s+approve_plan\s+ask: Build this plan\? · taken as approved/)
  assert.match(r.stdout, /STUBBED\s+run\s+baseline\s+gate full/)
  assert.match(r.stdout, /STUBBED\s+run\s+merge_approval\s+ask: Merge these changes\? · taken as approved/)
  assert.deepEqual(repo.claudeSessions(), [])
  assert.equal(github(repo).issues!.length, 1)
})

/** A plan in which the button finds the plan wrong after the CSV is merged; the docs need only the CSV, and the icon waits for the button. */
const WRONG_PLAN = {
  ...GUIDED_PLAN,
  issues: [
    { id: 'csv', title: 'Orders as CSV', body: '## What to build\n\nThe orders as CSV.', depends_on: [] as string[] },
    { id: 'button', title: 'Export button', body: '## What to build\n\nA button that downloads them.', depends_on: ['csv'] },
    { id: 'icon', title: 'Export icon', body: '## What to build\n\nAn icon on the button.', depends_on: ['button'] },
    { id: 'docs', title: 'Export docs', body: '## What to build\n\nA help page.', depends_on: ['csv'] },
  ],
}

test('in the guided flow, an issue that finds the plan wrong decides by itself: nothing is asked, the issues not yet built take the new text, a merged one stays, and the PR says what was decided', { timeout: 240_000 }, () => {
  const repo = guidedRepo({ plan: WRONG_PLAN })
  writeFileSync(join(repo.home, 'correction-42.json'), JSON.stringify({
    why: 'The orders are too big to download from a button, so they are sent as a link by email.',
    less: 'The file does not open at once.',
    spec: 'Customers can export their orders, sent to them as a link by email.',
    issues: [
      { number: 41, title: 'Orders as a link by email', body: '## What to build\n\nThe CSV made in the background, and a link to it sent by email.' },
      { number: 42, title: 'Export button', body: '## What to build\n\nA button that sends the link.' },
      { number: 43, title: 'Export icon', body: '## What to build\n\nAn envelope icon on the button.' },
    ],
  }))
  assert.equal(repo.cli('start', 'guided', '--start', '40').code, 4)
  const before = github(repo).issues!.find((i) => i.number === 41)!.body
  answerGuided(repo, 'approve_plan-1', { answers: ['Yes'] })
  const r = repo.cli('resume', GUIDED_RUN)

  assert.equal(r.code, 4, r.stderr + r.stdout)
  const state = JSON.parse(repo.runFile(GUIDED_RUN, 'state.json'))
  assert.equal(state.nodes.decide.status, 'asking', 'the first question after the plan is about the gaps')
  assert.equal(repo.runFileExists(GUIDED_RUN, 'questions/42'), false)
  const implement = repo.claudeSessions().find((s) => /^Implement issue #42/.test(s.prompt))!
  assert.match(implement.prompt, /You decide, and you go on/)
  assert.doesNotMatch(implement.argv.join('\n'), /<questions>/, 'its session is not taught to ask')

  const issue = (n: number) => github(repo).issues!.find((i) => i.number === n)!
  assert.equal(issue(40).body, 'Customers can export their orders, sent to them as a link by email.')
  assert.match(issue(42).body, /^## What to build\n\nA button that sends the link\./)
  assert.match(issue(43).body, /^## What to build\n\nAn envelope icon on the button\./)
  assert.match(issue(43).body, /## Parent\n\n#40/, 'the issue keeps its parent')
  assert.match(issue(43).body, /## Blocked by\n\n- #42/, 'and what it waits for')
  assert.equal(issue(41).body, before, 'the merged issue is not rewound')
  assert.equal(issue(44).title, 'Export docs', 'an issue the decision does not change stays as it is')
  assert.equal(issue(45), undefined, 'no issue is added during the build')
  assert.deepEqual(Object.keys(state.nodes.build.items), ['41', '42', '43', '44'])
  // Publishing again while other issues build would hide the spec's number from them.
  assert.equal(state.nodes.publish.runs, 1, 'the plan is published once')
  const icon = repo.claudeSessions().find((s) => /^Implement issue #43/.test(s.prompt))!
  assert.match(icon.prompt, /gh issue view 43[\s\S]*the text on GitHub counts/, 'the issue not yet built is built from its new text on GitHub')
  assert.equal(repo.git('show', 'project-flow/guided-40:issue-41.txt'), 'built', 'nothing is rewound')
  assert.equal(repo.git('show', 'project-flow/guided-40:issue-42.txt'), 'built another way')

  assert.match(github(repo).prs[0].body, /## Decided during the build\n\n[^\n]+\n\n- \*\*#42:\*\* The orders are too big[^\n]+\n {2}- \*\*Less than planned:\*\* The file does not open at once\./)
  assert.match(repo.claudeSessions().find((s) => /^Check every finding/.test(s.prompt))!.prompt, /plan-corrections\//)
})

test('the test setup the plan wrote is put in the repo once the plan is approved, and the test paths stay as approved, whatever a session writes to the plan', { timeout: 180_000 }, () => {
  const repo = guidedRepo()
  writeFileSync(join(repo.home, 'plan-changes'), '')
  assert.equal(repo.cli('start', 'guided', '--start', '40').code, 4)

  answerGuided(repo, 'approve_plan-1', { answers: ['Yes'] })
  const built = repo.cli('resume', GUIDED_RUN)

  assert.equal(built.code, 4, built.stderr + built.stdout)
  assert.equal(repo.git('show', 'project-flow/guided-40:.project-flow/test-setup.md'), '# Test setup\n\nBackend: `npm run dev`, on http://localhost:8080.\nLogin: test@example.com / test1234.')
  const kept = JSON.parse(repo.runFile(GUIDED_RUN, 'test-paths.json'))
  assert.deepEqual(kept.test_paths.map((p: { id: string }) => p.id), ['export', 'empty'])
  assert.notEqual(kept.test_paths[0].steps[0].see, 'A choice between CSV and PDF')
  const built42 = repo.claudeSessions().find((s) => /^Implement issue #42/.test(s.prompt))!
  assert.ok(built42.argv.some((arg) => /^Edit\(\/\/.*\/test-paths\.json\)$/.test(arg)), 'and no session may write to them')
})

test('in the guided flow, the tester walks the approved paths after the reviews: a mismatch goes to the check to become a gap, and a path not tested is named under Evidence', { timeout: 180_000 }, () => {
  const repo = guidedRepo()
  assert.equal(repo.cli('start', 'guided', '--start', '40').code, 4)

  answerGuided(repo, 'approve_plan-1', { answers: ['Yes'] })
  const r = repo.cli('resume', GUIDED_RUN)

  assert.equal(r.code, 4, r.stderr + r.stdout)
  const sessions = sessionsOf(repo)
  assert.ok(sessions.findIndex((s) => /^Walk one test path/.test(s)) > sessions.findIndex((s) => /architecture/i.test(s)), sessions.join('\n'))
  const check = repo.claudeSessions().find((s) => /^Check every finding/.test(s.prompt))!
  assert.match(check.prompt, /An empty CSV file/)
  const body = github(repo).prs[0].body
  const evidence = body.slice(body.indexOf('## Evidence'), body.indexOf('## To do'))
  assert.match(evidence, /- \*\*Seen working in the app:\*\* 0 of 2 test paths passed on an iPhone simulator, on video\./)
  assert.match(evidence, /- \*\*Not tested:\*\* Export without orders: the simulator lost its network\./)
  assert.doesNotMatch(evidence, /This flow has no tester/)
})

/** A plan whose export path is walked with the button's issue, #42; the other path only at the end. */
const PLAN_TESTED_EARLY = { ...GUIDED_PLAN, test_paths: [{ ...GUIDED_PLAN.test_paths[0], issue: 'button' }, GUIDED_PLAN.test_paths[1]] }

/** How often each kind of session ran, by the first words of its prompt. */
const countSessions = (repo: TestRepo, kind: RegExp): number => sessionsOf(repo).filter((s) => kind.test(s)).length

test('in the guided flow, an issue whose test path is red goes back before it is merged, and every path is walked again at the end', { timeout: 240_000 }, () => {
  const repo = guidedRepo({ plan: PLAN_TESTED_EARLY })
  writeFileSync(join(repo.home, 'early-red'), '1')
  assert.equal(repo.cli('start', 'guided', '--start', '40').code, 4)

  answerGuided(repo, 'approve_plan-1', { answers: ['Yes'] })
  const r = repo.cli('resume', GUIDED_RUN)

  assert.equal(r.code, 4, r.stderr + r.stdout)
  const { nodes } = JSON.parse(repo.runFile(GUIDED_RUN, 'state.json'))
  const [csv, button] = [nodes.build.items['41'].nodes, nodes.build.items['42'].nodes]
  assert.equal(csv.test_issue.status, 'skipped', 'no path is walked with the first issue')
  assert.deepEqual([button.implement.runs, button.test_issue.runs, button.merge.runs], [2, 2, 1])
  assert.equal(button.go_on_red.status, 'skipped')
  assert.ok(repo.claudeSessions().some((s) => s.prompt.includes('Expected: A CSV file Seen: A blank page') && !/^Walk/.test(s.prompt)), 'the implement session is told what was seen')
  const early = repo.claudeSessions().find((s) => /Only part of the app is built/.test(s.prompt))!
  assert.match(early.prompt, /issue #42, "Export button"[\s\S]*A button that downloads them\./)
  assert.equal(countSessions(repo, /^Walk one test path/), 4, 'twice early, then both paths at the end')
  assert.equal(JSON.parse(nodes.test.output).paths.length, 2)
})

test('in the guided flow, an issue that stays red is asked about: No sends it back with your words, Yes lets it join the rest', { timeout: 240_000 }, () => {
  const repo = guidedRepo({ plan: PLAN_TESTED_EARLY })
  writeFileSync(join(repo.home, 'early-red'), '9')
  assert.equal(repo.cli('start', 'guided', '--start', '40').code, 4)
  answerGuided(repo, 'approve_plan-1', { answers: ['Yes'] })
  assert.equal(repo.cli('resume', GUIDED_RUN).code, 4)
  const readItem = () => JSON.parse(repo.runFile(GUIDED_RUN, 'state.json')).nodes.build.items['42']
  const answerItem = (question: string, body: unknown): void => {
    const answers = join(repo.runHome(GUIDED_RUN), 'answers', '42')
    mkdirSync(answers, { recursive: true })
    writeFileSync(join(answers, `${question}.json`), JSON.stringify(body))
  }

  const asked = readItem().nodes
  assert.deepEqual([asked.implement.runs, asked.go_on_red.status, asked.merge.runs], [3, 'asking', 0])
  const ask = asked.go_on_red.runs
  assert.match(repo.runFile(GUIDED_RUN, `questions/42/go_on_red-${ask}.json`), /Expected: A CSV file Seen: A blank page/)
  answerItem(`go_on_red-${ask}`, { answers: ['No'], comment: 'Save it as a file first.' })
  assert.equal(repo.cli('resume', GUIDED_RUN).code, 4)

  const again = readItem().nodes
  assert.deepEqual([again.implement.runs, again.go_on_red.status], [4, 'asking'])
  assert.ok(repo.claudeSessions().some((s) => s.prompt.includes('Save it as a file first.')))
  answerItem(`go_on_red-${again.go_on_red.runs}`, { answers: ['Yes'] })
  assert.equal(repo.cli('resume', GUIDED_RUN).code, 4)

  assert.equal(readItem().status, 'done')
})

/** The fold of one test path under the PR's Evidence, from its `<details>` to its `</details>`. */
function pathFold(body: string, title: string): string {
  const start = body.indexOf(`<details><summary>${title}:`)
  assert.ok(start >= 0, `no fold for ${title} in:\n${body}`)
  return body.slice(start, body.indexOf('</details>', start))
}

test('in the guided flow, the PR lists every test path with its result, each unfolding to its video, uploaded by gh, and the times of its steps', { timeout: 180_000 }, () => {
  const repo = guidedRepo()
  assert.equal(repo.cli('start', 'guided', '--start', '40').code, 4)

  answerGuided(repo, 'approve_plan-1', { answers: ['Yes'] })
  const r = repo.cli('resume', GUIDED_RUN)

  assert.equal(r.code, 4, r.stderr + r.stdout)
  const { prs, uploads } = github(repo)
  const body = prs[0].body
  const evidence = body.slice(body.indexOf('## Evidence'), body.indexOf('## To do'))
  const exported = pathFold(evidence, 'Export your orders')
  assert.match(exported, /^<details><summary>Export your orders: ❌ 1 thing doesn't work<\/summary>/)
  // The copy for the PR is uploaded, never the original, and plays where the description named it.
  assert.match(exported, /\n\nhttps:\/\/github\.com\/user-attachments\/assets\/path-1\.mp4\n\n/)
  assert.match(uploads!['path-1.mp4'], /^copy of .*\/tests\/test-1\/path-1\/video\.mp4/)
  assert.match(exported, /1\. `0:0[34]` Open Orders, then tap Export: doesn't work, on the second try\n {3}- \*\*❌ Doesn't work\*\*\n {5}- \*\*Expected:\*\* A CSV file with two rows\n {5}- \*\*Seen:\*\* An empty CSV file/)
  const empty = pathFold(evidence, 'Export without orders')
  assert.match(empty, /^<details><summary>Export without orders: ⚪ not tested<\/summary>/)
  assert.match(empty, /1\. Open Orders: not tested, because the simulator lost its network/)
  assert.ok(existsSync(join(repo.runHome(GUIDED_RUN), 'tests', 'test-1', 'path-1', 'video.mp4')), 'the original stays in the run home')
})

test('in the guided flow, a gap that differs from its design shows the app next to the design under its gap', { timeout: 180_000 }, () => {
  const repo = guidedRepo()
  writeFileSync(join(repo.home, 'design-gap'), '')
  assert.equal(repo.cli('start', 'guided', '--start', '40').code, 4)

  answerGuided(repo, 'approve_plan-1', { answers: ['Yes'] })
  const r = repo.cli('resume', GUIDED_RUN)

  assert.equal(r.code, 4, r.stderr + r.stdout)
  const { prs, uploads } = github(repo)
  const body = prs[0].body
  const todo = body.slice(body.indexOf('## To do'), body.indexOf('<details><summary><b>Settle them'))
  assert.match(todo, /- \[ \] \*\*1\. The orders have the wrong heading\.\*\* The heading says Orders, not Your orders\.\n\n {2}\| The app \| The design \|\n {2}\| - \| - \|\n {2}\| !\[The app\]\(https:\/\/github\.com\/user-attachments\/assets\/gap-1-app\.png\) \| !\[The design\]\(https:\/\/github\.com\/user-attachments\/assets\/gap-1-design\.png\) \|/)
  assert.equal(uploads!['gap-1-app.png'], 'the app')
  assert.equal(uploads!['gap-1-design.png'], 'the design')
})

test('in the guided flow, a video gh refuses leaves it out: the PR is posted once, without it, and says the video is only in the app', { timeout: 180_000 }, () => {
  const repo = guidedRepo()
  // The first video is refused, so that nothing is posted; the second is lost while the rest is posted.
  writeFileSync(join(repo.home, 'gh-refuses'), 'path-1.mp4\n')
  writeFileSync(join(repo.home, 'gh-loses'), 'path-2.mp4\n')
  assert.equal(repo.cli('start', 'guided', '--start', '40').code, 4)

  answerGuided(repo, 'approve_plan-1', { answers: ['Yes'] })
  const r = repo.cli('resume', GUIDED_RUN)

  assert.equal(r.code, 4, r.stderr + r.stdout)
  assert.equal(JSON.parse(repo.runFile(GUIDED_RUN, 'state.json')).nodes.pr.status, 'done', 'the run is not held up')
  const { prs, uploads } = github(repo)
  assert.equal(prs.length, 1, 'nothing is posted twice')
  const body = prs[0].body
  assert.match(pathFold(body, 'Export your orders'), /\n\n_The video is only in the app\._\n\n/)
  assert.match(pathFold(body, 'Export without orders'), /\n\n_The video is only in the app\._\n\n/)
  assert.doesNotMatch(body, /\]\(\.\//, 'no reference to a file that was not uploaded is left')
  assert.equal(uploads?.['path-1.mp4'], undefined)
  assert.equal(uploads?.['path-2.mp4'], undefined)
})

test('in the guided flow, a decision written to the PR keeps its videos', { timeout: 180_000 }, async () => {
  const repo = guidedRepo()
  assert.equal(repo.cli('start', 'guided', '--start', '40').code, 4)
  answerGuided(repo, 'approve_plan-1', { answers: ['Yes'] })
  assert.equal(repo.cli('resume', GUIDED_RUN).code, 4)
  const videos = (body: string) => body.match(/^https:\/\/github\.com\/user-attachments\/assets\/path-\d\.mp4$/gm)
  assert.equal(videos(github(repo).prs[0].body)?.length, 2)

  answerGuided(repo, 'decide-1', { answers: ['Leave it as it is'] })
  repo.cli('resume', GUIDED_RUN)

  await waitFor('the decision on the PR', () => /\*\*Decision:\*\* Leave it as it is/.test(github(repo).prs[0].body))
  assert.equal(videos(github(repo).prs[0].body)?.length, 2)
})

test('in the guided flow, with nothing to test the tester is skipped and the PR says so', { timeout: 180_000 }, () => {
  const repo = guidedRepo({ plan: { ...GUIDED_PLAN, test_paths: [], no_test_paths: 'This plan changes no screen.' } })
  assert.equal(repo.cli('start', 'guided', '--start', '40').code, 4)

  answerGuided(repo, 'approve_plan-1', { answers: ['Yes'] })
  const r = repo.cli('resume', GUIDED_RUN)

  assert.equal(r.code, 4, r.stderr + r.stdout)
  assert.equal(JSON.parse(repo.runFile(GUIDED_RUN, 'state.json')).nodes.test.status, 'skipped')
  assert.deepEqual(repo.simulatorCalls('xcrun'), [])
  const body = github(repo).prs[0].body
  assert.match(body.slice(body.indexOf('## Evidence'), body.indexOf('## To do')), /- \*\*Not tested:\*\* nothing was tested in the app: This plan changes no screen\./)
})

/** The one run of the guided flow in this repo, whatever its id. */
function onlyRunId(repo: TestRepo): string {
  const ids = readdirSync(dirname(repo.runHome('guided')))
  assert.equal(ids.length, 1, `one run: ${ids.join(', ')}`)
  return ids[0]
}

/** Answers a question of a run as the helper does: a file in its run home. */
function answerRun(repo: TestRepo, runId: string, question: string, body: unknown): void {
  const answers = join(repo.runHome(runId), 'answers', 'run')
  mkdirSync(answers, { recursive: true })
  writeFileSync(join(answers, `${question}.json`), JSON.stringify(body))
}

/** Starts the guided flow from `start`, and chooses plain grilling; returns the run's id. */
function startPlainGrilling(repo: TestRepo, start: string): string {
  const asked = repo.cli('start', 'guided', '--start', start)
  assert.equal(asked.code, 4, asked.stderr + asked.stdout)
  const runId = onlyRunId(repo)
  answerRun(repo, runId, 'choose_planning-1', { answers: ['Plain grilling'] })
  const grilled = repo.cli('resume', runId)
  assert.equal(grilled.code, 4, grilled.stderr + grilled.stdout)
  return runId
}

test('the guided flow starts from an idea: the planning session asks with grilling, then the spec and its issues are created on GitHub before the plan is shown, with the answers and what was decided', { timeout: 120_000 }, () => {
  const repo = guidedRepo()
  writeFileSync(join(repo.home, 'asks-first'), '')

  const runId = startPlainGrilling(repo, 'Customers can export their orders, so that they can keep them')

  assert.match(runId, /^guided-customers-can-export-their-orders-so-[0-9a-f]{6}$/)
  const session = repo.claudeSessions().find((s) => /^Make the plan/.test(s.prompt))!
  assert.match(session.prompt, /Customers can export their orders, so that they can keep them/)
  assert.match(session.prompt, /`grilling`/)
  const round = JSON.parse(repo.runFile(runId, 'questions/run/plan-1.1.json'))
  assert.deepEqual(round.questions.map((q: { title: string }) => q.title), ['Format'])
  assert.deepEqual(round.decided, ['The file is named orders.csv'])
  assert.equal(github(repo).issues!.length, 1, 'nothing is on GitHub while questions are open')

  answerRun(repo, runId, 'plan-1.1', { answers: ['CSV'], decided: ['The file is named orders.csv'] })
  const planned = repo.cli('resume', runId)

  assert.equal(planned.code, 4, planned.stderr + planned.stdout)
  const [, spec, csv, button] = github(repo).issues!
  assert.deepEqual([spec.number, spec.title], [41, 'Spec: export orders'])
  assert.match(spec.body, /Customers can't take their orders with them/)
  assert.deepEqual([csv.number, csv.title, button.number, button.title], [42, 'Orders as CSV', 43, 'Export button'])
  assert.match(csv.body, /## Parent\n\n#41/)
  assert.match(button.body, /## Blocked by\n\n- #42/)
  const plan = JSON.parse(repo.runFile(runId, 'questions/run/approve_plan-1.json')).questions[0]
  assert.equal(plan.plan.spec.number, 41)
  assert.deepEqual(plan.plan.issues.map((i: { number: number }) => i.number), [42, 43])
  assert.deepEqual(plan.planning, {
    answers: [{ title: 'Format', question: 'Which file do customers get?', answer: 'CSV' }],
    decided: ['The file is named orders.csv'],
  })
})

test('a change at the plan updates the issues the run created: one taken out of the plan is closed as not planned, and one changed takes the new text', { timeout: 120_000 }, () => {
  const repo = guidedRepo()
  assert.equal(repo.cli('start', 'guided', '--start', '40').code, 4)

  answerGuided(repo, 'approve_plan-1', { answers: ['No'], comment: 'Drop the button, a CSV file is enough.' })
  const r = repo.cli('resume', GUIDED_RUN)

  assert.equal(r.code, 4, r.stderr + r.stdout)
  const asked = JSON.parse(repo.runFile(GUIDED_RUN, 'questions/run/approve_plan-2.json'))
  assert.deepEqual(asked.questions[0].plan.issues.map((i: { number: number }) => i.number), [41])
  const [spec, csv, button] = github(repo).issues!
  assert.equal(spec.title, 'Spec: export orders')
  assert.equal(csv.title, 'Orders as a CSV file')
  assert.match(csv.body, /## Parent\n\n#40/)
  assert.equal(button.title, 'Export button')
  assert.deepEqual(github(repo).closed, [42])
  const closing = readFileSync(join(repo.home, 'gh.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as string[]).find((c) => c[1] === 'close')
  assert.deepEqual(closing?.slice(0, 5), ['issue', 'close', '42', '--reason', 'not planned'])
})

test('an earlier answer and a small thing decided changed on the plan screen go back to the planning session, and the plan is shown again with them', { timeout: 120_000 }, () => {
  const repo = guidedRepo()
  writeFileSync(join(repo.home, 'asks-first'), '')
  const runId = startPlainGrilling(repo, 'Customers can export their orders')
  answerRun(repo, runId, 'plan-1.1', { answers: ['CSV'], decided: ['The file is named orders.csv'] })
  assert.equal(repo.cli('resume', runId).code, 4)

  answerRun(repo, runId, 'approve_plan-1', { answers: ['No'], changed: [{ title: 'Format', answer: 'Excel' }, { title: 'The file is named orders.csv', answer: 'The file is named my-orders.xlsx' }] })
  const r = repo.cli('resume', runId)

  assert.equal(r.code, 4, r.stderr + r.stdout)
  const sentBack = repo.claudeSessions().at(-1)!
  assert.ok(sentBack.argv.includes('--resume'), 'the planning session goes on')
  assert.match(sentBack.prompt, /"Format": Which file do customers get\? was answered "CSV", and is now "Excel"/)
  assert.match(sentBack.prompt, /"The file is named orders\.csv" is now "The file is named my-orders\.xlsx"/)
  const plan = JSON.parse(repo.runFile(runId, 'questions/run/approve_plan-2.json')).questions[0]
  assert.deepEqual(plan.planning, {
    answers: [{ title: 'Format', question: 'Which file do customers get?', answer: 'Excel' }],
    decided: ['The file is named my-orders.xlsx'],
  })
})

test('the guided flow starts from a file: the planning session gets its text, and the spec is written from it', { timeout: 120_000 }, () => {
  const repo = guidedRepo()
  const notes = join(repo.home, 'notes', 'export ideas.md')
  mkdirSync(dirname(notes), { recursive: true })
  writeFileSync(notes, '# Export\n\nCustomers want their orders as a spreadsheet.\n')

  const runId = startPlainGrilling(repo, notes)

  assert.match(runId, /^guided-.*export-ideas-md-[0-9a-f]{6}$/)
  const session = repo.claudeSessions().find((s) => /^Make the plan/.test(s.prompt))!
  assert.match(session.prompt, /"from":"file"/)
  assert.match(session.prompt, /Customers want their orders as a spreadsheet\./)
  assert.equal(github(repo).issues![1].title, 'Spec: export orders', 'the spec is created from the plan')
})

test('the guided flow starts from a spec issue\'s link as from its number, and from any other link by handing it to the planning session', { timeout: 120_000 }, () => {
  const byLink = guidedRepo()
  assert.equal(byLink.cli('start', 'guided', '--start', 'https://github.com/example/stone/issues/40').code, 4)
  assert.match(byLink.claudeSessions()[0].prompt, /"from":"spec","number":40/)
  assert.equal(JSON.parse(byLink.runFile(onlyRunId(byLink), 'questions/run/approve_plan-1.json')).questions[0].plan.spec.number, 40)

  const other = guidedRepo()
  assert.equal(other.cli('start', 'guided', '--start', 'https://example.com/notes/export').code, 4)
  assert.match(other.claudeSessions()[0].prompt, /"from":"link","number":null,"url":"https:\/\/example.com\/notes\/export"/)
})

/** The plan with a screen that changes, and no design yet. */
const SCREEN_PLAN = { ...GUIDED_PLAN, screens: [{ id: 'orders', title: 'Orders', change: 'An Export button above the list.' }] }

test('when a screen changes, the guided flow asks how it looks before the plan is written: three versions kept in the run home, and the picked one is on the plan and reaches the agents that build it', { timeout: 180_000 }, () => {
  const repo = guidedRepo({ plan: SCREEN_PLAN })

  const runId = startPlainGrilling(repo, 'Customers can export their orders')
  const round = JSON.parse(repo.runFile(runId, 'questions/run/design-1.1.json'))
  const designs = join(repo.runHome(runId), 'designs')
  assert.deepEqual(round.questions[0].attachments, ['a', 'b', 'c'].map((v) => join(designs, 'round-1', v, 'orders.html')))
  assert.ok(!sessionsOf(repo).some((s) => /^Make the plan/.test(s)), 'the plan is not written before the design is picked')
  assert.match(repo.claudeSessions().find((s) => /^Settle how/.test(s.prompt))!.prompt, /Settled: customers get a CSV file of all their orders\./, 'the design is drawn from what was settled')

  answerRun(repo, runId, 'design-1.1', { answers: ['B'] })
  assert.equal(repo.cli('resume', runId).code, 4)

  assert.match(repo.claudeSessions().find((s) => /^Make the plan/.test(s.prompt))!.prompt, /orders: version B, an Export button above the list\./, 'the spec and its issues are written from the picked design')
  const plan = JSON.parse(repo.runFile(runId, 'questions/run/approve_plan-1.json')).questions[0].plan
  assert.deepEqual(plan.design.screens, [{ id: 'orders', title: 'Orders', file: join(designs, 'round-1', 'b', 'orders.html'), from: 'picked' }])

  answerRun(repo, runId, 'approve_plan-1', { answers: ['Yes'] })
  assert.equal(repo.cli('resume', runId).code, 4)

  const implement = repo.claudeSessions().find((s) => /^Implement issue/.test(s.prompt))!
  assert.ok(implement.prompt.includes(join(repo.runHome(runId), 'design.json')), 'the agent that builds the screen is told where its design is')
  const files = repo.git('ls-tree', '-r', '--name-only', `project-flow/${runId}`)
  assert.doesNotMatch(files, /\.html|design\.json/, 'designs never reach the repo')
})

test('a prototype picked while planning is the design: the guided flow does not ask again, and the plan shows it', { timeout: 120_000 }, () => {
  const repo = guidedRepo({ plan: SCREEN_PLAN })
  writeFileSync(join(repo.home, 'prototype-picked'), '')
  const runId = startPlainGrilling(repo, 'Customers can export their orders')
  assert.deepEqual(sessionsOf(repo).map((s) => s.split(' ').slice(0, 3).join(' ')), ['Suggest how to', 'Grill the user', 'Settle how the', 'Make the plan'])
  const plan = JSON.parse(repo.runFile(runId, 'questions/run/approve_plan-1.json')).questions[0].plan
  assert.deepEqual(plan.design.screens, [{ id: 'orders', title: 'Orders', file: join(repo.runHome(runId), 'designs', 'prototype', 'orders.html'), from: 'picked' }])
})

test('the design goes back on a plan written again after a No, and a plan that no longer changes a screen loses it', () => {
  const home = new TestRepo().home
  const planPath = join(home, 'plan.json')
  const designPath = join(home, 'design.json')
  const attach = (): string => spawnSync('node', [join(GUIDED, 'scripts', 'guided', 'attach-design.mjs'), planPath, designPath], { encoding: 'utf8' }).stdout.trim()
  const orders = { id: 'orders', title: 'Orders', file: join(home, 'designs', 'orders.html'), from: 'picked' }
  writeFileSync(designPath, JSON.stringify({ screens: [orders, { id: 'gone', title: 'Gone', file: null, from: 'agents' }] }))

  writeFileSync(planPath, JSON.stringify({ summary: 'written again', screens: [{ id: 'orders', title: 'Orders', change: 'An Export button.' }] }))
  assert.equal(attach(), 'a design for 1 of 1 screens')
  assert.deepEqual(JSON.parse(readFileSync(planPath, 'utf8')).design, { screens: [orders] })

  writeFileSync(planPath, JSON.stringify({ ...JSON.parse(readFileSync(planPath, 'utf8')), screens: [] }))
  assert.equal(attach(), 'no design: the plan changes no screen')
  assert.equal(JSON.parse(readFileSync(planPath, 'utf8')).design, undefined)
})

test('from an idea, the AI suggests a map or plain grilling, and you choose with a button before anything is planned', { timeout: 120_000 }, () => {
  const repo = guidedRepo()

  const r = repo.cli('start', 'guided', '--start', 'Customers can export their orders')

  assert.equal(r.code, 4, r.stderr + r.stdout)
  const runId = onlyRunId(repo)
  const [session] = repo.claudeSessions()
  assert.match(session.prompt, /^Suggest how to plan/)
  assert.match(session.prompt, /Customers can export their orders/)
  const asked = JSON.parse(repo.runFile(runId, 'questions/run/choose_planning-1.json'))
  assert.equal(asked.label, 'How to plan')
  assert.deepEqual(asked.questions[0].options.map((o: { label: string }) => o.label), ['On a map', 'Plain grilling'])
  assert.equal(asked.questions[0].recommended, 'Plain grilling')
  assert.deepEqual(sessionsOf(repo), ['Suggest how to plan this: on a map, or in plain grilling.'])
})

test('plain grilling: one session asks until nothing is open, and the plan is written from what it settled', { timeout: 120_000 }, () => {
  const repo = guidedRepo()
  assert.equal(repo.cli('start', 'guided', '--start', 'Customers can export their orders').code, 4)
  const runId = onlyRunId(repo)

  answerRun(repo, runId, 'choose_planning-1', { answers: ['Plain grilling'] })
  const r = repo.cli('resume', runId)

  assert.equal(r.code, 4, r.stderr + r.stdout)
  assert.deepEqual(sessionsOf(repo).map((s) => s.split(' ').slice(0, 3).join(' ')), ['Suggest how to', 'Grill the user', 'Settle how the', 'Make the plan'])
  const grill = repo.claudeSessions().find((s) => /^Grill the user/.test(s.prompt))!
  assert.match(grill.prompt, /`grilling`/)
  assert.match(grill.prompt, /Customers can export their orders/)
  assert.match(grill.argv[grill.argv.indexOf('--append-system-prompt') + 1], /<finished\/>/, 'the grilling session can ask')
  const plan = repo.claudeSessions().find((s) => /^Make the plan/.test(s.prompt))!
  assert.match(plan.prompt, /Settled: customers get a CSV file of all their orders\./)
  assert.equal(repo.runFileExists(runId, 'questions/run/approve_plan-1.json'), true)
})

test('on a map: the run charts it, each open ticket gets a new session as soon as nothing blocks it, with no question which comes next, and the spec is written when none is open', { timeout: 180_000 }, () => {
  const repo = guidedRepo()
  // The grilling ticket adds a ticket the map didn't have.
  writeFileSync(join(repo.home, 'adds-42'), JSON.stringify({ number: 45, title: 'Name the file', body: '## Question\n\nWhat is the file called?', labels: [{ name: 'wayfinder:grilling' }] }))
  assert.equal(repo.cli('start', 'guided', '--start', 'Customers can export their orders').code, 4)
  const runId = onlyRunId(repo)

  answerRun(repo, runId, 'choose_planning-1', { answers: ['On a map'] })
  const charted = repo.cli('resume', runId)

  assert.equal(charted.code, 4, charted.stderr + charted.stdout)
  const chart = repo.claudeSessions().find((s) => /^Chart the map/.test(s.prompt))!
  assert.match(chart.prompt, /`wayfinder`/)
  assert.match(chart.prompt, /Customers can export their orders/)
  const tickets = sessionsOf(repo).filter((s) => /^Work on ticket/.test(s)).map((s) => s.match(/#(\d+)/)![1])
  assert.deepEqual(tickets.slice(0, 2).sort(), ['42', '43'], 'both tickets nothing blocks start first')
  assert.deepEqual(tickets.slice(2).sort(), ['44', '45'], 'then the one 42 blocked, and the one it added on GitHub')
  assert.equal(repo.runFileExists(runId, 'questions/run/tickets-1.json'), false)
  const sessions = repo.claudeSessions().filter((s) => /^Work on ticket/.test(s.prompt))
  assert.ok(sessions.every((s) => !s.argv.includes('--resume')), 'each ticket gets a new session')
  assert.match(sessions.find((s) => /#44/.test(s.prompt))!.prompt, /task/)
  const items = JSON.parse(repo.runFile(runId, 'state.json')).nodes.tickets.items
  assert.deepEqual(Object.keys(items).sort(), ['42', '43', '44', '45'])
  assert.deepEqual([items['42'].status, items['42'].fields.kind, items['42'].fields.decided], ['done', 'grilling', 'decided 42'])
  assert.equal(sessionsOf(repo).at(-1)!.split(' ').slice(0, 3).join(' '), 'Make the plan', 'when no ticket is open, the spec is written')
  assert.match(repo.claudeSessions().at(-1)!.prompt, /"map":41,"tickets":\[\{"id":42,.*"decided":"decided 42"/, "the plan gets the map as last read")
  assert.equal(repo.runFileExists(runId, 'questions/run/approve_plan-1.json'), true)
})

test('plain grilling can end by suggesting a map: told yes, the run charts it and goes on on the map', { timeout: 120_000 }, () => {
  const repo = guidedRepo()
  writeFileSync(join(repo.home, 'grill-suggests-map'), '')
  const runId = startPlainGrilling(repo, 'Customers can export their orders')
  const suggested = JSON.parse(repo.runFile(runId, 'questions/run/grill-1.1.json'))
  assert.deepEqual(suggested.questions[0].options.map((o: { label: string }) => o.label), ['On a map', 'Keep grilling'])

  answerRun(repo, runId, 'grill-1.1', { answers: ['On a map'] })
  const r = repo.cli('resume', runId)

  assert.equal(r.code, 4, r.stderr + r.stdout)
  const chart = repo.claudeSessions().find((s) => /^Chart the map/.test(s.prompt))!
  assert.match(chart.prompt, /Settled so far: customers get a CSV file\./, 'the map is charted from what the grilling settled')
  const kinds = sessionsOf(repo).map((s) => s.split(' ').slice(0, 3).join(' '))
  assert.equal(kinds.filter((k) => k === 'Work on ticket').length, 3)
  assert.ok(kinds.indexOf('Make the plan') > kinds.lastIndexOf('Work on ticket'), 'no plan before the map is worked through')
})

test('a link to an existing map continues with its open tickets, with what was decided on it before', { timeout: 120_000 }, () => {
  const repo = guidedRepo()
  const github0 = github(repo)
  const ticket = (number: number, title: string, state: string, blockedBy: number[]) => ({ number, title, body: `## Question\n\n${title}`, state, labels: [{ name: 'wayfinder:grilling' }], parent: 50, blockedBy })
  github0.issues!.push(
    { number: 50, title: 'Map: export orders', body: '## Destination\n\nA spec.\n\n## Decisions so far\n\n- [Who can export?](https://github.com/example/stone/issues/51): only the account owner\n', state: 'OPEN', labels: [{ name: 'wayfinder:map' }] },
    ticket(51, 'Who can export?', 'CLOSED', []),
    ticket(52, 'Which file format?', 'OPEN', [51]),
    ticket(53, 'Name the file', 'OPEN', [52]),
  )
  writeFileSync(join(repo.home, 'github.json'), JSON.stringify(github0))

  const r = repo.cli('start', 'guided', '--start', 'https://github.com/example/stone/issues/50')

  assert.equal(r.code, 4, r.stderr + r.stdout)
  const runId = onlyRunId(repo)
  assert.deepEqual(sessionsOf(repo).map((s) => s.split(':')[0]), ['Work on ticket #52 of the map #50', 'Work on ticket #53 of the map #50', 'Settle how the screens of what the user wants to build look, with the user, and write it to `' + join(repo.runHome(runId), 'design.json') + '`.', 'Make the plan for what the user wants to build, and write it to `' + join(repo.runHome(runId), 'plan.json') + '`.'])
  const items = JSON.parse(repo.runFile(runId, 'state.json')).nodes.tickets.items
  assert.deepEqual([items['51'].status, items['51'].nodes.session.runs, items['51'].fields.decided], ['done', 0, 'only the account owner'])
  assert.equal(JSON.parse(repo.runFile(runId, 'state.json')).nodes.chart.status, 'skipped', 'the map is not charted again')
  assert.equal(repo.runFileExists(runId, 'questions/run/approve_plan-1.json'), true)
})

test('in a repo with checks of its own, the guided flow finds them, you confirm them once, and they are kept in the repo and run as its gates', { timeout: 180_000 }, () => {
  const repo = guidedRepo()
  repo.git('rm', '-q', '.project-flow/checks.json')
  repo.git('commit', '-q', '-m', 'no checks file yet')
  repo.git('push', '-q', 'origin', 'main')

  assert.equal(repo.cli('start', 'guided', '--start', '40').code, 4)
  assert.equal(JSON.parse(repo.runFile(GUIDED_RUN, 'questions/run/find_checks-1.1.json')).questions[0].title, 'Your checks')
  answerGuided(repo, 'find_checks-1.1', { answers: ['Yes, use these'] })
  assert.equal(repo.cli('resume', GUIDED_RUN).code, 4)
  assert.equal(repo.git('ls-tree', '-r', '--name-only', 'project-flow/guided-40', '.project-flow'), '', 'nothing is in the repo before the plan is approved')
  answerGuided(repo, 'approve_plan-1', { answers: ['Yes'] })
  const built = repo.cli('resume', GUIDED_RUN)

  assert.equal(built.code, 4, built.stdout + built.stderr)
  const state = JSON.parse(repo.runFile(GUIDED_RUN, 'state.json'))
  assert.equal(state.nodes.build.status, 'done', built.stdout)
  assert.deepEqual(JSON.parse(repo.git('show', 'project-flow/guided-40:.project-flow/checks.json')), { checks: [{ id: 'test', run: `echo checked >> ${repo.home}/checks-ran`, timeout: '5m' }] })
  // Once before the first issue, and for each of the two issues after building, after the review and once merged.
  assert.equal(readFileSync(join(repo.home, 'checks-ran'), 'utf8').split('\n').filter(Boolean).length, 7)
  assert.deepEqual(repo.git('ls-tree', '-r', '--name-only', 'project-flow/guided-40', '.project-flow').split('\n'), ['.project-flow/checks.json', '.project-flow/test-setup.md'], 'nothing of the flow itself is in the repo')
})

test('with a design attached at the start, the guided flow never asks how screens look: every planning session has it, and the missing screen is drawn to match', { timeout: 180_000 }, () => {
  const repo = guidedRepo({ plan: SCREEN_PLAN })
  writeFileSync(join(repo.home, 'home.png'), 'the design')

  assert.equal(repo.cli('start', 'guided', '--start', 'Customers can export their orders', '--design', join(repo.home, 'home.png')).code, 4)
  const runId = onlyRunId(repo)
  answerRun(repo, runId, 'choose_planning-1', { answers: ['Plain grilling'] })
  assert.equal(repo.cli('resume', runId).code, 4)

  const kept = join(repo.runHome(runId), 'designs', 'attached', 'home.png')
  const sessions = repo.claudeSessions().filter((s) => /^(Suggest|Grill|Make the plan|Settle)/.test(s.prompt))
  assert.ok(sessions.length >= 4 && sessions.every((s) => s.prompt.includes(kept)), sessions.map((s) => s.prompt.split('\n')[0]).join('; '))
  assert.equal(repo.runFileExists(runId, 'questions/run/design-1.1.json'), false)
  const plan = JSON.parse(repo.runFile(runId, 'questions/run/approve_plan-1.json')).questions[0].plan
  assert.deepEqual(plan.design.screens.map((s: { from: string }) => s.from), ['drawn'])
})

test('checks that can\'t be read are refused with why, before anything reaches the repo', () => {
  const home = new TestRepo().home
  const found = join(home, 'found.json')
  const keep = (text: string): { status: number | null, stderr: string } => {
    writeFileSync(found, text)
    return spawnSync('node', [join(GUIDED, 'scripts', 'guided', 'keep-checks.mjs'), found, join(home, 'checks.json')], { encoding: 'utf8' })
  }
  for (const [text, why] of [['{', /not valid JSON/], ['{}', /needs a list of "checks"/], ['{"checks":[{"id":"a b","run":"x"}]}', /check 1 needs an "id"/], ['{"checks":[{"id":"a"}]}', /needs its command/], ['{"checks":[{"id":"a","run":"x","timeout":"soon"}]}', /must be a duration/]] as const) {
    const r = keep(text)
    assert.equal(r.status, 1)
    assert.match(r.stderr, why)
  }
  assert.equal(existsSync(join(home, 'checks.json')), false)
})

/** A guided run that made the one change its gap asked for, with the files in $HOME that steer the fake agents. */
function guidedRunWithAChange(...files: string[]): TestRepo {
  const repo = guidedRepo()
  for (const file of files) writeFileSync(join(repo.home, file), '')
  assert.equal(repo.cli('start', 'guided', '--start', '40').code, 4)
  answerGuided(repo, 'approve_plan-1', { answers: ['Yes'] })
  assert.equal(repo.cli('resume', GUIDED_RUN).code, 4)
  assert.match(github(repo).prs[0].body, /^\*\*Not ready to merge: 1 gap needs your decision/)
  answerGuided(repo, 'decide-1', { answers: ['Ignore the second tap'] })
  const r = repo.cli('resume', GUIDED_RUN)
  assert.equal(r.code, 4, r.stderr + r.stdout)
  return repo
}

const readMergeApproval = (repo: TestRepo) => JSON.parse(repo.runFile(GUIDED_RUN, 'questions/run/merge_approval-1.json')).questions[0].changes

test('in the guided flow, the changes are reviewed and the app is walked again before the merge approval, and the PR says how it stands now', { timeout: 180_000 }, () => {
  const repo = guidedRunWithAChange('gap-seen')

  const review = repo.claudeSessions().find((s) => /^Review and fix the changes made/.test(s.prompt))!
  assert.match(review.prompt, /git diff [0-9a-f]{40}\.\.\.HEAD/)
  assert.match(review.prompt, /Ignore the second tap/)
  const again = repo.claudeSessions().filter((s) => /^Walk one test path/.test(s.prompt) && /The user already decided this/.test(s.prompt))
  assert.equal(again.length, 2, 'the review named no test paths, so all are walked again')
  assert.match(again[0].prompt, /- 1: Customers can be charged twice: Ignore the second tap/)
  const changes = readMergeApproval(repo)
  assert.equal(changes.made[0].inApp.result, 'works')
  assert.deepEqual([changes.retest.passed, changes.retest.total], [2, 2])
  const { body, isDraft } = github(repo).prs[0]
  assert.equal(isDraft, false)
  assert.match(body, /^\*\*Ready to merge: every gap is decided, and the changes are made and checked\.\*\*/)
  assert.ok(body.indexOf('## After your decisions') < body.indexOf('## Evidence'), body)
  assert.match(body, /2 of 2 test paths walked again passed/)
  assert.match(body, /\*\*Fixed:\*\* Ignore the second tap/)
})

test('in the guided flow, a change that still doesn\'t work in the app is not Fixed: the merge approval and the PR say what was seen', { timeout: 180_000 }, () => {
  const repo = guidedRunWithAChange('gap-seen', 'still-wrong')

  assert.deepEqual(readMergeApproval(repo).made[0].inApp, { result: 'mismatch', text: 'Export your orders, step 1. Expected: One charge Seen: Two charges' })
  const { body } = github(repo).prs[0]
  assert.match(body, /^\*\*Not ready to merge: after the changes, the app still shows 1 thing that isn't right\.\*\*/)
  assert.match(body, /\(gap 1\)\n +- \*\*Expected:\*\* One charge\n +- \*\*Seen:\*\* Two charges/)
  assert.doesNotMatch(body, /\*\*Fixed:\*\*/)
  assert.match(body, /\*\*Decision:\*\* Ignore the second tap/)
})

test('in the guided flow, a gap from a Strong architecture finding says so in the PR, with its drawings before and after', { timeout: 180_000 }, () => {
  const repo = guidedRepo()
  writeFileSync(join(repo.home, 'strong-gap'), '')
  assert.equal(repo.cli('start', 'guided', '--start', '40').code, 4)
  answerGuided(repo, 'approve_plan-1', { answers: ['Yes'] })
  assert.equal(repo.cli('resume', GUIDED_RUN).code, 4)

  const { body } = github(repo).prs[0]
  assert.match(body, /Customers can be charged twice[^\n]*`Strong architecture finding`/)
  assert.match(body, /\*\*Today\*\*\n\n {2}```mermaid\n {2}flowchart LR\n[^]*\*\*After the change\*\*\n\n {2}```mermaid\n[^]*Checkout/)
})
