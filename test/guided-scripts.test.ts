// The guided flow's small scripts on their own: the mutation testing of the gates, and which test paths
// are walked again after the changes.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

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
const files = arg('--mutate').split(',').map((f) => f.replace(/\\[(.)\\]/g, '$1'))
appendFileSync(process.env.CALLS, JSON.stringify({ files, isKnown: existsSync(known), cwd: process.cwd() }) + '\\n')
if (files.some((f) => readFileSync(f, 'utf8').includes('broken'))) { console.log('There were failed tests in the initial test run.'); process.exit(1) }
const report = { files: Object.fromEntries(files.map((f) => {
  const source = readFileSync(f, 'utf8')
  const mutants = source.split('\\n').flatMap((line, i) => line.includes('return') ? [{ mutatorName: 'BlockStatement', replacement: '{}', location: { start: { line: i + 1 } },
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
    const ran = existsSync(calls) ? readFileSync(calls, 'utf8').trim().split('\n').map((line) => JSON.parse(line) as { files: string[], isKnown: boolean, cwd: string }) : []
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
  assert.match(repo.check().out, /no workspace has a Stryker config/)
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
  assert.match(tail, /apps\/api: the tests notice 7 of 10 mistakes \(70\.0 %, the bar is 80 %\)\n- `src\/total\.ts:8` `return weak`: BlockStatement → `\{\}`/)
  assert.match(tail, /Read .*weak-tests\.md first/)
  const list = readFileSync(join(repo.home, 'weak-tests.md'), 'utf8')
  assert.match(list, /## apps\/api: the tests notice 7 of 10/)
  assert.doesNotMatch(list, /## packages\/shared/)
  assert.match(list, /Write the tests that are missing/)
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
  assert.match(out, /apps\/api: the mutation testing could not run\n[^]*There were failed tests/)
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
