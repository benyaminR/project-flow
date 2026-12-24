import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { isAlive, TestRepo, waitFor } from './test-repo.ts'

/** A node that leaves a change, starts a long-lived grandchild, says it is ready and hangs. */
const HANGING_FLOW = `
run_branch: pf/hello
nodes:
  - id: hang
    shell: 'echo wip > wip.txt; sleep 300 & echo $! > "$HOME/sleeper.pid"; touch "$HOME/ready"; wait'
  - id: after
    shell: echo never > never.txt
`

function readSleeperPid(repo: TestRepo): number {
  return Number(readFileSync(join(repo.home, 'sleeper.pid'), 'utf8'))
}

async function startHanging(repo: TestRepo) {
  repo.writeFlow('hello', HANGING_FLOW)
  const live = repo.spawnCli('start', 'hello')
  await waitFor('the node to be ready', () => existsSync(join(repo.home, 'ready')))
  return live
}

test('Ctrl-C stops the run: exit 130, stopped / user, the node interrupted, its process group killed, its changes left uncommitted', { timeout: 60_000 }, async () => {
  const repo = new TestRepo()
  const live = await startHanging(repo)
  const sleeper = readSleeperPid(repo)

  live.child.kill('SIGINT')
  const r = await live.done

  assert.equal(r.code, 130, r.stderr + r.stdout)
  await waitFor('the grandchild to die', () => !isAlive(sleeper), 5_000)
  const state = JSON.parse(repo.runFile('hello', 'state.json'))
  assert.equal(state.status, 'stopped')
  assert.equal(state.reason, 'user')
  assert.equal(state.nodes.hang.status, 'interrupted')
  assert.equal(state.nodes.after.status, 'pending')
  assert.equal(repo.git('rev-parse', 'pf/hello'), repo.git('rev-parse', 'main'))
  assert.match(repo.git('-C', state.worktree, 'status', '--porcelain'), /wip\.txt/)
  assert.match(repo.runFile('hello', 'events.log'), / {2}run +hang#1 +stop +/)
  assert.match(r.stdout, /stopped · user/)
})

test('`stop` from another terminal does what Ctrl-C does, and finds the one unfinished run by itself', { timeout: 60_000 }, async () => {
  const repo = new TestRepo()
  const live = await startHanging(repo)
  const sleeper = readSleeperPid(repo)

  // spawned, not run synchronously: a blocked test process could not reap the stopped orchestrator
  const s = await repo.spawnCli('stop').done
  if (s.code !== 0) live.child.kill('SIGKILL')
  assert.equal(s.code, 0, s.stderr + s.stdout)
  assert.match(s.stdout, /stopped hello/)
  const r = await live.done
  assert.equal(r.code, 130, r.stderr + r.stdout)
  await waitFor('the grandchild to die', () => !isAlive(sleeper), 5_000)
  const state = JSON.parse(repo.runFile('hello', 'state.json'))
  assert.equal(state.status, 'stopped')
  assert.equal(state.reason, 'user')
  assert.equal(state.nodes.hang.status, 'interrupted')
})

/** Like HANGING_FLOW, but the whole process group ignores TERM. */
const STUBBORN_FLOW = `
run_branch: pf/hello
nodes:
  - id: hang
    shell: 'trap "" TERM; sleep 300 & echo $! > "$HOME/sleeper.pid"; touch "$HOME/ready"; wait'
`

test('a process group that ignores TERM is killed 5 s after a stop', { timeout: 60_000 }, async () => {
  const repo = new TestRepo()
  repo.writeFlow('hello', STUBBORN_FLOW)
  const live = repo.spawnCli('start', 'hello')
  await waitFor('the node to be ready', () => existsSync(join(repo.home, 'ready')))
  const sleeper = readSleeperPid(repo)

  const stoppedAt = Date.now()
  live.child.kill('SIGINT')
  const r = await live.done

  assert.equal(r.code, 130, r.stderr + r.stdout)
  assert.ok(Date.now() - stoppedAt >= 4_500, 'TERM first, KILL only after 5 s')
  await waitFor('the grandchild to die', () => !isAlive(sleeper), 5_000)
  assert.equal(JSON.parse(repo.runFile('hello', 'state.json')).nodes.hang.status, 'interrupted')
})

test('a grandchild that ignores TERM is killed even when its shell exits on TERM', { timeout: 60_000 }, async () => {
  const repo = new TestRepo()
  repo.writeFlow('hello', `
run_branch: pf/hello
nodes:
  - id: hang
    shell: '(trap "" TERM; exec sleep 300) >/dev/null 2>&1 & echo $! > "$HOME/sleeper.pid"; touch "$HOME/ready"; wait'
`)
  const live = repo.spawnCli('start', 'hello')
  await waitFor('the node to be ready', () => existsSync(join(repo.home, 'ready')))
  const sleeper = readSleeperPid(repo)

  live.child.kill('SIGINT')
  const r = await live.done

  assert.equal(r.code, 130, r.stderr + r.stdout)
  await waitFor('the grandchild to die', () => !isAlive(sleeper), 1_000)
})

test('a second Ctrl-C kills at once', { timeout: 60_000 }, async () => {
  const repo = new TestRepo()
  repo.writeFlow('hello', STUBBORN_FLOW)
  const live = repo.spawnCli('start', 'hello')
  await waitFor('the node to be ready', () => existsSync(join(repo.home, 'ready')))
  const sleeper = readSleeperPid(repo)

  live.child.kill('SIGINT')
  await new Promise((r) => setTimeout(r, 300))
  const secondAt = Date.now()
  live.child.kill('SIGINT')
  const r = await live.done

  assert.equal(r.code, 130, r.stderr + r.stdout)
  assert.ok(Date.now() - secondAt < 4_500, 'killed without waiting out the 5 s grace')
  await waitFor('the grandchild to die', () => !isAlive(sleeper), 5_000)
})

test('a merge caught halfway by a stop is aborted, leaving the run branch clean', { timeout: 60_000 }, async () => {
  const repo = new TestRepo()
  repo.git('checkout', '-q', '-b', 'other')
  repo.write('other.txt', 'other\n')
  repo.git('add', '-A')
  repo.git('commit', '-q', '-m', 'other work')
  repo.git('checkout', '-q', 'main')
  repo.writeFlow('hello', `
run_branch: pf/hello
nodes:
  - id: merging
    shell: 'git merge -q --no-commit --no-ff other && touch "$HOME/ready" && sleep 300'
`)
  const live = repo.spawnCli('start', 'hello')
  await waitFor('the merge to be underway', () => existsSync(join(repo.home, 'ready')))

  live.child.kill('SIGINT')
  const r = await live.done

  assert.equal(r.code, 130, r.stderr + r.stdout)
  const state = JSON.parse(repo.runFile('hello', 'state.json'))
  assert.equal(state.nodes.merging.status, 'interrupted')
  assert.equal(repo.git('-C', state.worktree, 'status', '--porcelain'), '')
  assert.throws(() => repo.git('-C', state.worktree, 'rev-parse', '-q', '--verify', 'MERGE_HEAD'))
  assert.equal(repo.git('rev-parse', 'pf/hello'), repo.git('rev-parse', 'main'))
})

test('a node past its timeout fails and its whole process group is killed', { timeout: 60_000 }, async () => {
  const repo = new TestRepo()
  repo.writeFlow('hello', `
run_branch: pf/hello
nodes:
  - id: slow
    timeout: 1s
    shell: 'sleep 300 & echo $! > "$HOME/sleeper.pid"; wait'
`)

  const r = await repo.spawnCli('start', 'hello').done

  assert.equal(r.code, 4, r.stderr + r.stdout)
  await waitFor('the grandchild to die', () => !isAlive(readSleeperPid(repo)), 10_000)
  const state = JSON.parse(repo.runFile('hello', 'state.json'))
  assert.equal(state.nodes.slow.status, 'failed')
  assert.match(state.nodes.slow.failure, /timed out after 1s/)
})

test('a second start of a live run is refused and leaves the live run alone', { timeout: 60_000 }, async () => {
  const repo = new TestRepo()
  const live = await startHanging(repo)

  const second = await repo.spawnCli('start', 'hello').done
  live.child.kill('SIGINT')
  const r = await live.done

  assert.equal(second.code, 2, second.stderr + second.stdout)
  assert.match(second.stderr, /run "hello" is live \(pid \d+\)/)
  assert.match(second.stderr, /project-flow stop hello/)
  assert.equal(r.code, 130, 'the live run was still the one to stop')
})

test('a run whose orchestrator died shows as stopped / crashed, its stray children are killed, and start prints the cleanup commands', { timeout: 60_000 }, async () => {
  const repo = new TestRepo()
  const live = await startHanging(repo)
  const sleeper = readSleeperPid(repo)
  live.child.kill('SIGKILL')
  await live.done
  assert.ok(isAlive(sleeper), 'the child outlives its orchestrator in its own process group')
  const recorded = JSON.parse(repo.runFile('hello', 'run.json'))
  assert.equal(recorded.children.length, 1)

  const r = await repo.spawnCli('start', 'hello').done

  assert.equal(r.code, 2, r.stderr + r.stdout)
  await waitFor('the stray grandchild to die', () => !isAlive(sleeper), 5_000)
  assert.ok(!isAlive(-recorded.children[0].pid), 'the stray process group is gone')
  const state = JSON.parse(repo.runFile('hello', 'state.json'))
  assert.equal(state.status, 'stopped')
  assert.equal(state.reason, 'crashed')
  assert.match(r.stderr, /a run "hello" already exists \(stopped · crashed\)/)
  assert.match(r.stderr, new RegExp(`git worktree remove --force ${state.worktree}`))
  assert.match(r.stderr, /git branch -D pf\/hello/)
  assert.match(r.stderr, new RegExp(`rm -rf ${repo.runHome('hello')}`))
})

test('stop on a run whose orchestrator died reports it as stopped / crashed and kills its strays', { timeout: 60_000 }, async () => {
  const repo = new TestRepo()
  const live = await startHanging(repo)
  const sleeper = readSleeperPid(repo)
  live.child.kill('SIGKILL')
  await live.done

  const r = await repo.spawnCli('stop').done

  assert.equal(r.code, 2, r.stderr + r.stdout)
  assert.match(r.stderr, /run "hello" is not running \(stopped · crashed\)/)
  await waitFor('the stray grandchild to die', () => !isAlive(sleeper), 5_000)
})

test('Ctrl-C during an agent session kills the session\'s process group and leaves its changes uncommitted', { timeout: 60_000 }, async () => {
  const repo = new TestRepo()
  repo.scriptClaude({ sessions: [{ isHanging: true, writes: { 'wip.txt': 'wip\n' } }] })
  repo.writeFlow('hello', `
run_branch: pf/hello
nodes:
  - id: implement
    agent: Do the thing.
`)
  const live = repo.spawnCli('start', 'hello')
  const pidFile = join(repo.claudeDir, 'hang-0.pid')
  await waitFor('the session to be running', () => existsSync(pidFile))

  live.child.kill('SIGINT')
  const r = await live.done

  assert.equal(r.code, 130, r.stderr + r.stdout)
  const pid = Number(readFileSync(pidFile, 'utf8'))
  await waitFor('the session\'s group to die', () => !isAlive(pid), 10_000)
  const state = JSON.parse(repo.runFile('hello', 'state.json'))
  assert.equal(state.reason, 'user')
  assert.equal(state.nodes.implement.status, 'interrupted')
  assert.equal(repo.git('rev-parse', 'pf/hello'), repo.git('rev-parse', 'main'))
  assert.match(repo.git('-C', state.worktree, 'status', '--porcelain'), /wip\.txt/)
})

test('a run whose orchestrator died has its agent sessions killed as strays', { timeout: 60_000 }, async () => {
  const repo = new TestRepo()
  repo.scriptClaude({ sessions: [{ isHanging: true }] })
  repo.writeFlow('hello', `
run_branch: pf/hello
nodes:
  - id: implement
    agent: Do the thing.
`)
  const live = repo.spawnCli('start', 'hello')
  const pidFile = join(repo.claudeDir, 'hang-0.pid')
  await waitFor('the session to be running', () => existsSync(pidFile))
  const sessionChild = Number(readFileSync(pidFile, 'utf8'))
  live.child.kill('SIGKILL')
  await live.done
  assert.ok(isAlive(sessionChild), 'the session outlives its orchestrator in its own process group')

  const r = await repo.spawnCli('start', 'hello').done

  assert.equal(r.code, 2, r.stderr + r.stdout)
  await waitFor('the stray session to die', () => !isAlive(sessionChild), 5_000)
})

test('a run whose orchestrator died has its gate checks killed as strays', { timeout: 60_000 }, async () => {
  const repo = new TestRepo()
  repo.writeFlow('hello', `
run_branch: pf/hello
gates:
  slow:
    checks:
      - id: hang
        run: 'sleep 300 & echo $! > "$HOME/sleeper.pid"; touch "$HOME/ready"; wait'
nodes:
  - id: check
    gate: slow
`)
  const live = repo.spawnCli('start', 'hello')
  await waitFor('the check to be ready', () => existsSync(join(repo.home, 'ready')))
  const sleeper = readSleeperPid(repo)
  live.child.kill('SIGKILL')
  await live.done
  assert.ok(isAlive(sleeper), 'the check outlives its orchestrator in its own process group')

  const r = await repo.spawnCli('start', 'hello').done

  assert.equal(r.code, 2, r.stderr + r.stdout)
  await waitFor('the stray check to die', () => !isAlive(sleeper), 5_000)
})

test('a second Ctrl-C kills an agent session that ignores TERM at once', { timeout: 60_000 }, async () => {
  const repo = new TestRepo()
  repo.scriptClaude({ sessions: [{ isHanging: true, isTermIgnored: true }] })
  repo.writeFlow('hello', `
run_branch: pf/hello
nodes:
  - id: implement
    agent: Do the thing.
`)
  const live = repo.spawnCli('start', 'hello')
  const pidFile = join(repo.claudeDir, 'hang-0.pid')
  await waitFor('the session to be running', () => existsSync(pidFile))

  live.child.kill('SIGINT')
  await new Promise((r) => setTimeout(r, 300))
  const secondAt = Date.now()
  live.child.kill('SIGINT')
  const r = await live.done

  assert.equal(r.code, 130, r.stderr + r.stdout)
  assert.ok(Date.now() - secondAt < 4_500, 'killed without waiting out the 5 s grace')
})

test('an orchestrator keeps the Mac awake for as long as it lives, and a dry run does not', { timeout: 60_000 }, async () => {
  const repo = new TestRepo()
  // A stand-in for macOS's caffeinate, first on PATH: it says what it was asked and ends.
  writeFileSync(join(repo.claudeDir, 'bin', 'caffeinate'), '#!/bin/sh\necho "$@" >> "$HOME/caffeinate"\n')
  chmodSync(join(repo.claudeDir, 'bin', 'caffeinate'), 0o755)
  repo.writeFlow('hello', HANGING_FLOW)
  assert.equal(repo.cli('start', 'hello', '--dry-run').code, 0)
  assert.equal(existsSync(join(repo.home, 'caffeinate')), false)

  const live = repo.spawnCli('start', 'hello')
  await waitFor('the node to be ready', () => existsSync(join(repo.home, 'ready')))
  const pid = (JSON.parse(repo.runFile('hello', 'run.json')) as { pid: number }).pid
  live.child.kill('SIGINT')
  await live.done
  await waitFor('caffeinate to have been started', () => existsSync(join(repo.home, 'caffeinate')))

  assert.equal(readFileSync(join(repo.home, 'caffeinate'), 'utf8'), `-i -w ${pid}\n`)
})
