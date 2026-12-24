// The guided flow's small scripts on their own: whether the tests are strong enough, and which test paths
// are walked again after the changes.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const SCRIPTS = join(import.meta.dirname, '..', 'guided', 'scripts', 'guided')

function runScript(name: string, args: string[], { cwd, env = {} }: { cwd: string, env?: Record<string, string> }): string {
  const r = spawnSync(process.execPath, [join(SCRIPTS, name), ...args], { cwd, encoding: 'utf8', env: { ...process.env, ...env } })
  assert.equal(r.status, 0, r.stderr)
  return r.stdout.trim()
}

/** A project whose mutation testing runs `script`; without one it has none. */
function project(script?: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'guided-scripts-'))
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'shop', scripts: script === undefined ? {} : { mutation: script } }))
  return dir
}

test('a project without mutation testing, or whose tests notice enough, needs no stronger tests', () => {
  for (const cwd of [project(), project('true')]) {
    assert.equal(runScript('find-weak-tests.mjs', [join(cwd, 'weak.md')], { cwd }), 'false')
    assert.equal(existsSync(join(cwd, 'weak.md')), false)
  }
  assert.equal(runScript('has-mutation.mjs', [], { cwd: project() }), 'false')
  assert.equal(runScript('has-mutation.mjs', [], { cwd: project('true') }), 'true')
})

test('tests that notice too few mistakes get them written down, each with its line and what it was changed to', () => {
  const cwd = project('node mutate.mjs')
  const at = { start: { line: 2, column: 1 }, end: { line: 2, column: 9 } }
  const report = { files: { 'src/total.ts': { source: 'const a = 1\nreturn a + b\n', mutants: [
    { id: '1', mutatorName: 'ArithmeticOperator', replacement: 'a - b', status: 'Survived', location: at },
    { id: '2', mutatorName: 'BlockStatement', replacement: '{}', status: 'NoCoverage', location: at },
    { id: '3', mutatorName: 'ArithmeticOperator', replacement: 'a * b', status: 'Killed', location: at },
    { id: '4', mutatorName: 'StringLiteral', replacement: '""', status: 'Ignored', location: at },
  ] } } }
  writeFileSync(join(cwd, 'mutate.mjs'), `import { mkdirSync, writeFileSync } from 'node:fs'
mkdirSync('apps/api/reports/mutation', { recursive: true })
writeFileSync('apps/api/reports/mutation/mutation.json', ${JSON.stringify(JSON.stringify(report))})
console.log('Final mutation score 33.33 under breaking threshold 80')
process.exit(1)`)

  assert.equal(runScript('find-weak-tests.mjs', [join(cwd, 'weak.md')], { cwd }), 'true')

  const weak = readFileSync(join(cwd, 'weak.md'), 'utf8')
  assert.match(weak, /## apps\/api: 33\.3 % noticed, 2 not/)
  assert.match(weak, /- `src\/total\.ts:2` `return a \+ b`: ArithmeticOperator → `a - b`/)
  assert.match(weak, /- `src\/total\.ts:2` \(no test runs it\)/)
  assert.doesNotMatch(weak, /a \* b/)
  assert.match(weak, /under breaking threshold 80/)
})

test('mutation testing that cannot run at all says so, with what it printed', () => {
  const cwd = project('echo no config found && false')
  assert.equal(runScript('find-weak-tests.mjs', [join(cwd, 'weak.md')], { cwd }), 'true')
  assert.match(readFileSync(join(cwd, 'weak.md'), 'utf8'), /could not run at all[^]*no config found/)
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
