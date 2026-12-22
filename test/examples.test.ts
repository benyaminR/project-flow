import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { NAMES } from '../src/names.ts'
import { TestRepo } from './test-repo.ts'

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
} else if (/^Review and fix/.test(kind)) {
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
`.replace('GAP', JSON.stringify(STONE_GAP)).replace('DESCRIPTION', JSON.stringify(STONE_DESCRIPTION)))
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
if (args[0] === 'issue' && args[1] === 'view') console.log('A spec')
if (args[0] === 'pr' && args[1] === 'list') {
  console.log(JSON.stringify(github.prs.filter((pr) => pr.state === 'open' && pr.head === flag('--head')).map((pr) => ({ number: pr.number, url: 'https://github.com/example/stone/pull/' + pr.number }))))
}
if (args[0] === 'pr' && args[1] === 'create') {
  github.prs.push({ number: 7, head: flag('--head'), base: flag('--base'), state: 'open', isDraft: args.includes('--draft'), title: flag('--title'), body: flag('--body') })
  save()
  console.log('https://github.com/example/stone/pull/7')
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
  pr.body = flag('--body-file') === '-' ? readFileSync(0, 'utf8') : flag('--body')
  save()
}
if (args[0] === 'pr' && args[1] === 'ready') { named().isDraft = false; save() }
if (args[0] === 'pr' && args[1] === 'merge') { named().state = 'merged'; save() }
if (args[0] === 'issue' && args[1] === 'close') { github.closed = [...github.closed ?? [], Number(args[2])]; save() }
if (args[0] === 'api') {
  const method = args.includes('-X') ? flag('-X') : 'GET'
  const path = args.find((a) => a.startsWith('repos/'))
  const onPr = path.match(/issues\\/(\\d+)\\/comments$/)
  const one = path.match(/issues\\/comments\\/(\\d+)$/)
  if (method === 'GET' && onPr) for (const c of github.comments.filter((c) => c.pr === Number(onPr[1]))) console.log(JSON.stringify({ id: c.id, body: c.body }))
  if (method === 'POST' && onPr) { github.comments.push({ id: github.nextComment++, pr: Number(onPr[1]), body: field() }); save() }
  if (method === 'PATCH' && one) { github.comments.find((c) => c.id === Number(one[1])).body = field(); save() }
  if (method === 'DELETE' && one) { github.comments = github.comments.filter((c) => c.id !== Number(one[1])); save() }
}
`

/** What GitHub holds after a run, as the fake `gh` kept it. */
interface GitHub { prs: { number: number, head: string, base: string, state: string, isDraft: boolean, title: string, body: string }[], comments: { id: number, pr: number, body: string }[], nextComment: number, closed?: number[] }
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
