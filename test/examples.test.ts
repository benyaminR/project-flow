import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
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
