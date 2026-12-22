import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { NAMES } from '../src/names.ts'
import { TestRepo } from './test-repo.ts'

test('each input becomes a flag, and the run id is the flow plus the inputs without a default', () => {
  const repo = new TestRepo()
  repo.writeFlow('stone', `
inputs:
  spec:  { type: number, description: "Spec issue number" }
  label: { type: string, default: "none" }
  owner: { type: string }
run_branch: pf/stone
nodes:
  - id: show
    shell: "echo {{inputs.spec}} {{inputs.label}} {{inputs.owner}} > inputs.txt"
`)

  const r = repo.cli('start', 'stone', '--owner', 'ben', '--spec', '412')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  assert.equal(repo.git('show', 'pf/stone:inputs.txt'), '412 none ben')
  const state = JSON.parse(repo.runFile('stone-412-ben', 'state.json'))
  assert.equal(state.id, 'stone-412-ben')
  assert.deepEqual(state.inputs, { spec: 412, label: 'none', owner: 'ben' })
})

test('a boolean input gets --x and --no-x', () => {
  const repo = new TestRepo()
  repo.writeFlow('flags', `
inputs:
  pr:    { type: boolean, default: true }
  draft: { type: boolean, default: false }
run_branch: pf/flags
nodes:
  - id: show
    shell: "echo pr={{inputs.pr}} draft={{inputs.draft}} > flags.txt"
`)

  const r = repo.cli('start', 'flags', '--no-pr', '--draft')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  assert.equal(repo.git('show', 'pf/flags:flags.txt'), 'pr=false draft=true')
})

test('a long input value, such as an idea, is shortened in the run id to its first words and a short hash, so that it stays readable and unique', () => {
  const repo = new TestRepo()
  repo.writeFlow('ideas', `
inputs:
  start: { type: string }
run_branch: pf/ideas-{{run.id}}
nodes:
  - id: show
    shell: "echo started"
`)

  const first = repo.cli('start', 'ideas', '--start', 'Customers can export their orders as a CSV file, from the orders page')
  const second = repo.cli('start', 'ideas', '--start', 'Customers can export their orders as a CSV file, from the account page')

  assert.equal(first.code, 0, first.stderr + first.stdout)
  assert.equal(second.code, 0, second.stderr + second.stdout)
  const ids = readdirSync(dirname(repo.runHome('ideas'))).sort()
  assert.equal(ids.length, 2, 'two runs, one for each idea')
  for (const id of ids) assert.match(id, /^ideas-customers-can-export-their-orders-as-a-[0-9a-f]{6}$/)
  assert.deepEqual(JSON.parse(repo.runFile(ids[0], 'state.json')).inputs.start.startsWith('Customers can export'), true, 'the input keeps its whole value')
})

test('a short input value that is already safe in a path stays as it is in the run id', () => {
  const repo = new TestRepo()
  repo.writeFlow('short', `
inputs:
  name: { type: string }
run_branch: pf/short
nodes:
  - id: show
    shell: "echo started"
`)

  const r = repo.cli('start', 'short', '--name', 'v1.2_beta-3')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  assert.equal(JSON.parse(repo.runFile('short-v1.2_beta-3', 'state.json')).id, 'short-v1.2_beta-3')
})

function assertRefused(yaml: string, args: string[], message: RegExp): void {
  const repo = new TestRepo()
  repo.writeFlow('bad', yaml)

  const r = repo.cli('start', 'bad', ...args)

  assert.equal(r.code, 2, r.stdout + r.stderr)
  assert.match(r.stderr, message)
  assert.equal(r.stdout, '', 'nothing ran')
  assert.ok(!existsSync(join(repo.home, NAMES.homeFolder)), 'no run home is created')
}

const SPEC_FLOW = `
inputs:
  spec: { type: number, description: "Spec issue number" }
  pr:   { type: boolean, default: true }
run_branch: pf/bad
nodes:
  - { id: a, shell: "touch ran" }
`

test('a missing required input is refused before anything starts', () => {
  assertRefused(SPEC_FLOW, [], /missing required input --spec/)
})

test('an input value of the wrong type is refused', () => {
  assertRefused(SPEC_FLOW, ['--spec', 'abc'], /--spec must be a number, got "abc"/)
})

test('a boolean input given a value that is not true or false is refused', () => {
  assertRefused(SPEC_FLOW, ['--spec', '1', '--pr=maybe'], /--pr must be a boolean, got "maybe"/)
})

test('an unknown flag is refused', () => {
  assertRefused(SPEC_FLOW, ['--spec', '1', '--colour', 'red'], /unknown flag "--colour"/)
})

test('an input whose name collides with a CLI flag is a flow error', () => {
  assertRefused(`
inputs:
  dry-run: { type: boolean, default: false }
run_branch: pf/bad
nodes:
  - { id: a, shell: "touch ran" }
`, [], /input "dry-run": collides with the CLI flag --dry-run/)
})

test('an input named no-<x> next to a boolean input <x> is a flow error', () => {
  assertRefused(`
inputs:
  pr: { type: boolean, default: true }
  no-pr: { type: string, default: "x" }
run_branch: pf/bad
nodes:
  - { id: a, shell: "touch ran" }
`, [], /input "no-pr": collides with --no-pr, the negation of boolean input "pr"/)
})

test('--help is a CLI flag too', () => {
  assertRefused(`
inputs:
  help: { type: string, default: "x" }
run_branch: pf/bad
nodes:
  - { id: a, shell: "touch ran" }
`, [], /input "help": collides with the CLI flag --help/)
})

test('an input default of the wrong type is a flow error', () => {
  assertRefused(`
inputs:
  pr: { type: boolean, default: "yes" }
run_branch: pf/bad
nodes:
  - { id: a, shell: "touch ran" }
`, [], /input "pr": default must be a boolean/)
})

test('start <flow> --help lists the inputs with their descriptions and starts nothing', () => {
  const repo = new TestRepo()
  repo.writeFlow('stone', SPEC_FLOW)

  const r = repo.cli('start', 'stone', '--help')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  assert.match(r.stdout, /--spec <number> +Spec issue number \(required\)/)
  assert.match(r.stdout, /--pr, --no-pr +\(default: true\)/)
  assert.ok(!existsSync(join(repo.home, NAMES.homeFolder)), 'no run home is created')
})

test('a string flag does not take the next flag as its value', () => {
  assertRefused(SPEC_FLOW, ['--spec', '--pr'], /--spec needs a value/)
})

test('a number input takes only a decimal number', () => {
  assertRefused(SPEC_FLOW, ['--spec', '0x10'], /--spec must be a number, got "0x10"/)
})

test('an input value that would make the run id an unsafe path is shortened, and its run home stays in its place', () => {
  const repo = new TestRepo()
  repo.writeFlow('bad', `
inputs:
  name: { type: string }
run_branch: pf/bad
nodes:
  - { id: a, shell: "touch ran" }
`)

  const r = repo.cli('start', 'bad', '--name', '../../x')

  assert.equal(r.code, 0, r.stderr + r.stdout)
  const [id] = readdirSync(dirname(repo.runHome('bad')))
  assert.match(id, /^bad-x-[0-9a-f]{6}$/)
})
