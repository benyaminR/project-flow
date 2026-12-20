import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { TestRepo, waitFor } from './test-repo.ts'

/** The lines of `status` output, with trailing spaces dropped. */
const splitStatusLines = (stdout: string): string[] => stdout.split('\n').map((line) => line.trimEnd())

test('status prints the run\'s two lines and one line per top-level node, once, from another process', () => {
  const repo = new TestRepo()
  repo.writeFlow('hello', `
inputs:
  spec: { type: number }
  pr: { type: boolean, default: false }
run_branch: pf/{{inputs.spec}}
nodes:
  - id: discover
    shell: echo found
  - id: pr
    when: "{{inputs.pr}}"
    shell: echo opened
`)
  assert.equal(repo.cli('start', 'hello', '--spec', '412').code, 0)
  const lastGreen = repo.git('rev-parse', '--short=7', 'main')

  const r = repo.cli('status', 'hello-412')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  const out = splitStatusLines(r.stdout)
  assert.match(out[0], /^hello-412 {2}✓ finished {2}\d+s elapsed · started \d\d:\d\d:\d\d$/)
  assert.equal(out[1], `flow hello.yaml · spec=412 pr=false · run branch pf/412 · last green ${lastGreen} · items 0/0 done · 0 turns`)
  assert.equal(out[2], '')
  assert.match(out[3], /^✓ discover {2}\d+s$/)
  assert.match(out[4], /^– pr {8}skipped$/)
})

/** Stone's shape: implement → unit gate → a locked merge and full gate → close, one item retried once. */
const buildStoneShapedFlow = (bBreaks: string): string => `
run_branch: pf/hello
nodes:
  - id: discover
    shell: echo '[{"id":"a","title":"Auth schema"},{"id":"b","title":"Session store","depends_on":["a"]}]'
  - id: units
    for_each: "{{discover.output}}"
    concurrency: 2
    nodes:
      - id: implement
        max_runs: 2
        shell: echo {{item.id}} > {{item.id}}.txt
      - id: unit_gate
        retry_from: implement
        shell: 'if [ {{item.id}} = b ] && ${bBreaks}; then echo "b is red"; exit 1; fi'
      - id: integrate
        lock: merge
        nodes:
          - id: merge
            merge: {}
          - id: full_gate
            shell: "true"
      - id: close_issue
        shell: "true"
  - id: pr
    shell: echo opened
`

test('status prints one row per item, a column per node, the lock bracket, repeat counts, a legend and the recent events', () => {
  const repo = new TestRepo()
  const h = repo.home
  repo.writeFlow('hello', buildStoneShapedFlow(`[ ! -f ${h}/b-red ] && touch ${h}/b-red`))
  assert.equal(repo.cli('start', 'hello').code, 0)

  const r = repo.cli('status', 'hello')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  const out = splitStatusLines(r.stdout)
  const at = out.findIndex((line) => line.startsWith('✓ units'))
  assert.equal(out[at], '✓ units     for_each · concurrency 2 · 2/2 done')
  assert.equal(out[at + 1], `${' '.repeat(31)}┌ lock merge ┐`)
  assert.equal(out[at + 2], `${' '.repeat(20)}impl ugate │merge fgate │close   now`)
  assert.match(out[at + 3], /^ {2}✓ a Auth schema {4}✓ {5}✓ {3}│ {2}✓ {5}✓ {3}│ {2}✓ {5}done in \d+s$/)
  assert.match(out[at + 4], /^ {2}✓ b Session store {2}✓² {4}✓² {2}│ {2}✓ {5}✓ {3}│ {2}✓ {5}done in \d+s$/)
  assert.equal(out[at + 5], '  ✓ done  ·  ² = 2nd run')
  assert.match(out[at + 6], /^✓ pr {8}\d+s$/)
  assert.equal(out[at + 7], '')
  assert.equal(out[at + 8], `── recent ${'─'.repeat(40)}`)
  const recent = out.slice(at + 9, at + 15)
  for (const line of recent) assert.match(line, /^\d\d:\d\d:\d\d {2}\S+ +(\S+#\d+ +)?[▶✓✗⏸–◼] /)
  assert.match(recent[4], /^\d\d:\d\d:\d\d {2}run {2}pr#1 {11}✓ /)
  assert.match(recent[5], /^\d\d:\d\d:\d\d {2}run {17}✓ run finished in /)
})

test('status of a run waiting on quarantined items shows why each is stuck, ⏸ on the for-each, and the exit summary', () => {
  const repo = new TestRepo()
  repo.writeFlow('hello', buildStoneShapedFlow('true').replace(
    '{"id":"b","title":"Session store","depends_on":["a"]}',
    '{"id":"b","title":"Session store","depends_on":["a"]},{"id":"c","title":"Login form","depends_on":["b"]}',
  ))
  assert.equal(repo.cli('start', 'hello').code, 4)

  const r = repo.cli('status')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  const out = splitStatusLines(r.stdout)
  assert.match(out[0], /^hello {2}⏸ waiting · needs-you {2}\d+s elapsed/)
  assert.match(out[1], / · items 1\/3 done · 2 quarantined · 0 turns$/)
  const at = out.findIndex((line) => line.startsWith('⏸ units'))
  assert.equal(out[at], '⏸ units     for_each · concurrency 2 · 1/3 done')
  assert.match(out[at + 4], /^ {2}✗ b Session store {2}✓² {4}✗² {2}│ {2}· {5}· {3}│ {2}· {5}quarantined: budget used up$/)
  assert.match(out[at + 5], /^ {2}✗ c Login form {5}· {5}· {3}│ {2}· {5}· {3}│ {2}· {5}quarantined: depends on quarantined b$/)
  assert.equal(out[at + 6], '  ✓ done  ✗ failed  ·  ² = 2nd run')
  assert.equal(out[at + 7], '– pr        skipped')
  assert.match(r.stdout, /^waiting · needs-you {2}hello · items are quarantined {3}exit 4$/m)
  assert.match(r.stdout, /^ {2}✗ b · budget used up$/m)
})

test('status of a live run names the lock holder, the item waiting for the lock, the pending item and what the holder is running', { timeout: 60_000 }, async () => {
  const repo = new TestRepo()
  const h = repo.home
  const events = `${repo.runHome('hello')}/events.log`
  repo.writeFlow('hello', `
run_branch: pf/hello
nodes:
  - id: discover
    shell: echo '[{"id":"a"},{"id":"b"},{"id":"c","depends_on":["a"]}]'
  - id: units
    for_each: "{{discover.output}}"
    concurrency: 2
    nodes:
      - id: implement
        shell: 'echo {{item.id}} > {{item.id}}.txt; [ {{item.id}} = a ] || until grep -q "  a  *integrate#1  *start" ${events}; do sleep 0.05; done'
      - id: integrate
        lock: merge
        nodes:
          - id: merge
            merge: {}
          - id: reinstall
            shell: "true"
          - id: full_gate
            shell: 'if [ {{item.id}} = a ]; then until [ -f ${h}/release ]; do sleep 0.05; done; fi'
`)
  const run = repo.spawnCli('start', 'hello')
  try {
    await waitFor('b to wait for the lock', () => repo.runFileExists('hello', 'events.log') && / {2}b +integrate#1 +wait /.test(repo.runFile('hello', 'events.log'))
      && / {2}a +full_gate#1 +start /.test(repo.runFile('hello', 'events.log')))

    const r = repo.cli('status')

    assert.equal(r.code, 0, r.stderr + r.stdout)
    const out = splitStatusLines(r.stdout)
    assert.match(out[0], /^hello {2}● running {2}\d+s elapsed/)
    const at = out.findIndex((line) => line.startsWith('● units'))
    assert.equal(out[at], '● units     for_each · concurrency 2 · 0/3 done')
    assert.equal(out[at + 1], `${' '.repeat(11)}┌─ lock merge ▸a ──┐`)
    assert.equal(out[at + 2], `${' '.repeat(6)}impl │merge  rein fgate │  now`)
    assert.match(out[at + 3], /^ {2}● a {2}✓ {3}│ {2}✓ {5}✓ {5}● {3}│ {2}full_gate \d+s$/)
    assert.match(out[at + 4], /^ {2}⧗ b {2}✓ {3}│ {2}⧗ {5}· {5}· {3}│ {2}waiting for lock merge \(held by a\)$/)
    assert.match(out[at + 5], /^ {2}· c {2}· {3}│ {2}· {5}· {5}· {3}│ {2}pending · after a$/)
    assert.equal(out[at + 6], '  ✓ done  ● running  ⧗ waiting for lock  ·  ² = 2nd run')
  } finally {
    writeFileSync(join(h, 'release'), '')
  }
  assert.equal((await run.done).code, 0)
})

test('the now column shows a running agent node\'s elapsed time and its session\'s last tool call', { timeout: 60_000 }, async () => {
  const repo = new TestRepo()
  repo.scriptClaude({ sessions: [{ tools: [{ name: 'Read', input: { file_path: '__WORKTREE__/GLOSSARY.md' } }], isHanging: true }] })
  repo.writeFlow('hello', `
run_branch: pf/hello
nodes:
  - id: discover
    shell: echo '[{"id":"a"}]'
  - id: units
    for_each: "{{discover.output}}"
    nodes:
      - id: implement
        agent: Build it.
`)
  const run = repo.spawnCli('start', 'hello')
  let r
  try {
    await waitFor('the tool call', () => repo.runFileExists('hello', 'events.log') && / {2}a +implement#1 +tool /.test(repo.runFile('hello', 'events.log')))
    r = repo.cli('status', 'hello')
  } finally {
    // The hanging session is its own process group, led by the fake claude.
    const sleeper = Number(readFileSync(join(repo.claudeDir, 'hang-0.pid'), 'utf8'))
    const group = Number(spawnSync('ps', ['-o', 'pgid=', '-p', String(sleeper)], { encoding: 'utf8' }).stdout.trim())
    if (group > 0) process.kill(-group, 'SIGKILL')
    run.child.kill('SIGKILL')
  }
  await run.done

  assert.equal(r.code, 0, r.stderr + r.stdout)
  const row = splitStatusLines(r.stdout).find((line) => line.startsWith('  ● a'))
  assert.match(row ?? '', /^ {2}● a {2}● {5}implement \d+s {2}▸ Read GLOSSARY\.md$/)
})

test('once a run is stopped its in-flight for-each shows ◼ and the interrupted node ◌', { timeout: 60_000 }, async () => {
  const repo = new TestRepo()
  repo.writeFlow('hello', `
run_branch: pf/hello
nodes:
  - id: discover
    shell: echo '[{"id":"a"}]'
  - id: units
    for_each: "{{discover.output}}"
    nodes:
      - id: implement
        shell: 'touch "$HOME/ready"; sleep 300'
`)
  const run = repo.spawnCli('start', 'hello')
  await waitFor('the node to be ready', () => existsSync(join(repo.home, 'ready')))
  run.child.kill('SIGINT')
  assert.equal((await run.done).code, 130)

  const r = repo.cli('status', 'hello')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  const out = splitStatusLines(r.stdout)
  assert.match(out[0], /^hello {2}◼ stopped · user {2}\d+s elapsed/)
  const at = out.findIndex((line) => line.startsWith('◼ units'))
  assert.equal(out[at], '◼ units     for_each · concurrency 1 · 0/1 done')
  assert.match(out[at + 2], /^ {2}● a {2}◌ {5}implement \d+s$/)
  assert.equal(out[at + 3], '  ✓ done  ◌ interrupted  ·  ² = 2nd run')
})

test('a running on_failure handler shows ⚑ on the failed node, and nodes a retry will run again show ↻', { timeout: 60_000 }, async () => {
  const repo = new TestRepo()
  const h = repo.home
  repo.writeFlow('hello', `
run_branch: pf/hello
handlers:
  - id: reset
    shell: 'touch ${h}/in-reset; until [ -f ${h}/go-reset ]; do sleep 0.05; done'
nodes:
  - id: discover
    shell: echo '[{"id":"a"}]'
  - id: units
    for_each: "{{discover.output}}"
    nodes:
      - id: implement
        max_runs: 2
        shell: 'if [ -f ${h}/in-reset ]; then touch ${h}/in-retry; until [ -f ${h}/go-retry ]; do sleep 0.05; done; fi'
      - id: lint
        shell: "true"
      - id: unit_gate
        retry_from: implement
        on_failure: [reset]
        shell: '[ -f ${h}/in-retry ]'
      - id: close_issue
        shell: "true"
`)
  const run = repo.spawnCli('start', 'hello')
  let handling, retrying
  try {
    await waitFor('the handler', () => existsSync(join(h, 'in-reset')))
    handling = repo.cli('status', 'hello')
    writeFileSync(join(h, 'go-reset'), '')
    await waitFor('the retry', () => existsSync(join(h, 'in-retry')))
    retrying = repo.cli('status', 'hello')
  } finally {
    writeFileSync(join(h, 'go-reset'), '')
    writeFileSync(join(h, 'go-retry'), '')
  }
  assert.equal((await run.done).code, 0)

  const row = (r: { stdout: string }): string => splitStatusLines(r.stdout).find((line) => line.startsWith('  ● a')) ?? ''
  assert.match(row(handling), /^ {2}● a {2}✓ {5}✓ {5}⚑ {5}· {5}reset ← on_failure of unit_gate \d+s$/)
  assert.match(handling.stdout, /^ {2}✓ done {2}⚑ on_failure running {2}· {2}² = 2nd run$/m)
  assert.match(row(retrying), /^ {2}● a {2}●² {4}↻ {5}✗ {5}· {5}implement #2 run 2\/2 \d+s$/)
  assert.match(retrying.stdout, /^ {2}✓ done {2}● running {2}✗ failed {2}↻ will run again {2}· {2}² = 2nd run$/m)
})

test('status of a run stopped by a usage limit shows ◼, the interrupted node and the reset in the summary', () => {
  const repo = new TestRepo()
  const resetsAt = Math.floor(Date.now() / 1000) + 3600
  repo.scriptClaude({ sessions: [{ usageLimit: { resetsAt }, turns: 3 }] })
  repo.writeFlow('hello', `
run_branch: pf/hello
nodes:
  - id: discover
    shell: echo '[{"id":"a","title":"Auth schema"}]'
  - id: units
    for_each: "{{discover.output}}"
    nodes:
      - id: implement
        agent: Build it.
`)
  assert.equal(repo.cli('start', 'hello').code, 75)

  const r = repo.cli('status', 'hello')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  const out = splitStatusLines(r.stdout)
  assert.match(out[0], /^hello {2}◼ stopped · usage-limit {2}\d+s elapsed/)
  assert.match(out[1], / · items 0\/1 done · 3 turns$/)
  const at = out.findIndex((line) => line.startsWith('◼ units'))
  assert.match(out[at + 2], /^ {2}● a Auth schema {2}◌ {5}implement \d+s$/)
  assert.equal(out[at + 3], '  ✓ done  ◌ interrupted  ·  ² = 2nd run')
  assert.match(r.stdout, /^stopped · usage-limit {2}hello · resets .* {3}exit 75$/m)
})

test('a run stopped by a usage limit inside a locked section still names the lock holder and the item waiting for it', { timeout: 60_000 }, () => {
  const repo = new TestRepo()
  const events = `${repo.runHome('hello')}/events.log`
  repo.scriptClaude({ sessions: [{ usageLimit: { resetsAt: Math.floor(Date.now() / 1000) + 3600 }, turns: 1 }] })
  repo.writeFlow('hello', `
run_branch: pf/hello
nodes:
  - id: discover
    shell: echo '[{"id":"a"},{"id":"b"}]'
  - id: units
    for_each: "{{discover.output}}"
    concurrency: 2
    nodes:
      - id: implement
        shell: 'echo {{item.id}} > {{item.id}}.txt; [ {{item.id}} = a ] || until grep -q "  a  *integrate#1  *start" ${events}; do sleep 0.05; done'
      - id: integrate
        lock: merge
        nodes:
          - id: merge
            merge: {}
          - id: hold
            shell: 'until grep -q "  b  *integrate#1  *wait" ${events}; do sleep 0.05; done'
          - id: work
            agent: Build it.
`)
  assert.equal(repo.cli('start', 'hello').code, 75)

  const r = repo.cli('status', 'hello')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  const out = splitStatusLines(r.stdout)
  assert.match(out[0], /^hello {2}◼ stopped · usage-limit {2}\d+s elapsed/)
  const at = out.findIndex((line) => line.startsWith('◼ units'))
  assert.equal(out[at + 1], `${' '.repeat(11)}┌─ lock merge ▸a ──┐`)
  assert.equal(out[at + 2], `${' '.repeat(6)}impl │merge  hold  work │  now`)
  assert.match(out[at + 3], /^ {2}● a {2}✓ {3}│ {2}✓ {5}✓ {5}◌ {3}│ {2}work \d+s$/)
  assert.equal(out[at + 4], '  ⧗ b  ✓   │  ⧗     ·     ·   │  waiting for lock merge (held by a)')
  assert.equal(out[at + 5], '  ✓ done  ◌ interrupted  ⧗ waiting for lock  ·  ² = 2nd run')
})

/** Terminal output as text: colour and cursor codes dropped. */
const stripTerminalCodes = (text: string): string => text.replace(new RegExp(`${String.fromCharCode(27)}\\[[0-9;?]*[A-Za-z]`, 'g'), '')

test('start on a TTY redraws the grid and then prints the exit summary', () => {
  const repo = new TestRepo()
  repo.writeFlow('hello', buildStoneShapedFlow('false'))

  const r = repo.cliOnTty({}, 'start', 'hello')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  const out = stripTerminalCodes(r.stdout)
  assert.match(out, /^hello {2}✓ finished {2}\d+s elapsed/m)
  assert.match(out, /^✓ units {5}for_each · concurrency 2 · 2\/2 done$/m)
  assert.match(out, /^── recent ─+$/m)
  assert.match(out, /^finished {2}hello in \d+s {3}exit 0$/m)
  assert.ok(out.lastIndexOf('── recent') < out.indexOf('finished  hello in'), 'the summary comes after the last grid')
  assert.doesNotMatch(out, /^\d{4}-\d\d-\d\dT\S+Z {2}run /m, 'no plain stream lines')
})

test('start --plain on a TTY prints the plain stream and the exit summary, with no grid', () => {
  const repo = new TestRepo()
  repo.writeFlow('hello', buildStoneShapedFlow('false'))

  const r = repo.cliOnTty({}, 'start', 'hello', '--plain')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  assert.match(r.stdout, /^\d{4}-\d\d-\d\dT\S+Z {2}run +discover#1 +start +\$ echo/m)
  assert.match(r.stdout, /^finished {2}hello in \d+s {3}exit 0$/m)
  assert.doesNotMatch(r.stdout, /── recent/)
  assert.ok(!r.stdout.includes(`${String.fromCharCode(27)}[`), 'no colour or cursor codes')
})
