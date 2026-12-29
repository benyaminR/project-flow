// The guided flow's small scripts on their own: the mutation testing of the gates, and which test paths
// are walked again after the changes.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { availableParallelism, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { flattenLockBlocks, loadFlow, parseDuration, type CheckOrGroup } from '../src/flow.ts'

const SCRIPTS = join(import.meta.dirname, '..', 'guided', 'scripts', 'guided')

function runScript(name: string, args: string[], { cwd, env = {} }: { cwd: string, env?: Record<string, string> }): string {
  const r = spawnSync(process.execPath, [join(SCRIPTS, name), ...args], { cwd, encoding: 'utf8', env: { ...process.env, ...env } })
  assert.equal(r.status, 0, r.stderr)
  return r.stdout.trim()
}

/** An empty project. */
function project(): string {
  return mkdtempSync(join(tmpdir(), 'guided-scripts-'))
}

/**
 * Stands in for Stryker: every `return` in a file it is told to mutate is a mistake, noticed unless its
 * line says `weak`, or `stale` while something is known from an earlier gate. It writes down what it was given.
 */
const FAKE_STRYKER = `import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
const arg = (name) => process.argv[process.argv.indexOf(name) + 1]
const known = arg('--incrementalFile')
const targets = arg('--mutate').split(',').map((f) => f.replace(/\\[(.)\\]/g, '$1'))
const files = [...new Set(targets.map((f) => f.replace(/:\\d+-\\d+$/, '')))]
for (let i = 0; i < Number(process.env.NOISE ?? 0); i++) console.log('[Survived] ' + 'x'.repeat(90))
appendFileSync(process.env.CALLS, JSON.stringify({ files: targets, isKnown: existsSync(known), cwd: process.cwd(), concurrency: Number(arg('--concurrency')), isStaticIgnored: process.argv.includes('--ignoreStatic') }) + '\\n')
if (files.some((f) => readFileSync(f, 'utf8').includes('broken'))) { console.log('There were failed tests in the initial test run.'); process.exit(1) }
const report = { files: Object.fromEntries(files.map((f) => {
  const source = readFileSync(f, 'utf8')
  const mutants = source.split('\\n').flatMap((line, i) => line.includes('return') ? [{ mutatorName: 'BlockStatement', replacement: '{}', location: { start: { line: i + 1 }, end: { line: i + 1 } },
    status: line.includes('weak') || (line.includes('stale') && existsSync(known)) ? 'Survived' : 'Killed' }] : [])
  return [f, { source, mutants }]
})) }
mkdirSync('reports/mutation', { recursive: true })
writeFileSync('reports/mutation/mutation.json', JSON.stringify(report))
writeFileSync(known, '{}')
`

/** A repo with two workspaces that have mutation testing, held to 80 %, and one that has none; `check` runs the gate's check on what changed since. */
function mutationRepo() {
  const dir = project()
  const home = project()
  const calls = join(home, 'calls')
  const git = (...args: string[]) => spawnSync('git', args, { cwd: dir, encoding: 'utf8' }).stdout.trim()
  const write = (path: string, text: string) => {
    mkdirSync(dirname(join(dir, path)), { recursive: true })
    writeFileSync(join(dir, path), text)
  }
  for (const name of ['apps/api', 'packages/shared']) {
    write(`${name}/package.json`, JSON.stringify({ name, scripts: { mutation: 'node stryker.mjs' } }))
    write(`${name}/stryker.config.json`, JSON.stringify({ mutate: ['src/**/*.ts', '!src/**/*.test.ts'], thresholds: { break: 80 } }))
    write(`${name}/stryker.mjs`, FAKE_STRYKER)
    write(`${name}/src/old.ts`, 'return weak\n'.repeat(20))
  }
  write('apps/web/src/page.ts', 'return weak\n')
  write('.gitignore', 'node_modules\nreports\n')
  write('node_modules/left/index.js', '')
  git('init', '-q')
  git('add', '-A')
  git('-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', 'before')
  const since = git('rev-parse', 'HEAD')
  const check = (env: Record<string, string> = {}) => {
    rmSync(calls, { force: true })
    const r = spawnSync(process.execPath, [join(SCRIPTS, 'check-mutation.mjs')], { cwd: dir, encoding: 'utf8', env: {
      ...process.env, CALLS: calls, PROJECT_FLOW_CHANGED_SINCE: since, PROJECT_FLOW_RUN_HOME: home, PROJECT_FLOW_LOG_FOLDER: home, ...env,
    } })
    const ran = existsSync(calls) ? readFileSync(calls, 'utf8').trim().split('\n').map((line) => JSON.parse(line) as { files: string[], isKnown: boolean, cwd: string, concurrency: number, isStaticIgnored: boolean }) : []
    return { code: r.status, out: r.stdout + r.stderr, ran }
  }
  return { dir, home, git, write, check }
}

test('mutation testing has nothing to check without a start, without a covered file that changed, or without Stryker', () => {
  const repo = mutationRepo()
  repo.write('apps/web/src/page.ts', 'return weak + 1\n')
  repo.write('apps/api/src/total.test.ts', 'return weak\n')
  for (const [env, why] of [[{ PROJECT_FLOW_CHANGED_SINCE: '' }, /nothing says where the changes began/], [{}, /no changed file is one/]] as const) {
    const { code, out, ran } = repo.check(env)
    assert.equal(code, 0, out)
    assert.match(out, why)
    assert.deepEqual(ran, [])
  }
  repo.git('rm', '-q', '-r', '--cached', 'apps/api/stryker.config.json', 'packages/shared/stryker.config.json')
  assert.match(repo.check().out, /no workspace has a stryker\.config\.json/)
})

test('mutation testing tries only the files that changed, in a copy, and leaves the worktree as it was', () => {
  const repo = mutationRepo()
  repo.write('apps/api/src/total.ts', 'return 1\n'.repeat(12))
  repo.write('apps/api/src/orders/[id].ts', 'return 1\n')
  const status = repo.git('status', '--short', '--ignored')

  const { code, out, ran } = repo.check()

  assert.equal(code, 0, out)
  assert.match(out, /apps\/api: the tests notice 13 of 13 mistakes \(100\.0 %, the bar is 80 %\)/)
  assert.deepEqual(ran.map((r) => r.files.sort()), [['src/orders/[id].ts', 'src/total.ts']])
  assert.equal(ran[0].concurrency, Math.max(4, Math.floor(availableParallelism() / 2)))
  assert.equal(ran[0].isStaticIgnored, true, 'a mistake runs only the tests that touch it')
  assert.ok(!ran[0].cwd.startsWith(realpathSync(repo.dir)), 'it ran in a copy')
  assert.equal(existsSync(ran[0].cwd), false, 'the copy is gone')
  assert.equal(repo.git('status', '--short', '--ignored'), status)
})

test('tests that notice too few mistakes fail the check, with each mistake, its line and what to do about it', () => {
  const repo = mutationRepo()
  repo.write('apps/api/src/total.ts', `${'return 1\n'.repeat(7)}${'return weak\n'.repeat(3)}`)
  repo.write('packages/shared/src/sum.ts', 'return 1\n'.repeat(10))

  const { code, out } = repo.check()

  assert.equal(code, 1, out)
  const tail = out.trimEnd().split('\n').slice(-20).join('\n')
  assert.match(tail, /packages\/shared: the tests notice 10 of 10/)
  assert.match(tail, /apps\/api: the tests notice 7 of 10 mistakes \(70\.0 %, the bar is 80 %\)/)
  assert.match(tail, /Read .*weak-tests\.md first/)
  const list = readFileSync(join(repo.home, 'weak-tests.md'), 'utf8')
  assert.match(list, /## apps\/api: the tests notice 7 of 10[^]*- `src\/total\.ts:8` `return weak`: BlockStatement → `\{\}`/)
  assert.doesNotMatch(list, /## packages\/shared/)
  assert.match(list, /Write the tests that are missing/)
})

test('a file that was there before is held to its changed lines only, whatever the rest of it does', () => {
  const repo = mutationRepo()
  // 20 lines nobody notices were there before; two good ones are added, in two places.
  repo.write('apps/api/src/old.ts', `return 1\n${'return weak\n'.repeat(20)}return 2\n`)
  const good = repo.check()
  assert.equal(good.code, 0, good.out)
  assert.deepEqual(good.ran.map((r) => r.files), [['src/old.ts:1-1', 'src/old.ts:22-22']])
  assert.match(good.out, /the tests notice 2 of 2 mistakes/)

  repo.write('apps/api/src/old.ts', `return weak + 1\nreturn weak + 2\n${'return weak\n'.repeat(18)}`)
  const bad = repo.check()
  assert.equal(bad.code, 1, bad.out)
  assert.match(bad.out, /the tests notice 0 of 2 mistakes/)

  repo.write('apps/api/src/old.ts', 'return weak\n'.repeat(5))
  assert.match(repo.check().out, /no changed file is one that mutation testing covers/)
})

test('a long result still ends with the score and where the list is, read through a pipe', () => {
  const repo = mutationRepo()
  repo.write('apps/api/src/total.ts', 'return weak\n'.repeat(3))
  const { code, out } = repo.check({ NOISE: '3000' })
  assert.equal(code, 1)
  assert.ok(out.length > 250_000, `${out.length} characters arrived`)
  assert.match(out.trimEnd().split('\n').slice(-2).join('\n'), /the tests notice 0 of 3 mistakes[^]*Read .*weak-tests\.md first/)
})

test('a workspace that does not say which test touches what still runs, as Stryker refuses the shortcut there', () => {
  const repo = mutationRepo()
  repo.write('apps/api/stryker.config.json', JSON.stringify({ mutate: ['src/**/*.ts'], coverageAnalysis: 'off', thresholds: { break: 80 } }))
  repo.write('apps/api/src/total.ts', 'return 1\n')
  const { code, out, ran } = repo.check()
  assert.equal(code, 0, out)
  assert.equal(ran[0].isStaticIgnored, false)
})

test('of only a few mistakes one may go unnoticed, and not two', () => {
  const repo = mutationRepo()
  repo.write('apps/api/src/total.ts', 'return 1\nreturn weak\n')
  assert.equal(repo.check().code, 0)
  repo.write('apps/api/src/total.ts', 'return 1\nreturn weak\nreturn weak\n')
  assert.equal(repo.check().code, 1)
})

test('what an earlier gate found out is used again, but never fails a gate by itself', () => {
  const repo = mutationRepo()
  repo.write('apps/api/src/total.ts', 'return 1\n')
  assert.deepEqual(repo.check().ran.map((r) => r.isKnown), [false])
  assert.deepEqual(repo.check().ran.map((r) => r.isKnown), [true])
  repo.write('apps/api/src/total.ts', 'return stale\n'.repeat(3))
  const { code, out, ran } = repo.check()
  assert.equal(code, 0, out)
  assert.deepEqual(ran.map((r) => r.isKnown), [true, false])
})

test('mutation testing that is stopped, as by a gate that fails beside it, leaves no copy behind', async () => {
  const repo = mutationRepo()
  repo.write('apps/api/src/total.ts', 'return 1\n')
  repo.write('apps/api/stryker.mjs', `import { mkdirSync, writeFileSync } from 'node:fs'
writeFileSync(process.env.CALLS, process.cwd())
const write = () => { mkdirSync('late', { recursive: true }); writeFileSync('late/file', '') }
process.on('SIGTERM', () => { setTimeout(() => { write(); process.exit(1) }, 300) })
setInterval(write, 20)`)
  const calls = join(repo.home, 'calls')
  const child = spawn(process.execPath, [join(SCRIPTS, 'check-mutation.mjs')], { cwd: repo.dir, detached: true, stdio: 'ignore',
    env: { ...process.env, CALLS: calls, PROJECT_FLOW_CHANGED_SINCE: repo.git('rev-parse', 'HEAD'), PROJECT_FLOW_RUN_HOME: repo.home, PROJECT_FLOW_LOG_FOLDER: repo.home } })
  const ended = new Promise((resolve) => child.on('close', resolve))
  while (!existsSync(calls) || !readFileSync(calls, 'utf8')) await new Promise((resolve) => setTimeout(resolve, 50))

  process.kill(-child.pid!, 'SIGTERM')

  assert.equal(await ended, 1)
  assert.equal(existsSync(readFileSync(calls, 'utf8')), false)
})

test('mutation testing that cannot run fails the check with what it printed', () => {
  const repo = mutationRepo()
  repo.write('apps/api/src/total.ts', 'broken\n')
  const { code, out } = repo.check()
  assert.equal(code, 1)
  assert.match(out, /apps\/api: the mutation testing could not run\nRead /)
  assert.match(readFileSync(join(repo.home, 'weak-tests.md'), 'utf8'), /could not run[^]*There were failed tests/)
})

test('walked again are the test paths the review names, those a changed gap was seen on, and those with an untested step, each with every decision', () => {
  const cwd = project()
  const path = (id: string) => ({ id, title: id, needs: '', steps: [{ do: 'Open', see: 'It' }] })
  writeFileSync(join(cwd, 'paths.json'), JSON.stringify({ test_paths: ['login', 'export', 'offline', 'profile', 'goals'].map(path) }))
  const env = {
    GAPS: JSON.stringify([{ number: 1, title: 'Empty export', mismatches: [{ path: 'export', step: 1 }] }, { number: 2, title: 'Blue profile', mismatches: [{ path: 'profile', step: 1 }] }, { number: 3, title: 'Slow' }]),
    WORK: JSON.stringify([{ number: 1, title: 'Empty export', decision: 'Fill it', explanation: 'Every order is in it.' }]),
    DECISIONS: JSON.stringify([{ title: 'Empty export', answer: 'Fill it' }, { title: 'Blue profile', answer: 'Leave it as it is' }, { title: 'Slow', answer: null }]),
    TEST_REPORT: JSON.stringify({ paths: [{ id: 'offline', steps: [{ step: 1, result: 'not-tested' }] }] }),
  }
  const pick = () => {
    runScript('pick-retest.mjs', ['paths.json', 'changed.json', 'retest.json'], { cwd, env })
    return JSON.parse(readFileSync(join(cwd, 'retest.json'), 'utf8')).test_paths as { id: string, decided: unknown }[]
  }

  writeFileSync(join(cwd, 'changed.json'), '["login"]')
  const picked = pick()
  assert.deepEqual(picked.map((p) => p.id), ['login', 'export', 'offline'])
  assert.deepEqual(picked[0].decided, [{ number: 1, text: 'Empty export: Fill it (Every order is in it.)' }, { number: 2, text: 'Blue profile: Leave it as it is' }])

  for (const unreadable of ['["no-such-path"]', 'not json at all']) {
    writeFileSync(join(cwd, 'changed.json'), unreadable)
    assert.equal(pick().length, 5, `all are walked when the review wrote ${unreadable}`)
  }
})

/** Runs map-version.mjs with a fake `gh` that answers with these tickets, and keeps its calls. */
function readMapVersion(home: string, issue: unknown, args = ['7', join(home, 'map.json')]): { version: string, calls: string[] } {
  const calls = join(home, 'calls')
  rmSync(calls, { force: true })
  writeFileSync(join(home, 'reply.json'), JSON.stringify({ data: { repository: { issue } } }))
  writeFileSync(join(home, 'gh'), `#!/bin/sh\necho "$1 $2 $*" | tr '\\n' ' ' >> '${calls}'; echo >> '${calls}'\ncat '${join(home, 'reply.json')}'\n`, { mode: 0o755 })
  const version = runScript('map-version.mjs', args, { cwd: home, env: { PATH: `${home}:${process.env.PATH}` } }).trim()
  return { version, calls: readFileSync(calls, 'utf8').trim().split('\n') }
}

test('the version of a map takes one request, and changes with the map, a ticket\'s state or what blocks it, not with the order GitHub lists them in', () => {
  const home = mkdtempSync(join(tmpdir(), 'pf-map-'))
  const ticket = (number: number, state = 'OPEN', blockers: number[] = []): object => ({ number, state, updatedAt: '2026-12-27T10:00:00Z', blockedBy: { nodes: blockers.map((n) => ({ number: n })) } })
  const map = (nodes: object[], updatedAt = '2026-12-27T09:00:00Z'): object => ({ updatedAt, subIssues: { nodes } })

  const first = readMapVersion(home, map([ticket(8), ticket(9, 'OPEN', [8, 7])]))

  assert.equal(first.calls.length, 1)
  assert.match(first.calls[0], /^api graphql .*map=7/)
  assert.match(first.version, /^\S+$/)
  assert.equal(readMapVersion(home, map([ticket(9, 'OPEN', [7, 8]), ticket(8)])).version, first.version)
  const others = [map([ticket(8, 'CLOSED'), ticket(9, 'OPEN', [8, 7])]), map([ticket(8), ticket(9, 'OPEN', [7])]), map([ticket(8), ticket(9, 'OPEN', [8, 7]), ticket(10)]), map([ticket(8), ticket(9, 'OPEN', [8, 7])], '2026-12-27T11:00:00Z')]
  assert.equal(new Set([first.version, ...others.map((o) => readMapVersion(home, o).version)]).size, 5)

  // A map the run charted itself is the one its charting session wrote down.
  writeFileSync(join(home, 'map.json'), '{"map": 12}')
  assert.match(readMapVersion(home, map([]), ['null', join(home, 'map.json')]).calls[0], /map=12/)
})

/**
 * Stands in for GitHub's REST API through `gh`: one file per issue. A change of a body takes a while to
 * arrive, as over the network, so that two writers who don't wait for each other lose one of the changes;
 * with `STALLS` naming a file, the first change stalls until that file exists.
 */
const FAKE_GH = `#!/usr/bin/env node
const { existsSync, readdirSync, readFileSync, writeFileSync } = require('node:fs')
const args = process.argv.slice(2)
const dir = process.env.ISSUES
const load = (n) => JSON.parse(readFileSync(dir + '/' + n + '.json', 'utf8'))
const all = () => readdirSync(dir).filter((f) => /^\\d+\\.json$/.test(f)).map((f) => load(f.slice(0, -5)))
const save = (i) => writeFileSync(dir + '/' + i.number + '.json', JSON.stringify(i))
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
const asRest = (i) => ({ ...i, id: 9000 + i.number, html_url: 'https://github.com/example/app/issues/' + i.number })
const print = (v) => console.log(JSON.stringify(v))
if (args[0] === 'issue') { print({ body: load(args[2]).body }); process.exit(0) }
const method = args.includes('-X') ? args[args.indexOf('-X') + 1] : 'GET'
const input = args.includes('--input') ? JSON.parse(readFileSync(0, 'utf8')) : null
const [, n, rest = ''] = args.find((a) => a.startsWith('repos/')).split('?')[0].match(/\\/issues(?:\\/(\\d+))?(?:\\/(.*))?$/)
if (n === undefined) { const issue = { number: Math.max(...all().map((i) => i.number)) + 1, state: 'open', ...input, labels: input.labels.map((name) => ({ name })), blockedBy: [] }; save(issue); print(asRest(issue)); process.exit(0) }
const issue = load(n)
if (rest === '' && method === 'GET') print(asRest(issue))
if (rest === '' && method === 'PATCH') {
  if (process.env.STALLS && !existsSync(process.env.STALLS + '.stalled')) { writeFileSync(process.env.STALLS + '.stalled', String(process.pid)); while (!existsSync(process.env.STALLS)) sleep(20) }
  sleep(100)
  save({ ...load(n), ...input }); print({})
}
if (rest === 'sub_issues' && method === 'GET') print(all().filter((i) => i.parent === Number(n)).map(asRest))
if (rest === 'sub_issues' && method === 'POST') { const child = load(input.sub_issue_id - 9000); save({ ...child, parent: Number(n), blockedWhenAdded: child.blockedBy }); print({}) }
if (rest === 'dependencies/blocked_by' && method === 'GET') print(issue.blockedBy.map((b) => asRest(load(b))))
if (rest === 'dependencies/blocked_by' && method === 'POST') {
  if (issue.blockedBy.includes(input.issue_id - 9000)) { console.error('HTTP 422: already blocked'); process.exit(1) }
  save({ ...issue, blockedBy: [...issue.blockedBy, input.issue_id - 9000] }); print({})
}
`

interface FakeIssue { number: number, title: string, body: string, state: string, labels: { name: string }[], blockedBy: number[], parent?: number, blockedWhenAdded?: number[] }

/** A map (#1) with the tickets #2 to #6 on the fake GitHub, and the run home of a run on it. */
function mapOnGitHub() {
  const home = project()
  const issues = join(home, 'issues')
  const runHome = join(home, 'run')
  for (const dir of [issues, runHome, join(home, 'bin')]) mkdirSync(dir)
  writeFileSync(join(home, 'bin', 'gh'), FAKE_GH)
  chmodSync(join(home, 'bin', 'gh'), 0o755)
  const save = (issue: Partial<FakeIssue> & { number: number }) => writeFileSync(join(issues, `${issue.number}.json`), JSON.stringify({ state: 'open', labels: [], blockedBy: [], ...issue }))
  save({ number: 1, title: 'Map', body: '## Destination\n\nA spec.\n\n## Decisions so far\n\n## Not yet specified\n\n- How exports are priced\n- What support sees\n\n## Out of scope\n' })
  for (const n of [2, 3, 4, 5, 6]) save({ number: n, title: `Question ${n}`, body: `## Question\n\n${n}?`, labels: [{ name: 'wayfinder:grilling' }], parent: 1 })
  const env = { ...process.env, PATH: `${join(home, 'bin')}:${process.env.PATH}`, ISSUES: issues }
  const start = (script: string, args: string[], change?: unknown, more: Record<string, string> = {}) => {
    const child = spawn(process.execPath, [join(SCRIPTS, script), ...args], { cwd: home, env: { ...env, ...more } })
    let out = ''
    for (const stream of [child.stdout, child.stderr]) stream.on('data', (d) => { out += String(d) })
    child.stdin.end(change === undefined ? '' : JSON.stringify(change))
    return { child, done: new Promise<{ code: number | null, out: string }>((resolve) => child.on('close', (code) => resolve({ code, out }))) }
  }
  const update = (change: unknown, more?: Record<string, string>) => start('update-map.mjs', [runHome, '1'], change, more)
  const load = (n: number): FakeIssue => JSON.parse(readFileSync(join(issues, `${n}.json`), 'utf8'))
  return { home, runHome, start, update, load, body: () => load(1).body, count: () => readdirSync(issues).length }
}

test('sessions that end together each get their decision onto the map, under its heading, and none overwrites another', async () => {
  const map = mapOnGitHub()

  const ends = await Promise.all([2, 3, 4, 5, 6].map((n) => map.update({ decided: { ticket: n, answer: `Answer ${n}` } }).done))

  assert.deepEqual(ends.map((e) => e.code), [0, 0, 0, 0, 0], ends.map((e) => e.out).join('\n'))
  const [, decisions] = map.body().match(/## Decisions so far\n\n([^]*?)\n\n## Not yet specified/)!
  assert.deepEqual(decisions.split('\n').sort(), [2, 3, 4, 5, 6].map((n) => `- [Question ${n}](https://github.com/example/app/issues/${n}): Answer ${n}`))
  assert.match(map.body(), /## Not yet specified\n\n- How exports are priced\n- What support sees\n\n## Out of scope/)
})

test('a session killed while it changes the map holds nobody up, and a change of it still on its way is waited for, not overwritten', async () => {
  const map = mapOnGitHub()
  const stall = async (name: string, ticket: number) => {
    const file = join(map.home, name)
    const session = map.update({ decided: { ticket, answer: `Answer ${ticket}` } }, { STALLS: file })
    while (!existsSync(`${file}.stalled`) || !readFileSync(`${file}.stalled`, 'utf8')) await new Promise((resolve) => setTimeout(resolve, 20))
    session.child.kill('SIGKILL')
    return { gh: Number(readFileSync(`${file}.stalled`, 'utf8')), arrive: () => writeFileSync(file, '') }
  }

  // Killed with its gh, as when a run stops: its change never arrived, and the next goes on.
  process.kill((await stall('killed', 2)).gh, 'SIGKILL')
  assert.equal((await map.update({ decided: { ticket: 3, answer: 'Answer 3' } }).done).code, 0)

  // Killed alone: its gh still sends the change.
  const { arrive } = await stall('on-its-way', 4)
  const next = map.update({ decided: { ticket: 5, answer: 'Answer 5' } })
  await new Promise((resolve) => setTimeout(resolve, 400))
  assert.doesNotMatch(map.body(), /Answer 5/)
  arrive()
  assert.equal((await next.done).code, 0)

  assert.deepEqual(map.body().match(/Answer \d/g), ['Answer 3', 'Answer 4', 'Answer 5'])
})

test('a ticket added to the map has its kind and what blocks it before it is on the map, and what it settles leaves the open points', async () => {
  const map = mapOnGitHub()

  const { code, out } = await map.update({
    decided: { ticket: 2, answer: 'CSV' },
    tickets: [
      { title: 'Which price?', kind: 'grilling', question: 'What does an export cost?', blocks: [6] },
      { title: 'Try the price screen', kind: 'prototype', question: 'How does it look?', blocked_by: [3, 'Which price?'] },
    ],
    specified: ['How exports are priced'],
    not_yet_specified: ['How refunds work'],
    out_of_scope: ['Imports'],
  }).done

  assert.equal(code, 0, out)
  assert.deepEqual(JSON.parse(out), { tickets: [{ number: 7, title: 'Which price?' }, { number: 8, title: 'Try the price screen' }] })
  const [price, screen] = [map.load(7), map.load(8)]
  assert.deepEqual([price.parent, price.body, price.labels[0].name], [1, '## Question\n\nWhat does an export cost?\n', 'wayfinder:grilling'])
  assert.deepEqual([screen.parent, screen.blockedBy, screen.blockedWhenAdded], [1, [3, 7], [3, 7]])
  assert.deepEqual(map.load(6).blockedBy, [7])
  assert.match(map.body(), /## Not yet specified\n\n- What support sees\n- How refunds work\n\n## Out of scope\n\n- Imports\n$/)
})

test('the same change made again, as after a session was killed, adds nothing twice', async () => {
  const map = mapOnGitHub()
  const change = { decided: { ticket: 2, answer: 'CSV' }, tickets: [{ title: 'Which price?', kind: 'grilling', question: 'What?', blocked_by: [3], blocks: [6] }], specified: ['How exports are priced'], out_of_scope: ['Imports'] }
  assert.equal((await map.update(change).done).code, 0)
  const [body, count] = [map.body(), map.count()]

  const again = await map.update({ ...change, decided: { ticket: 2, answer: 'CSV and PDF' } }).done

  assert.equal(again.code, 0, again.out)
  assert.deepEqual(JSON.parse(again.out).tickets, [{ number: 7, title: 'Which price?' }])
  assert.equal(map.count(), count)
  assert.equal(map.body(), body.replace(': CSV', ': CSV and PDF'), 'an answer changed replaces its line')
})

test('a ticket another ticket\'s answer changes keeps its text and gets the note', async () => {
  const map = mapOnGitHub()
  const ends = await Promise.all([2, 3].map((n) => map.update({ changed: [{ ticket: 6, note: `Because of ${n}, ask less.` }] }).done))
  assert.deepEqual(ends.map((e) => e.code), [0, 0])
  const { body } = map.load(6)
  assert.ok(body.startsWith('## Question\n\n6?\n\n'), body)
  assert.deepEqual(body.match(/Because of \d/g)!.sort(), ['Because of 2', 'Because of 3'])
})

test('a change that can\'t be made as written is refused before anything is changed', async () => {
  const map = mapOnGitHub()
  const before = [map.body(), map.count()]
  const ticket = { title: 'Which price?', kind: 'grilling', question: 'What?' }
  for (const [change, why] of [
    [{ decided: { ticket: 9, answer: 'CSV' } }, /ticket #9 is not on the map/],
    [{ decided: { ticket: 2 } }, /"decided" needs a "ticket" and an "answer"/],
    [{ tickets: [{ ...ticket, kind: 'chat' }] }, /"Which price\?" needs a "kind": grilling, research, prototype or task/],
    [{ tickets: [{ ...ticket, blocked_by: ['Later'] }, { ...ticket, title: 'Later' }] }, /"Which price\?" is blocked by "Later", which is no ticket of the map and none listed before it/],
    [{ specified: ['How exports work'] }, /"How exports work" is not under "Not yet specified"/],
    [{ decision: 'CSV' }, /unknown "decision"/],
  ] as [unknown, RegExp][]) {
    const { code, out } = await map.update(change).done
    assert.equal(code, 1, out)
    assert.match(out, why)
  }
  assert.deepEqual([map.body(), map.count()], before)
})

test('the tickets are not read while a session changes the map', async () => {
  const map = mapOnGitHub()
  const file = join(map.home, 'stall')
  writeFileSync(join(map.runHome, 'map.json'), '{"map": 1}')
  const session = map.update({ decided: { ticket: 2, answer: 'CSV' }, tickets: [{ title: 'New', kind: 'grilling', question: 'What?' }] }, { STALLS: file })
  while (!existsSync(`${file}.stalled`)) await new Promise((resolve) => setTimeout(resolve, 20))
  let isRead = false
  const read = map.start('read-map.mjs', ['null', join(map.runHome, 'map.json')])
  void read.done.then(() => { isRead = true })
  await new Promise((resolve) => setTimeout(resolve, 1500))
  const wasRead = isRead
  writeFileSync(file, '')

  await session.done
  const { code, out } = await read.done

  assert.equal(wasRead, false)
  assert.equal(code, 0, out)
  assert.deepEqual(JSON.parse(out).tickets.map((t: { id: number }) => t.id), [2, 3, 4, 5, 6, 7])
})

test('each gate of the guided flow may take as long as its checks may, one after the other', () => {
  const loaded = loadFlow(join(SCRIPTS, '../../flows/guided.yaml'))
  assert.ok(loaded.ok)
  const { flow } = loaded
  const minutes = (duration: string | undefined): number => parseDuration(duration!)! / 60_000
  const longest = (checks: CheckOrGroup[]): number => checks.reduce((sum, c) => sum
    + ('parallel' in c ? Math.max(...c.parallel.map((p) => longest([p]))) : 'checks' in c ? longest(c.checks) : minutes(c.timeout ?? '0s')), 0)
  const nodes = flow.nodes.flatMap((node) => 'for_each' in node ? flattenLockBlocks(node.nodes) : [node])
  const gates = nodes.flatMap((node) => 'gate' in node ? [node] : [])
  assert.ok(gates.length >= 5)
  for (const node of gates) assert.ok(minutes(node.timeout ?? flow.defaults.timeout) >= longest(flow.gates[node.gate].checks), node.id)
})

/** Runs pick-issue-paths.mjs for `item` on a plan; returns the test paths it picked. */
function pickIssuePaths(plan: unknown, item: string): { id: string, built_with: { number: string, later: { number: string }[] } }[] {
  const dir = mkdtempSync(join(tmpdir(), 'pf-issue-paths-'))
  writeFileSync(join(dir, 'plan.json'), JSON.stringify(plan))
  runScript('keep-test-paths.mjs', [join(dir, 'plan.json'), join(dir, 'test-paths.json')], { cwd: dir })
  const r = spawnSync('node', [join(SCRIPTS, 'pick-issue-paths.mjs'), join(dir, 'plan.json'), join(dir, 'test-paths.json'), item, join(dir, 'out/paths.json')], { encoding: 'utf8' })
  assert.equal(r.status, 0, r.stderr)
  return JSON.parse(readFileSync(join(dir, 'out/paths.json'), 'utf8')).test_paths
}

test('an issue is tested with the paths that name it, by its id or number, each knowing which issues may not be on its branch', () => {
  const step = [{ do: 'Look', see: 'It' }]
  const path = (id: string, more: Record<string, unknown>) => ({ id, title: id, needs: '', steps: step, ...more })
  const plan = {
    issues: [{ id: 'login', number: 41, title: 'Login', body: '' }, { id: 'mic', number: 44, title: 'Mic', body: '', depends_on: ['login'] }, { id: 'tuner', number: 42, title: 'Tuner', body: 'It tunes.', depends_on: ['mic'] }, { id: 'chords', number: 43, title: 'Chords', body: '' }],
    test_paths: [path('by-id', { issue: 'tuner' }), path('by-number', { issue: 42 }), path('other', { issue: 'login' }), path('late', { issue: null }), path('added', {}), path('lacking', { issue: 'tuner', missing: ['a second phone'] })],
  }

  const picked = pickIssuePaths(plan, '42')

  assert.deepEqual(picked.map((p) => p.id), ['by-id', 'by-number'])
  assert.deepEqual(picked[0].built_with, { number: '42', title: 'Tuner', body: 'It tunes.', later: [{ number: '43', title: 'Chords' }] })
  assert.deepEqual(pickIssuePaths(plan, '43'), [])
})

test('approved test paths are read-only, and stay as they were when the plan changes', () => {
  const dir = project()
  const [plan, kept] = [join(dir, 'plan.json'), join(dir, 'test-paths.json')]
  writeFileSync(plan, JSON.stringify({ test_paths: [{ id: 'approved' }] }))
  runScript('keep-test-paths.mjs', [plan, kept], { cwd: dir })
  writeFileSync(plan, JSON.stringify({ test_paths: [] }))
  runScript('keep-test-paths.mjs', [plan, kept], { cwd: dir })

  assert.deepEqual(JSON.parse(readFileSync(kept, 'utf8')).test_paths, [{ id: 'approved' }])
  assert.throws(() => writeFileSync(kept, '{}'), /EACCES/)
})

test('only the issue whose test path has a sound file says that the app has to hear one', () => {
  const dir = project()
  writeFileSync(join(dir, 'gh'), '#!/bin/sh\nexit 1\n')
  chmodSync(join(dir, 'gh'), 0o755)
  writeFileSync(join(dir, 'plan.json'), JSON.stringify({
    issues: [{ id: '41', title: 'Tuner', body: 'It tunes.' }, { id: '42', title: 'Chords', body: 'It shows chords.' }],
    test_paths: [{ id: 'tune', issue: 41, mic_file: 'sounds/e4.wav' }, { id: 'look', issue: '42' }],
  }))

  const { issues } = JSON.parse(runScript('publish-plan.mjs', [join(dir, 'plan.json'), '40'], { cwd: dir, env: { PATH: `${dir}:${process.env.PATH}` } }))

  assert.match(issues[0].body, /^It tunes\.\n\n## Test mic\n\n.*-testMicFile.*`sounds\/e4\.wav`\.$/)
  assert.equal(issues[1].body, 'It shows chords.')
})

/** Runs check-issue-paths.mjs for issue 42 on a report. */
function checkIssuePaths(dir: string, report: unknown, status = 'done') {
  return spawnSync('node', [join(SCRIPTS, 'check-issue-paths.mjs'), dir, '42'], { encoding: 'utf8', env: { ...process.env, TEST_REPORT: JSON.stringify(report), TEST_STATUS: status } })
}

test('an issue with a mismatch goes back twice with what was seen, then the user is asked; a green walk starts the count again', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pf-issue-test-'))
  const red = { paths: [{ id: 'a', title: 'Tune a string', video: '/v.mp4', steps: [{ step: 1, see: 'A note', result: 'mismatch' }], mismatches: [{ step: 1, expected: 'The note E', seen: 'Nothing', screenshot: '/s.png' }] }] }
  const green = { paths: [{ id: 'a', title: 'Tune a string', steps: [{ step: 1, see: 'A note', result: 'passed' }], mismatches: [] }] }

  for (const time of [1, 2]) {
    const r = checkIssuePaths(dir, red)
    assert.equal(r.status, 1, `time ${time}`)
    assert.match(r.stderr, /- Tune a string, step 1\. Expected: The note E Seen: Nothing/)
  }
  assert.match(readFileSync(join(dir, '42.failed.md'), 'utf8'), /The app: \/s\.png\n {2}- The video: \/v\.mp4/)
  const third = checkIssuePaths(dir, red)
  assert.equal(third.status, 0)
  assert.deepEqual(JSON.parse(third.stdout), { ask: true, text: '- Tune a string, step 1. Expected: The note E Seen: Nothing' })

  assert.deepEqual(JSON.parse(checkIssuePaths(dir, green).stdout), { ask: false, text: '' })
  assert.equal(checkIssuePaths(dir, red).status, 1, 'the count begins again')
})

test('what could not be tested holds no issue up, but an app that can\'t be built does', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pf-issue-test-'))
  const untested = { paths: [{ id: 'a', title: 'A', steps: [{ step: 1, see: '', result: 'not-tested' }], mismatches: [] }] }

  assert.equal(checkIssuePaths(dir, untested).status, 0)
  assert.equal(checkIssuePaths(dir, '', 'skipped').status, 0)
  assert.equal(checkIssuePaths(dir, '', 'failed').status, 0)
  const r = checkIssuePaths(dir, { ...untested, build_failed: 'compiling\nno such module' })
  assert.equal(r.status, 1)
  assert.match(r.stderr, /The Release build of the app failed: no such module/)
})
