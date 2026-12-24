import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { NAMES } from '../src/names.ts'
import { TestRepo } from './test-repo.ts'

const FLOW = `
run_branch: pf/hello
nodes:
  - id: first
    shell: echo one > one.txt
  - id: second
    shell: "echo out; echo err >&2"
`

const EVENT = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ) {2}(\S+) +(\S+) +(start|ok|fail|wait|skip|stop|tool) +(.*)$/

test('events.log has one fixed-column line per event, item `run` for top-level nodes', () => {
  const repo = new TestRepo()
  repo.writeFlow('hello', FLOW)

  const r = repo.cli('start', 'hello')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  const lines = repo.runFile('hello', 'events.log').trimEnd().split('\n')
  for (const line of lines) assert.match(line, EVENT)
  const cols = lines.map((l) => l.match(EVENT)!.slice(2, 5))
  assert.deepEqual(cols, [
    ['run', '-', 'start'],
    ['run', 'first#1', 'start'],
    ['run', 'first#1', 'ok'],
    ['run', 'second#1', 'start'],
    ['run', 'second#1', 'ok'],
    ['run', '-', 'ok'],
  ])
  const markColumn = new Set(lines.map((l) => l.search(/(start|ok) /)))
  assert.equal(markColumn.size, 1, 'marks line up in one column')
})

test('a failing node writes a fail line with its output tail', () => {
  const repo = new TestRepo()
  repo.writeFlow('hello', `
run_branch: pf/hello
nodes:
  - id: broken
    shell: "echo 'error: it broke'; exit 1"
`)

  const r = repo.cli('start', 'hello')

  assert.equal(r.code, 4)
  const log = repo.runFile('hello', 'events.log')
  assert.match(log, / {2}run +broken#1 +fail +.*error: it broke/)
})

test('each time a node runs it gets a log folder with its command and combined output, and the flow is snapshotted', () => {
  const repo = new TestRepo()
  repo.writeFlow('hello', FLOW)

  const r = repo.cli('start', 'hello')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  assert.deepEqual(readdirSync(join(repo.runHome('hello'), 'logs', 'run')).sort(), ['first-1', 'second-1'])
  assert.equal(repo.runFile('hello', 'logs/run/second-1/command.sh'), 'echo out; echo err >&2\n')
  assert.equal(repo.runFile('hello', 'logs/run/second-1/combined.log'), 'out\nerr\n')
  assert.equal(repo.runFile('hello', 'flow.yaml'), repo.read(`${NAMES.flowsFolder}/hello.yaml`))
})

test('state.json records the run and every node', () => {
  const repo = new TestRepo()
  repo.writeFlow('hello', FLOW)

  const r = repo.cli('start', 'hello')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  const state = JSON.parse(repo.runFile('hello', 'state.json'))
  assert.equal(state.id, 'hello')
  assert.equal(state.status, 'finished')
  assert.equal(state.branch, 'pf/hello')
  assert.equal(state.base, 'main')
  assert.equal(state.worktree, join(repo.runHome('hello'), 'run'))
  assert.equal(state.nodes.first.status, 'done')
  assert.equal(state.nodes.second.status, 'done')
  assert.equal(state.nodes.second.output, 'out')
})

test('two repos with the same folder name in different places have separate runs', () => {
  const first = new TestRepo()
  const second = new TestRepo({ home: first.home })
  assert.equal(first.name, second.name)
  first.writeFlow('hello', FLOW)
  second.writeFlow('hello', FLOW)

  const a = first.cli('start', 'hello')
  const b = second.cli('start', 'hello')

  assert.equal(a.code, 0, a.stderr + a.stdout)
  assert.equal(b.code, 0, b.stderr + b.stdout)
  assert.notEqual(first.runHome('hello'), second.runHome('hello'))
  assert.equal(JSON.parse(first.runFile('hello', 'state.json')).repo, first.dir)
  assert.equal(JSON.parse(second.runFile('hello', 'state.json')).repo, second.dir)
  assert.ok(first.git('worktree', 'list').includes(first.runHome('hello')), 'each run worktree belongs to its own repo')
  assert.ok(second.git('worktree', 'list').includes(second.runHome('hello')))
})

test('each of two repos with the same folder name lists and looks up only its own runs', () => {
  const first = new TestRepo()
  const second = new TestRepo({ home: first.home })
  first.writeFlow('hello', FLOW)
  first.writeFlow('other', FLOW.replace('pf/hello', 'pf/other'))
  second.writeFlow('hello', FLOW)
  assert.equal(first.cli('start', 'other').code, 0)
  assert.equal(second.cli('start', 'hello').code, 0)

  const listed = first.cli('stop')
  const lookedUp = first.cli('stop', 'hello')

  assert.deepEqual(readdirSync(join(first.runHome('other'), '..')), ['other'], 'the run homes of the first repo')
  assert.match(listed.stderr, /^ {2}other$/m)
  assert.doesNotMatch(listed.stderr, /hello/)
  assert.equal(lookedUp.code, 2)
  assert.match(lookedUp.stderr, /no run "hello"/)
})

test('a run home from before repo keys is still listed and looked up where it is', () => {
  const repo = new TestRepo()
  repo.writeFlow('hello', FLOW)
  assert.equal(repo.cli('start', 'hello').code, 0)
  const older = join(repo.home, NAMES.homeFolder, repo.name, 'hello')
  renameSync(join(repo.runHome('hello'), '..'), join(older, '..'))
  const state = JSON.parse(readFileSync(join(older, 'state.json'), 'utf8'))
  delete state.version
  delete state.repo
  writeFileSync(join(older, 'state.json'), JSON.stringify(state))

  const listed = repo.cli('stop')
  const lookedUp = repo.cli('stop', 'hello')

  assert.match(listed.stderr, /^ {2}hello$/m)
  assert.match(lookedUp.stderr, /run "hello" is not running \(finished\)/)
})
