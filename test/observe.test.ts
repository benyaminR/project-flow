import { test } from 'node:test'
import assert from 'node:assert/strict'
import { TestRepo } from './test-repo.ts'

const TWO_NODES = `
nodes:
  - id: first
    shell: echo one
  - id: second
    shell: echo two
`

/** Fails its only node, so each run ends waiting / needs-you: unfinished. */
const FAILING = `
inputs:
  spec: { type: number }
nodes:
  - id: broken
    shell: exit 1
`

test('with several unfinished runs, a command with no run named exits 2 and lists them', () => {
  const repo = new TestRepo()
  repo.writeFlow('hello', FAILING)
  assert.equal(repo.cli('start', 'hello', '--spec', '1').code, 4)
  assert.equal(repo.cli('start', 'hello', '--spec', '2').code, 4)

  const r = repo.cli('stop')

  assert.equal(r.code, 2, r.stderr + r.stdout)
  assert.match(r.stderr, /more than one unfinished run/)
  assert.match(r.stderr, /^ {2}hello-1\b/m)
  assert.match(r.stderr, /^ {2}hello-2\b/m)
})

test('with no unfinished run, a command with no run named exits 2 and lists the runs it could name', () => {
  const repo = new TestRepo()
  repo.writeFlow('hello', TWO_NODES)
  assert.equal(repo.cli('start', 'hello').code, 0)

  const r = repo.cli('stop')

  assert.equal(r.code, 2, r.stderr + r.stdout)
  assert.match(r.stderr, /no unfinished run/)
  assert.match(r.stderr, /^ {2}hello\b/m)
})

test('a run whose orchestrator crashes ends stopped / crashed with exit 1 and a summary saying to resume and where the logs are', () => {
  const repo = new TestRepo()
  // Without its .git file the run worktree is no repo, so the orchestrator's own commit throws.
  repo.writeFlow('hello', `
nodes:
  - id: wreck
    shell: rm .git
`)

  const r = repo.cli('start', 'hello')

  assert.equal(r.code, 1, r.stderr + r.stdout)
  const state = JSON.parse(repo.runFile('hello', 'state.json'))
  assert.equal(state.status, 'stopped')
  assert.equal(state.reason, 'crashed')
  assert.match(r.stdout, /^stopped · crashed {2}hello .* {3}exit 1$/m)
  assert.match(r.stdout, /^ {2}next +project-flow resume hello$/m)
  assert.match(r.stdout, new RegExp(`^ {2}logs +${repo.runHome('hello')}/`, 'm'))
  assert.match(repo.runFile('hello', 'events.log'), / {2}run +- +stop +run stopped · crashed/)
})
