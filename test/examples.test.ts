import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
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
  assert.match(r.stdout, /STUBBED\s+run\s+pr\s+\$ node \.project-flow\/scripts\/open-pr\.mjs 412 claude\/project-stone-412 master/)
  assert.doesNotMatch(r.stdout, /design/i)
  assert.deepEqual(repo.claudeSessions(), [])
  assert.equal(existsSync(join(repo.home, NAMES.homeFolder)), false)
})

/**
 * The Stone example run for real: every tool it calls is a fake first on PATH (docker, npm, dotnet,
 * gh), git is real with a local bare remote, and every agent session plays `agent.mjs`, chosen by
 * the first words of its prompt. With `$HOME/naming-red`, `npm run naming` fails once names were
 * fixed; with `$HOME/spec-review-fails`, the spec review session fails.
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
  fake('gh', `#!/usr/bin/env node
const { appendFileSync } = require('node:fs')
const args = process.argv.slice(2)
appendFileSync(${JSON.stringify(join(h, 'gh.jsonl'))}, JSON.stringify(args) + '\\n')
if (args[0] === 'issue' && args[1] === 'view') console.log('A spec')
if (args[0] === 'pr' && args[1] === 'list') console.log('[]')
if (args[0] === 'pr' && args[1] === 'create') console.log('https://github.com/example/stone/pull/7')
`)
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
  console.log('## Spec review\\n\\nThe spec asks for a receipt; nothing sends one.')
} else if (/^Review the architecture/.test(kind)) {
  console.log('## Architecture\\n\\n1. Orders module, Strong: the total lives in two places.')
} else if (/^Check every finding/.test(kind)) {
  writeFileSync(h + '/check-prompt', prompt)
  const findings = prompt.match(/\`([^\`]*findings\\.md)\`/)[1]
  writeFileSync(findings, '## Minor points\\n\\n1. The total is computed twice.\\n\\n## Not real\\n\\n1. "No receipt": the receipt is sent in orders.txt.\\n')
  console.log('<questions>\\n' + JSON.stringify([GAP]) + '\\n</questions>')
}
`.replace('GAP', JSON.stringify(STONE_GAP)))
  repo.scriptClaude({ sessions: [{ run: `node ${join(h, 'agent.mjs')}` }] })
  return repo
}

const STONE_GAP = {
  title: 'Customers can be charged twice',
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

  assert.equal(r.code, 0, r.stderr + r.stdout)
  const state = JSON.parse(repo.runFile(RUN_ID, 'state.json'))
  assert.equal(state.status, 'finished')
  // The names were fixed first, and kept because the full gate stayed green.
  const finals = readFileSync(join(h, 'sessions'), 'utf8').split('\n').filter(Boolean).slice(-4).map((l) => l.split(' ').slice(0, 3).join(' '))
  assert.deepEqual(finals, ['Fix the names', 'Review the completed', 'Review the architecture', 'Check every finding'])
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
  const calls = readFileSync(join(h, 'gh.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as string[])
  const create = calls.find((c) => c[0] === 'pr' && c[1] === 'create')!
  const body = create[create.indexOf('--body') + 1]
  assert.match(body, /- \[ \] Customers can be charged twice/)
  assert.match(body, /The total is computed twice\./)
  assert.match(body, /"No receipt": the receipt is sent in orders\.txt\./)
})

test('in the Stone example, a red full gate undoes the renames, and a review that failed reaches the check and the PR as failed', { timeout: 120_000 }, () => {
  const repo = stoneExampleRepo()
  const h = repo.home
  writeFileSync(join(h, 'naming-red'), '')
  writeFileSync(join(h, 'spec-review-fails'), '')

  const r = repo.cli('start', 'stone', '--spec', '412')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  const state = JSON.parse(repo.runFile(RUN_ID, 'state.json'))
  assert.equal(state.status, 'finished')
  assert.equal(state.nodes.naming_gate.status, 'failed')
  assert.equal(repo.git('ls-tree', '--name-only', 'claude/project-stone-412').split('\n').includes('renamed.txt'), false, 'the renames are undone')
  assert.equal(repo.git('show', 'claude/project-stone-412:orders.txt'), 'orders', 'the Units\' work stays')
  const prompt = readFileSync(join(h, 'check-prompt'), 'utf8')
  assert.match(prompt, /renames were undone/)
  assert.match(prompt, /### Spec review — failed/)
  assert.match(prompt, /failed to run/)
  const calls = readFileSync(join(h, 'gh.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as string[])
  const create = calls.find((c) => c[0] === 'pr' && c[1] === 'create')!
  assert.match(create[create.indexOf('--body') + 1], /## Reviews that failed to run\n\n- Spec review: failed/)
})
