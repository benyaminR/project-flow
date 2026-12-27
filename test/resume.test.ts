import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { TestRepo, waitFor } from './test-repo.ts'

const readState = (repo: TestRepo, runId = 'hello') => JSON.parse(repo.runFile(runId, 'state.json'))

/** Starts the flow, waits for `$HOME/ready`, and stops the run with Ctrl-C. */
async function startAndStop(repo: TestRepo): Promise<void> {
  const live = repo.spawnCli('start', 'hello')
  await waitFor('the node to be ready', () => existsSync(join(repo.home, 'ready')))
  live.child.kill('SIGINT')
  const r = await live.done
  assert.equal(r.code, 130, r.stderr + r.stdout)
}

test('resume skips done nodes, renders their cached outputs, and runs the interrupted node again without charging its budget', { timeout: 60_000 }, async () => {
  const repo = new TestRepo()
  const h = repo.home
  repo.writeFlow('hello', `
run_branch: pf/hello
nodes:
  - id: discover
    shell: 'echo found >> ${h}/discover-runs; echo found-it'
  - id: work
    shell: 'if [ ! -f ${h}/ready ]; then touch ${h}/ready; sleep 300; fi; echo "{{discover.output}}" > got.txt'
  - id: check
    shell: 'true'
`)
  await startAndStop(repo)

  const r = repo.cli('resume')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  assert.equal(readFileSync(join(h, 'discover-runs'), 'utf8'), 'found\n', 'discover ran only once')
  assert.equal(repo.git('show', 'pf/hello:got.txt'), 'found-it')
  const s = readState(repo)
  assert.equal(s.status, 'finished')
  assert.equal(s.nodes.discover.runs, 1)
  assert.equal(s.nodes.work.runs, 2)
  assert.equal(s.nodes.work.status, 'done')
  assert.match(repo.runFile('hello', 'events.log'), / {2}run +work#2 +ok +/)
})

/** A two-node flow whose second node hangs the first time, so the run can be stopped there. */
const buildStoppableFlow = (h: string, after = 'true') => `
run_branch: pf/hello
nodes:
  - id: first
    shell: 'true'
  - id: work
    shell: 'if [ ! -f ${h}/ready ]; then touch ${h}/ready; sleep 300; fi; ${after}'
`

test('resume refuses with exit 2 when the flow file changed since the run started, and --accept-flow-changes resumes on the new flow', { timeout: 60_000 }, async () => {
  const repo = new TestRepo()
  repo.writeFlow('hello', buildStoppableFlow(repo.home))
  await startAndStop(repo)
  repo.writeFlow('hello', buildStoppableFlow(repo.home, 'touch changed.txt'))

  const refused = repo.cli('resume')

  assert.equal(refused.code, 2, refused.stderr + refused.stdout)
  assert.match(refused.stderr, /flow file .*changed/)
  assert.match(refused.stderr, /--accept-flow-changes/)
  assert.equal(readState(repo).status, 'stopped')

  const r = repo.cli('resume', '--accept-flow-changes')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  assert.ok(repo.git('ls-tree', '--name-only', 'pf/hello').split('\n').includes('changed.txt'), 'the new flow ran')
  assert.equal(repo.runFile('hello', 'flow.yaml'), repo.read('.project-flow/flows/hello.yaml'), 'the snapshot is the flow it resumed on')
})

test('a finished run can\'t be resumed', () => {
  const repo = new TestRepo()
  repo.writeFlow('hello', `
run_branch: pf/hello
nodes:
  - id: only
    shell: 'true'
`)
  assert.equal(repo.cli('start', 'hello').code, 0)

  const r = repo.cli('resume', 'hello')

  assert.equal(r.code, 2, r.stderr + r.stdout)
  assert.match(r.stderr, /finished/)
})

test('resume refuses with exit 2 when the run worktree is gone', { timeout: 60_000 }, async () => {
  const repo = new TestRepo()
  repo.writeFlow('hello', buildStoppableFlow(repo.home))
  await startAndStop(repo)
  repo.git('worktree', 'remove', '--force', readState(repo).worktree)

  const r = repo.cli('resume')

  assert.equal(r.code, 2, r.stderr + r.stdout)
  assert.match(r.stderr, /worktree .* is gone/)
  assert.equal(readState(repo).status, 'stopped')
})

test('resume refuses with exit 2 when a quarantined item\'s branch is gone', () => {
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
        shell: 'exit 1'
`)
  assert.equal(repo.cli('start', 'hello').code, 4)
  const item = readState(repo).nodes.units.items.a
  repo.git('worktree', 'remove', '--force', item.worktree)
  repo.git('branch', '-D', item.branch)

  const r = repo.cli('resume')

  assert.equal(r.code, 2, r.stderr + r.stdout)
  assert.match(r.stderr, /item a/)
  assert.match(r.stderr, /pf\/hello-a/)
})

test('resume refuses with exit 2 when claude is logged out', { timeout: 60_000 }, async () => {
  const repo = new TestRepo()
  repo.writeFlow('hello', buildStoppableFlow(repo.home))
  await startAndStop(repo)
  repo.scriptClaude({ isLoggedOut: true })

  const r = repo.cli('resume')

  assert.equal(r.code, 2, r.stderr + r.stdout)
  assert.match(r.stderr, /claude is not logged in/)
  assert.equal(readState(repo).status, 'stopped')
})

test('resume gives a quarantined item a fresh budget and runs it again, along with the items that depend on it', () => {
  const repo = new TestRepo()
  const h = repo.home
  // Before the fix the gate always fails; after it, the gate fails once more, so the item needs budget again.
  repo.writeFlow('hello', `
run_branch: pf/hello
gates:
  quick:
    checks:
      - { id: fixed, run: '[ -f ${h}/fixed ] && [ -f ${h}/second ] || { [ -f ${h}/fixed ] && touch ${h}/second; exit 1; }' }
nodes:
  - id: discover
    shell: echo '[{"id":"a"},{"id":"b","depends_on":["a"]}]'
  - id: units
    for_each: "{{discover.output}}"
    nodes:
      - id: implement
        max_runs: 2
        shell: 'echo {{item.id}} >> {{item.id}}.txt'
      - id: gate
        gate: quick
        retry_from: implement
      - id: integrate
        lock: merge
        nodes:
          - id: merge
            merge: {}
  - id: after
    shell: 'true'
`)
  assert.equal(repo.cli('start', 'hello').code, 4)
  const before = readState(repo).nodes.units.items
  assert.equal(before.a.status, 'quarantined')
  assert.equal(before.b.status, 'quarantined')
  repo.write('../home/fixed', '')

  const r = repo.cli('resume')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  const s = readState(repo)
  assert.equal(s.status, 'finished')
  assert.equal(s.nodes.units.items.a.status, 'done')
  assert.equal(s.nodes.units.items.a.nodes.implement.runs, 3)
  assert.equal(s.nodes.units.items.b.status, 'done')
  assert.equal(s.nodes.after.status, 'done')
  const files = repo.git('ls-tree', '--name-only', 'pf/hello').split('\n')
  assert.ok(files.includes('a.txt') && files.includes('b.txt'), files.join(' '))
})

test('a run whose later nodes an older version ran or skipped on an incomplete build runs them all again once the build is done', () => {
  const repo = new TestRepo()
  const h = repo.home
  repo.writeFlow('hello', `
run_branch: pf/hello
nodes:
  - id: discover
    shell: echo '[{"id":"a"}]'
  - id: units
    for_each: "{{discover.output}}"
    nodes:
      - { id: work, shell: '[ -f ${h}/fixed ]' }
  - { id: review, continue_on_error: true, shell: 'echo reviewed >> ${h}/reviews' }
  - { id: pr, shell: 'echo opened >> ${h}/prs' }
`)
  assert.equal(repo.cli('start', 'hello').code, 4)
  const old = readState(repo)
  old.nodes.review = { status: 'done', runs: 1, output: 'reviewed too early' }
  old.nodes.pr = { status: 'skipped', runs: 0 }
  writeFileSync(join(repo.runHome('hello'), 'state.json'), JSON.stringify(old))

  assert.equal(repo.cli('resume').code, 4)
  const again = readState(repo).nodes
  assert.deepEqual([again.review.status, again.pr.status], ['pending', 'pending'], 'what ran on the incomplete build no longer counts')
  assert.equal(existsSync(join(h, 'reviews')), false)

  repo.write('../home/fixed', '')
  const r = repo.cli('resume')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  assert.equal(readFileSync(join(h, 'reviews'), 'utf8'), 'reviewed\n')
  assert.equal(readFileSync(join(h, 'prs'), 'utf8'), 'opened\n')
})

test('resume runs the quarantined items of a for-each with continue_on_error again', () => {
  const repo = new TestRepo()
  const h = repo.home
  repo.writeFlow('hello', `
run_branch: pf/hello
nodes:
  - id: discover
    shell: echo '[{"id":"a"}]'
  - id: units
    for_each: "{{discover.output}}"
    continue_on_error: true
    nodes:
      - id: implement
        shell: '[ -f ${h}/fixed ] && echo {{item.id}} >> {{item.id}}.txt'
      - id: integrate
        lock: merge
        nodes:
          - id: merge
            merge: {}
  - id: after
    shell: 'true'
`)
  assert.equal(repo.cli('start', 'hello').code, 4)
  assert.equal(readState(repo).nodes.units.items.a.status, 'quarantined')
  repo.write('../home/fixed', '')

  const r = repo.cli('resume')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  const s = readState(repo)
  assert.equal(s.status, 'finished')
  assert.equal(s.nodes.units.items.a.status, 'done')
  assert.ok(repo.git('ls-tree', '--name-only', 'pf/hello').split('\n').includes('a.txt'))
})

test('an interrupted agent node runs again on resume as a fresh session with the continue hint, and its interrupted run costs no budget', () => {
  const repo = new TestRepo()
  const h = repo.home
  repo.scriptClaude({ sessions: [{ usageLimit: { resetsAt: 1_800_000_000 }, writes: { 'half.txt': 'half\n' } }, { writes: { 'rest.txt': 'rest\n' } }, {}] })
  repo.writeFlow('hello', `
run_branch: pf/hello
nodes:
  - id: implement
    max_runs: 2
    agent: Do the thing.
  - id: check
    retry_from: implement
    shell: '[ -f ${h}/checked ] || { touch ${h}/checked; exit 1; }'
`)
  assert.equal(repo.cli('start', 'hello').code, 75)

  const r = repo.cli('resume')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  const calls = repo.claudeSessions()
  assert.equal(calls.length, 3)
  assert.doesNotMatch(calls[0].prompt, /git log/)
  assert.match(calls[1].prompt, /^Do the thing\./)
  assert.match(calls[1].prompt, /continue/i)
  assert.match(calls[1].prompt, /git log/)
  assert.doesNotMatch(calls[2].prompt, /git log/, 'only the run after the interruption carries the hint')
  assert.equal(calls[1].cwd, calls[0].cwd, 'the same worktree')
  const s = readState(repo)
  assert.equal(s.status, 'finished')
  assert.equal(s.nodes.implement.runs, 3)
  const files = repo.git('ls-tree', '--name-only', 'pf/hello').split('\n')
  assert.ok(files.includes('half.txt') && files.includes('rest.txt'), files.join(' '))
})

test('an item stopped after its merge but inside its locked section takes the lock first on resume, and finishes the section before any other item enters', { timeout: 60_000 }, async () => {
  const repo = new TestRepo()
  const h = repo.home
  const events = join(repo.runHome('hello'), 'events.log')
  // b comes first in the list, but only reaches the lock once a holds it; a is stopped in reinstall, after its merge.
  repo.writeFlow('hello', `
run_branch: pf/hello
nodes:
  - id: discover
    shell: echo '[{"id":"b"},{"id":"a"}]'
  - id: units
    for_each: "{{discover.output}}"
    concurrency: 2
    nodes:
      - id: implement
        shell: 'echo {{item.id}} > {{item.id}}.txt; [ {{item.id}} = a ] || until grep -Eq "  a +integrate#1 +start" ${events}; do sleep 0.05; done'
      - id: integrate
        lock: merge
        nodes:
          - id: merge
            merge: {}
          - id: reinstall
            shell: 'if [ {{item.id}} = a ] && [ ! -f ${h}/ready ]; then until grep -Eq "  b +integrate#1 +wait" ${events}; do sleep 0.05; done; touch ${h}/ready; sleep 300; fi'
`)
  await startAndStop(repo)
  const stopped = readState(repo).nodes.units.items
  assert.equal(stopped.a.nodes.merge.status, 'done')
  assert.equal(stopped.a.nodes.reinstall.status, 'interrupted')
  assert.equal(stopped.b.nodes.merge.status, 'pending')

  const r = repo.cli('resume')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  const s = readState(repo)
  assert.equal(s.nodes.units.items.a.nodes.merge.runs, 1, 'a\'s merge is not run again')
  const log = readFileSync(events, 'utf8')
  const aDone = log.search(/ {2}a +integrate#\d+ +ok +lock merge released/)
  const bMerge = log.search(/ {2}b +merge#1 +start/)
  assert.ok(aDone !== -1 && bMerge !== -1, log)
  assert.ok(aDone < bMerge, `a leaves the section before b merges:\n${log}`)
  const files = repo.git('ls-tree', '--name-only', 'pf/hello').split('\n')
  assert.ok(files.includes('a.txt') && files.includes('b.txt'), files.join(' '))
  assert.equal(s.lastGreen, repo.git('rev-parse', 'pf/hello'))
})

test('after a usage limit in an item, resume runs its node again with the budget it had: the limited run is not charged', () => {
  const repo = new TestRepo()
  const h = repo.home
  // run 1 fails the check (charged), run 2 hits the usage limit (not charged), run 3 on resume passes.
  repo.scriptClaude({ sessions: [{}, { usageLimit: { resetsAt: 1_800_000_000 } }, { writes: { 'fixed.txt': 'fixed\n' } }] })
  repo.writeFlow('hello', `
run_branch: pf/hello
nodes:
  - id: discover
    shell: echo '[{"id":"a"}]'
  - id: units
    for_each: "{{discover.output}}"
    nodes:
      - id: implement
        max_runs: 2
        agent: Do it.
      - id: check
        retry_from: implement
        shell: '[ -f fixed.txt ] || [ -f ${h}/limited ] || { touch ${h}/limited; exit 1; }'
`)
  const stopped = repo.cli('start', 'hello')
  assert.equal(stopped.code, 75, stopped.stderr + stopped.stdout)
  assert.equal(readState(repo).nodes.units.items.a.status, 'pending')

  const r = repo.cli('resume')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  assert.equal(repo.claudeSessions().length, 3)
  const s = readState(repo)
  assert.equal(s.status, 'finished')
  assert.equal(s.nodes.units.items.a.nodes.implement.runs, 3)
})

const RESUMABLE_FLOW = (h: string) => `
run_branch: pf/hello
nodes:
  - id: work
    shell: 'if [ ! -f ${h}/ready ]; then touch ${h}/ready; sleep 300; fi; echo done > done.txt'
`

test('state.json carries its version, and a state written before versions is still resumed', { timeout: 60_000 }, async () => {
  const repo = new TestRepo()
  repo.writeFlow('hello', RESUMABLE_FLOW(repo.home))
  await startAndStop(repo)
  const state = readState(repo)
  assert.equal(state.version, 1)
  delete state.version
  writeFileSync(join(repo.runHome('hello'), 'state.json'), JSON.stringify(state))

  const r = repo.cli('resume', 'hello')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  assert.equal(readState(repo).status, 'finished')
  assert.equal(readState(repo).version, 1)
})

test('a state written by a newer project-flow is refused with exit 2 and a clear message, and left as it is', { timeout: 60_000 }, async () => {
  const repo = new TestRepo()
  repo.writeFlow('hello', RESUMABLE_FLOW(repo.home))
  await startAndStop(repo)
  const newer = { ...readState(repo), version: 99 }
  writeFileSync(join(repo.runHome('hello'), 'state.json'), JSON.stringify(newer))

  const r = repo.cli('resume', 'hello')

  assert.equal(r.code, 2, r.stderr + r.stdout)
  assert.match(r.stderr, /run "hello" was written by a newer project-flow \(state version 99; this one reads up to 1\)/)
  assert.deepEqual(readState(repo), newer)
})

test('two resumes at the same moment start one orchestrator; the other is refused with exit 2', { timeout: 60_000 }, async () => {
  const repo = new TestRepo()
  const h = repo.home
  repo.writeFlow('hello', `
run_branch: pf/hello
nodes:
  - id: work
    shell: 'if [ ! -f ${h}/ready ]; then touch ${h}/ready; sleep 300; fi; echo x >> ${h}/resumed; while [ ! -f ${h}/go ]; do sleep 0.05; done'
`)
  await startAndStop(repo)

  const resumes = [repo.spawnCli('resume', 'hello'), repo.spawnCli('resume', 'hello')]
  const ended: number[] = []
  resumes.forEach((r, n) => void r.done.then(() => ended.push(n)))
  const resumedCount = (): number => existsSync(join(h, 'resumed')) ? readFileSync(join(h, 'resumed'), 'utf8').split('\n').length - 1 : 0
  await waitFor('one resume to be refused, or both to run the node', () => ended.length > 0 || resumedCount() > 1)
  writeFileSync(join(h, 'go'), '')
  const results = await Promise.all(resumes.map((r) => r.done))

  assert.deepEqual(results.map((r) => r.code).sort(), [0, 2], results.map((r) => r.stderr).join('\n'))
  const refused = results.find((r) => r.code === 2)!
  assert.match(refused.stderr, /run "hello" is live \(pid \d+\)/)
  assert.equal(readFileSync(join(h, 'resumed'), 'utf8'), 'x\n', 'the node ran again once')
  assert.equal(repo.runFile('hello', 'events.log').match(/resumed on/g)?.length, 1)
  assert.equal(readState(repo).status, 'finished')
})

test('a claim left by a dead orchestrator doesn\'t block resume', { timeout: 60_000 }, async () => {
  const repo = new TestRepo()
  repo.writeFlow('hello', RESUMABLE_FLOW(repo.home))
  const live = repo.spawnCli('start', 'hello')
  await waitFor('the node to be ready', () => existsSync(join(repo.home, 'ready')))
  live.child.kill('SIGKILL')
  await live.done
  assert.ok(repo.runFileExists('hello', 'claim'), 'the dead orchestrator left its claim behind')

  const r = repo.cli('resume', 'hello')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  assert.equal(readState(repo).status, 'finished')
  assert.equal(repo.runFileExists('hello', 'claim'), false, 'the claim is let go once the run ends')
})
