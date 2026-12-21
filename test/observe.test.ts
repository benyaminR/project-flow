import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { TestRepo, waitFor } from './test-repo.ts'

const TWO_NODES = `
nodes:
  - id: first
    shell: echo one
  - id: second
    shell: echo two
`

test('logs <run> prints the run\'s events.log as plain lines off a TTY', () => {
  const repo = new TestRepo()
  repo.writeFlow('hello', TWO_NODES)
  assert.equal(repo.cli('start', 'hello').code, 0)

  const r = repo.cli('logs', 'hello')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  assert.equal(r.stdout, repo.runFile('hello', 'events.log'))
  assert.match(r.stdout, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ {2}run +first#1 +start +\$ echo one$/m)
})

test('logs --item keeps only that item\'s lines', () => {
  const repo = new TestRepo()
  repo.writeFlow('hello', TWO_NODES)
  assert.equal(repo.cli('start', 'hello').code, 0)

  const run = repo.cli('logs', 'hello', '--item', 'run')
  const other = repo.cli('logs', 'hello', '--item', '501')

  assert.equal(run.code, 0, run.stderr + run.stdout)
  assert.equal(run.stdout, repo.runFile('hello', 'events.log'))
  assert.equal(other.code, 0, other.stderr + other.stdout)
  assert.equal(other.stdout, '')
})

const HANGING = `
nodes:
  - id: hang
    shell: 'touch "$HOME/ready"; sleep 300'
`

test('logs --follow, with no run named, finds the one unfinished run, prints new lines as they come and ends with the run', { timeout: 60_000 }, async () => {
  const repo = new TestRepo()
  repo.writeFlow('hello', HANGING)
  const run = repo.spawnCli('start', 'hello')
  await waitFor('the node to be ready', () => existsSync(join(repo.home, 'ready')))

  const follow = repo.spawnCli('logs', '--follow')
  try {
    await waitFor('the running node in the log', () => / {2}run +hang#1 +start /.test(follow.stdout()))
  } finally {
    run.child.kill('SIGINT')
  }
  assert.equal((await run.done).code, 130)
  const r = await follow.done

  assert.equal(r.code, 0, r.stderr + r.stdout)
  assert.equal(r.stdout, repo.runFile('hello', 'events.log'))
  assert.match(r.stdout, / {2}run +- +stop +run stopped · user/)
})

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

  for (const command of ['logs', 'stop']) {
    const r = repo.cli(command)

    assert.equal(r.code, 2, `${command}: ${r.stderr}${r.stdout}`)
    assert.match(r.stderr, /more than one unfinished run/)
    assert.match(r.stderr, /^ {2}hello-1\b/m)
    assert.match(r.stderr, /^ {2}hello-2\b/m)
  }
})

test('with no unfinished run, a command with no run named exits 2 and lists the runs it could name', () => {
  const repo = new TestRepo()
  repo.writeFlow('hello', TWO_NODES)
  assert.equal(repo.cli('start', 'hello').code, 0)

  const r = repo.cli('logs')

  assert.equal(r.code, 2, r.stderr + r.stdout)
  assert.match(r.stderr, /no unfinished run/)
  assert.match(r.stderr, /^ {2}hello\b/m)
})

test('runs lists this repo\'s runs newest first, with status·reason, items, start and elapsed, and the next command for a waiting run', () => {
  const repo = new TestRepo()
  repo.writeFlow('hello', TWO_NODES)
  repo.writeFlow('broken', FAILING)
  assert.equal(repo.cli('start', 'hello').code, 0)
  assert.equal(repo.cli('start', 'broken', '--spec', '7').code, 4)

  const r = repo.cli('runs')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  const rows = r.stdout.split('\n').filter((line) => /^(hello|broken-7) /.test(line))
  assert.deepEqual(rows.map((row) => row.split(' ')[0]), ['broken-7', 'hello'])
  assert.match(rows[0], /^broken-7 +waiting·needs-you +0\/0 +\d{4}-\d\d-\d\d \d\d:\d\d +\d+s$/)
  assert.match(rows[1], /^hello +finished +0\/0 +\d{4}-\d\d-\d\d \d\d:\d\d +\d+s$/)
  assert.match(r.stdout, /^ {2}next +project-flow resume broken-7$/m)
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

test('logs on a TTY shows local HH:MM:SS times and a glyph per mark', () => {
  const repo = new TestRepo()
  repo.writeFlow('hello', TWO_NODES)
  assert.equal(repo.cli('start', 'hello').code, 0)
  const utc = /^\d{4}-\d\d-\d\dT(\d\d):(\d\d):(\d\d)Z {2}run +first#1 +start /m.exec(repo.runFile('hello', 'events.log'))!
  // Asia/Kolkata is UTC+05:30 all year round.
  const minutes = (Number(utc[1]) * 60 + Number(utc[2]) + 5 * 60 + 30) % (24 * 60)
  const local = `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}:${utc[3]}`

  const r = repo.cliOnTty({ TZ: 'Asia/Kolkata' }, 'logs', 'hello')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  const plain = r.stdout.replace(new RegExp(String.fromCharCode(27) + '\\[[0-9;]*m', 'g'), '')
  assert.match(plain, new RegExp(`^${local} {2}run +first#1 +▶ \\$ echo one$`, 'm'))
  assert.match(plain, /^\d\d:\d\d:\d\d {2}run +first#1 +✓ exit 0$/m)
  assert.match(plain, /^\d\d:\d\d:\d\d {2}run +- +✓ run finished/m)
})
