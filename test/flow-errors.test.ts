import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { NAMES } from '../src/names.ts'
import { TestRepo } from './test-repo.ts'

function assertRefused(yaml: string, message: RegExp): void {
  const repo = new TestRepo()
  repo.writeFlow('bad', yaml)

  const r = repo.cli('start', 'bad')

  assert.equal(r.code, 2, r.stdout + r.stderr)
  assert.match(r.stderr, message)
  assert.equal(r.stdout, '', 'nothing ran')
  assert.ok(!existsSync(join(repo.home, NAMES.homeFolder)), 'no run home is created')
  assert.equal(repo.git('branch', '--list', 'pf/bad'), '', 'no run branch is created')
}

test('an unknown top-level key is refused', () => {
  assertRefused(`
run_branch: pf/bad
nodez: []
nodes:
  - { id: a, shell: "touch ran" }
`, /unknown key "nodez"/)
})

test('an unknown key on a node is refused', () => {
  assertRefused(`
run_branch: pf/bad
nodes:
  - { id: a, shell: "touch ran", retries: 3 }
`, /node "a": unknown key "retries"/)
})

test('top-level x- keys are ignored and can hold YAML anchors', () => {
  const repo = new TestRepo()
  repo.writeFlow('ok', `
run_branch: pf/ok
x-commands:
  hello: &hello "echo hi > hi.txt"
nodes:
  - { id: a, shell: *hello }
`)

  const r = repo.cli('start', 'ok')

  assert.equal(r.code, 0, r.stdout + r.stderr)
  assert.equal(repo.git('show', 'pf/ok:hi.txt'), 'hi')
})

test('an x- key on a node is still unknown', () => {
  assertRefused(`
run_branch: pf/bad
nodes:
  - { id: a, shell: "touch ran", x-note: hi }
`, /node "a": unknown key "x-note"/)
})

test('a node without an id is refused', () => {
  assertRefused(`
run_branch: pf/bad
nodes:
  - { shell: "touch ran" }
`, /node 1: missing id/)
})

test('a duplicate id is refused', () => {
  assertRefused(`
run_branch: pf/bad
nodes:
  - { id: a, shell: "touch ran" }
  - { id: a, shell: "touch ran2" }
`, /duplicate id "a"/)
})

test('a node with no payload key is refused', () => {
  assertRefused(`
run_branch: pf/bad
nodes:
  - { id: a, timeout: 5m }
`, /node "a": needs exactly one of agent, shell, gate, merge/)
})

test('a timeout that is not a duration is refused', () => {
  assertRefused(`
run_branch: pf/bad
nodes:
  - { id: a, shell: "touch ran", timeout: 5 minutes }
`, /node "a": timeout must be a duration like 30s, 45m or 2h, got "5 minutes"/)
})

test('a node with two payload keys is refused', () => {
  assertRefused(`
run_branch: pf/bad
nodes:
  - { id: a, shell: "touch ran", agent: prompts/a.md }
`, /node "a": needs exactly one of agent, shell, gate, merge/)
})

test('every flow error is reported at once', () => {
  assertRefused(`
run_branch: pf/bad
nodez: []
nodes:
  - { shell: "touch ran" }
  - { id: b, shell: "touch ran", agent: x.md }
`, /unknown key "nodez"[\s\S]*missing id[\s\S]*node "b": needs exactly one/)
})

test('a flow that does not exist is refused', () => {
  const repo = new TestRepo()

  const r = repo.cli('start', 'nope')

  assert.equal(r.code, 2)
  assert.match(r.stderr, /no flow "nope"/)
  assert.ok(r.stderr.includes(`${NAMES.flowsFolder}/nope.yaml`))
})

test("a template that refers to a node that can't have run yet is refused", () => {
  assertRefused(`
run_branch: pf/bad
nodes:
  - { id: a, shell: "echo {{b.output}}" }
  - { id: b, shell: "echo hi" }
`, /node "a": \{\{b\.output\}\} refers to "b", which can't have run yet/)
})

test('a template that refers to the node itself is refused', () => {
  assertRefused(`
run_branch: pf/bad
nodes:
  - { id: a, shell: "echo {{a.status}}" }
`, /node "a": \{\{a\.status\}\} refers to "a", which can't have run yet/)
})

test('a template that refers to an unknown name is refused', () => {
  assertRefused(`
run_branch: pf/bad
nodes:
  - { id: a, shell: "echo {{nope.output}}" }
`, /node "a": \{\{nope\.output\}\} refers to nothing named "nope"/)
})

test('a template that refers to an undeclared input is refused', () => {
  assertRefused(`
run_branch: "pf/{{inputs.spec}}"
nodes:
  - { id: a, shell: "true" }
`, /"run_branch": \{\{inputs\.spec\}\}: no input "spec"/)
})

test('a template that refers to a run field that does not exist is refused', () => {
  assertRefused(`
run_branch: pf/bad
nodes:
  - { id: a, shell: "echo {{run.colour}}" }
`, /node "a": \{\{run\.colour\}\}: run has no "colour"/)
})

test("a template into a node needs that node's output or status", () => {
  assertRefused(`
run_branch: pf/bad
nodes:
  - { id: a, shell: "echo hi" }
  - { id: b, shell: "echo {{a.stdout}}" }
`, /node "b": \{\{a\.stdout\}\}: a node has only "output" and "status"/)
})

test("run_branch can't refer to the run branch itself", () => {
  assertRefused(`
run_branch: "pf/{{run.branch}}"
nodes:
  - { id: a, shell: "true" }
`, /"run_branch": \{\{run\.branch\}\}: run has no "branch" yet/)
})

test('a node can not take a name templates already use', () => {
  assertRefused(`
run_branch: pf/bad
nodes:
  - { id: inputs, shell: "true" }
  - { id: run, shell: "true" }
`, /node "inputs": id "inputs" is reserved[\s\S]*node "run": id "run" is reserved/)
})

test('a template must name a field of inputs or run, and only an output has fields of its own', () => {
  assertRefused(`
inputs:
  spec: { type: string, default: "x" }
run_branch: pf/bad
nodes:
  - { id: a, shell: "echo hi" }
  - { id: b, shell: "echo {{inputs}} {{run}} {{inputs.spec.x}} {{a.status.x}} {{a.output.x}}" }
`, /\{\{inputs\}\}: name an input[\s\S]*\{\{run\}\}: name a field of run[\s\S]*\{\{inputs\.spec\.x\}\}: an input has no fields[\s\S]*\{\{a\.status\.x\}\}: a node's status has no fields/)
})

test('a gate node naming an undefined gate is refused', () => {
  assertRefused(`
run_branch: pf/bad
gates:
  quick:
    checks:
      - { id: a, run: "true" }
nodes:
  - { id: check, gate: full }
`, /node "check": no gate named "full"/)
})

test('a check id used twice within one gate is refused, even across nested groups', () => {
  assertRefused(`
run_branch: pf/bad
gates:
  quick:
    checks:
      - { id: build, run: "true" }
      - id: all
        parallel:
          - { id: build, run: "true" }
nodes:
  - { id: check, gate: quick }
`, /gate "quick": duplicate check id "build"/)
})

test('two gates can share checks through a YAML anchor', () => {
  const repo = new TestRepo()
  repo.writeFlow('ok', `
run_branch: pf/ok
gates:
  unit:
    checks:
      - &lint { id: lint, run: echo lint >> lint.txt }
  full:
    checks:
      - *lint
      - { id: tests, run: "true" }
nodes:
  - { id: unit_gate, gate: unit }
  - { id: full_gate, gate: full }
`)

  const r = repo.cli('start', 'ok')

  assert.equal(r.code, 0, r.stdout + r.stderr)
  assert.equal(readFileSync(join(repo.runHome('ok'), 'run', 'lint.txt'), 'utf8'), 'lint\nlint\n')
})

test('a check without an id is refused', () => {
  assertRefused(`
run_branch: pf/bad
gates:
  quick:
    checks:
      - { run: "true" }
nodes:
  - { id: check, gate: quick }
`, /gate "quick": check 1: missing id/)
})

test('a check id that is not a plain file name is refused, since it names the check\'s log file', () => {
  assertRefused(`
run_branch: pf/bad
gates:
  quick:
    checks:
      - { id: ../escape, run: "true" }
nodes:
  - { id: check, gate: quick }
`, /gate "quick": check 1: id "\.\.\/escape" may only use letters, digits/)
})

test('a check without run is refused', () => {
  assertRefused(`
run_branch: pf/bad
gates:
  quick:
    checks:
      - { id: build }
nodes:
  - { id: check, gate: quick }
`, /gate "quick": check "build": needs run, parallel or checks/)
})

test('an unknown key on a check is refused', () => {
  assertRefused(`
run_branch: pf/bad
gates:
  quick:
    checks:
      - { id: build, run: "true", retries: 2 }
nodes:
  - { id: check, gate: quick }
`, /gate "quick": check "build": unknown key "retries"/)
})

test('a group with both parallel and checks is refused', () => {
  assertRefused(`
run_branch: pf/bad
gates:
  quick:
    checks:
      - id: all
        parallel: [{ id: a, run: "true" }]
        checks: [{ id: b, run: "true" }]
nodes:
  - { id: check, gate: quick }
`, /gate "quick": check "all": needs run, parallel or checks \(has parallel, checks\)/)
})

test('a group whose parallel is not a list is refused', () => {
  assertRefused(`
run_branch: pf/bad
gates:
  quick:
    checks:
      - { id: all, parallel: "true" }
nodes:
  - { id: check, gate: quick }
`, /gate "quick": check "all": parallel must be a list/)
})

test('a gate without checks is refused', () => {
  assertRefused(`
run_branch: pf/bad
gates:
  quick:
    retry_on: crashed
nodes:
  - { id: check, gate: quick }
`, /gate "quick": checks must be a list/)
})

test('an unknown key on a gate is refused', () => {
  assertRefused(`
run_branch: pf/bad
gates:
  quick:
    mode: fast
    checks: [{ id: a, run: "true" }]
nodes:
  - { id: check, gate: quick }
`, /gate "quick": unknown key "mode"/)
})

test('gates that are not a map of named gates are refused', () => {
  assertRefused(`
run_branch: pf/bad
gates:
  - { id: a, run: "true" }
nodes:
  - { id: a, shell: "true" }
`, /"gates" must be a map of named gates/)
})

test('a retry_on that is not a valid regex is refused, on a gate or a check', () => {
  assertRefused(`
run_branch: pf/bad
gates:
  quick:
    retry_on: "crashed("
    checks:
      - { id: a, run: "true", retry_on: "[aborted" }
nodes:
  - { id: check, gate: quick }
`, /gate "quick": retry_on is not a valid regex[\s\S]*gate "quick": check "a": retry_on is not a valid regex/)
})

test('a timeout that is not a duration is refused, on a gate or a check', () => {
  assertRefused(`
run_branch: pf/bad
gates:
  quick:
    timeout: soon
    checks:
      - { id: a, run: "true", timeout: 90 }
nodes:
  - { id: check, gate: quick }
`, /gate "quick": timeout must be a duration like 30s, 45m or 2h, got "[^"]*"[\s\S]*gate "quick": check "a": timeout must be a duration like 30s, 45m or 2h, got/)
})

test('a check whose run or cwd is not a string is refused', () => {
  assertRefused(`
run_branch: pf/bad
gates:
  quick:
    checks:
      - { id: a, run: [npm, test], cwd: 3 }
nodes:
  - { id: check, gate: quick }
`, /gate "quick": check "a": run must be a string[\s\S]*check "a": cwd must be a string/)
})

test('a changed_only that is not a boolean, or paths that are not a list of globs, are refused', () => {
  assertRefused(`
run_branch: pf/bad
gates:
  quick:
    changed_only: "yes"
    checks:
      - { id: a, run: "true", paths: "src/**" }
      - { id: g, paths: [3], checks: [{ id: b, run: "true" }] }
nodes:
  - { id: check, gate: quick }
`, /gate "quick": changed_only must be true or false[\s\S]*check "a": paths must be a list of globs[\s\S]*check "g": paths must be a list of globs/)
})

test('referring to a node inside a for-each from outside it is refused', () => {
  assertRefused(`
run_branch: pf/bad
nodes:
  - { id: discover, shell: "echo []" }
  - id: units
    for_each: "{{discover.output}}"
    nodes:
      - { id: work, shell: "true" }
  - { id: after, shell: "echo {{work.output}} {{units.status}}" }
`, /node "after": \{\{work\.output\}\} refers to "work", which is inside the for-each "units"[\s\S]*\{\{units\.status\}\} refers to "units", which is inside the for-each "units"/)
})

test('item is only defined inside a for-each', () => {
  assertRefused(`
run_branch: pf/bad
nodes:
  - { id: a, shell: "echo {{item.id}}" }
`, /node "a": \{\{item\.id\}\}: item is only defined inside a for-each/)
})

test('a nested for-each is refused', () => {
  assertRefused(`
run_branch: pf/bad
nodes:
  - { id: discover, shell: "echo []" }
  - id: units
    for_each: "{{discover.output}}"
    nodes:
      - id: inner
        for_each: "{{discover.output}}"
        nodes:
          - { id: work, shell: "true" }
`, /node "inner": a for-each can't be nested inside another for-each/)
})

test("a for-each must name an earlier node's output, and concurrency must be a whole number", () => {
  assertRefused(`
run_branch: pf/bad
nodes:
  - id: units
    for_each: "[1, 2]"
    concurrency: 0
    nodes:
      - { id: work, shell: "true" }
`, /node "units": for_each must be one template naming an earlier node's output[\s\S]*node "units": concurrency must be a whole number above 0/)
})

test('retry_from must name an earlier node in the same body', () => {
  assertRefused(`
run_branch: pf/bad
nodes:
  - { id: setup, shell: "true" }
  - id: discover
    shell: echo '[]'
  - id: units
    for_each: "{{discover.output}}"
    nodes:
      - { id: check, shell: "true", retry_from: implement }
      - { id: implement, shell: "true" }
      - { id: other, shell: "true", retry_from: setup }
      - { id: self, shell: "true", retry_from: self }
      - { id: nothing, shell: "true", retry_from: nowhere }
`, /node "check": retry_from "implement" must name an earlier node in the same body[\s\S]*node "other": retry_from "setup" must name an earlier node in the same body[\s\S]*node "self": retry_from "self" must name[\s\S]*node "nothing": retry_from "nowhere" must name/)
})

test('max_runs must be a whole number above 0', () => {
  assertRefused(`
run_branch: pf/bad
nodes:
  - { id: implement, shell: "true", max_runs: 0 }
`, /node "implement": max_runs must be a whole number above 0/)
})

test('max_runs is refused where it has no effect: on a block, a handler, or a node no retry_from names', () => {
  assertRefused(`
run_branch: pf/bad
handlers:
  - { id: cleanup, shell: "true", max_runs: 2 }
nodes:
  - { id: discover, shell: "echo []" }
  - id: units
    for_each: "{{discover.output}}"
    max_runs: 2
    nodes:
      - { id: implement, shell: "true", max_runs: 3 }
      - { id: lint, shell: "true", max_runs: 2 }
      - { id: check, shell: "true", retry_from: implement }
`, /node "cleanup": max_runs has no effect; only a node that a retry_from names runs again[\s\S]*node "units": max_runs has no effect[\s\S]*node "lint": max_runs has no effect/)
})

test('max_runs on a retry target is accepted', () => {
  const repo = new TestRepo()
  repo.writeFlow('ok', `
run_branch: pf/ok
nodes:
  - { id: discover, shell: "echo []" }
  - id: units
    for_each: "{{discover.output}}"
    nodes:
      - { id: implement, shell: "true", max_runs: 3 }
      - { id: check, shell: "true", retry_from: implement }
`)

  const r = repo.cli('start', 'ok', '--dry-run')

  assert.equal(r.code, 0, r.stderr + r.stdout)
})

test('last_failure anywhere but a retry target or a handler is refused', () => {
  assertRefused(`
run_branch: pf/bad
nodes:
  - { id: implement, shell: "true" }
  - { id: report, shell: "echo {{last_failure}}" }
`, /node "report": \{\{last_failure\}\}: last_failure is only available in retry targets and handlers/)
})

test('on_failure must name handlers by id', () => {
  assertRefused(`
run_branch: pf/bad
handlers:
  - { id: reset, shell: "true" }
nodes:
  - { id: implement, shell: "true" }
  - { id: check, shell: "true", on_failure: [reset, nope] }
  - { id: other, shell: "true", on_failure: [implement] }
`, /node "check": on_failure names no handler "nope"[\s\S]*node "other": on_failure names no handler "implement"/)
})

test('catch_up must be true or false, and catch_up_on_failure must name handlers by id', () => {
  assertRefused(`
run_branch: pf/bad
handlers:
  - { id: resolve, shell: "true" }
nodes:
  - { id: discover, shell: "echo []" }
  - id: units
    for_each: "{{discover.output}}"
    catch_up: yes please
    catch_up_on_failure: [resolve, nope]
    nodes:
      - { id: implement, shell: "true" }
`, /node "units": catch_up must be true or false[\s\S]*node "units": catch_up_on_failure names no handler "nope"/)
})

test('reread must be true or false, and only a for-each has it', () => {
  assertRefused(`
run_branch: pf/bad
nodes:
  - { id: discover, shell: "echo []" }
  - id: units
    for_each: "{{discover.output}}"
    reread: always
    nodes:
      - id: merging
        lock: run-branch
        reread: true
        nodes:
          - { id: implement, shell: "true" }
`, /node "units": reread must be true or false[\s\S]*node "merging": a lock block can't have reread/)
})

test('reread is refused when the list is another for-each\'s output, which can\'t run once more', () => {
  assertRefused(`
run_branch: pf/bad
nodes:
  - { id: discover, shell: "echo []" }
  - id: units
    for_each: "{{discover.output}}"
    nodes:
      - { id: implement, shell: "true" }
  - id: again
    for_each: "{{units.output}}"
    reread: true
    nodes:
      - { id: review, shell: "true" }
`, /node "again": reread needs for_each to name a node's output, not a for-each's/)
})

test('list_version must be a command of a for-each that reads its list again, and its templates are checked', () => {
  assertRefused(`
run_branch: pf/bad
nodes:
  - { id: discover, shell: "echo []" }
  - id: number
    for_each: "{{discover.output}}"
    reread: true
    list_version: 3
    nodes:
      - { id: one, shell: "true" }
  - id: once
    for_each: "{{discover.output}}"
    list_version: cat version
    nodes:
      - { id: two, shell: "true" }
`, /node "number": list_version must be a command[\s\S]*node "once": list_version needs reread: true/)
  assertRefused(`
run_branch: pf/bad
nodes:
  - { id: discover, shell: "echo []" }
  - id: units
    for_each: "{{discover.output}}"
    reread: true
    list_version: cat {{nowhere.output}}
    nodes:
      - { id: one, shell: "true" }
`, /node "units": \{\{nowhere.output\}\} refers to nothing named "nowhere"/)
})

test('a handler\'s templates are checked', () => {
  assertRefused(`
run_branch: pf/bad
handlers:
  - { id: reset, shell: "git reset --hard {{nowhere.output}}" }
nodes:
  - { id: implement, shell: "true", on_failure: [reset] }
`, /node "reset" \(on_failure of "implement"\): \{\{nowhere.output\}\} refers to nothing named "nowhere"/)
})

test('a handler can\'t be a block or send work back itself', () => {
  assertRefused(`
run_branch: pf/bad
handlers:
  - { id: reset, shell: "true" }
  - { id: again, shell: "true", retry_from: reset }
  - id: group
    lock: merge
    nodes:
      - { id: inner, shell: "true" }
nodes:
  - { id: implement, shell: "true", on_failure: [reset, again] }
`, /node "again": a handler can't have retry_from[\s\S]*node "group": a handler can't be a block/)
})

test('a handler may refer to last_failure, the item and any node of its callers', () => {
  const repo = new TestRepo()
  repo.writeFlow('ok', `
run_branch: pf/ok
handlers:
  - { id: report, shell: "echo '{{item.id}} {{implement.output}} {{last_failure}}' > report.txt" }
nodes:
  - id: discover
    shell: echo '[{"id":"a"}]'
  - id: units
    for_each: "{{discover.output}}"
    nodes:
      - { id: implement, shell: "echo built" }
      - { id: check, shell: "true", on_failure: [report] }
`)

  const r = repo.cli('start', 'ok')

  assert.equal(r.code, 0, r.stderr + r.stdout)
})

test('retry_from can\'t name a block, and a block can\'t have retry_from', () => {
  assertRefused(`
run_branch: pf/bad
nodes:
  - id: discover
    shell: echo '[]'
  - id: units
    for_each: "{{discover.output}}"
    retry_from: discover
    nodes:
      - { id: work, shell: "true" }
  - { id: check, shell: "true", retry_from: units }
`, /node "units": a block can't have retry_from[\s\S]*node "check": retry_from "units" names a block; it must name a node/)
})

test('a handler\'s templates must resolve where each caller runs it', () => {
  assertRefused(`
run_branch: pf/bad
handlers:
  - { id: report, shell: "echo '{{item.id}} {{later.output}}'" }
nodes:
  - { id: check, shell: "true", on_failure: [report] }
  - { id: later, shell: "true" }
`, /node "report" \(on_failure of "check"\): \{\{item.id\}\}: item is only defined inside a for-each[\s\S]*node "report" \(on_failure of "check"\): \{\{later.output\}\} refers to "later", which can't have run yet/)
})

test('a merge and a lock only run inside a for-each, and a merge takes no settings', () => {
  assertRefused(`
run_branch: pf/bad
nodes:
  - { id: merge, merge: {} }
  - { id: alone, shell: "true", lock: merge }
  - id: section
    lock: merge
    nodes:
      - { id: inner, shell: "true" }
  - id: discover
    shell: echo '[]'
  - id: units
    for_each: "{{discover.output}}"
    nodes:
      - { id: merge2, merge: { strategy: ours } }
`, /node "merge": a merge only runs inside a for-each[\s\S]*node "alone": a lock only runs inside a for-each[\s\S]*node "section": a lock only runs inside a for-each[\s\S]*node "merge2": merge takes no settings/)
})

test('a lock block holds only nodes, and nodes inside it can send work back into the body around it', () => {
  assertRefused(`
run_branch: pf/bad
nodes:
  - id: discover
    shell: echo '[]'
  - id: units
    for_each: "{{discover.output}}"
    nodes:
      - { id: implement, shell: "true" }
      - id: integrate
        lock: merge
        when: "true"
        nodes:
          - { id: merge, merge: {}, retry_from: implement }
          - { id: gate_it, shell: "true", lock: other, retry_from: nowhere }
`, /node "integrate": a lock block can't have when[\s\S]*node "gate_it": a node inside a lock block can't take a lock itself[\s\S]*node "gate_it": retry_from "nowhere" must name an earlier node in the same body/)
})

test('only a merge has pre_sha and merged_sha', () => {
  assertRefused(`
run_branch: pf/bad
nodes:
  - id: discover
    shell: echo '[]'
  - id: units
    for_each: "{{discover.output}}"
    nodes:
      - { id: implement, shell: "true" }
      - { id: report, shell: "echo {{implement.pre_sha}}" }
`, /node "report": \{\{implement.pre_sha\}\}: a node has only "output" and "status"/)
})

test('a label that is no readable text is refused, on a node and on a for-each', () => {
  assertRefused(`
run_branch: pf/bad
nodes:
  - { id: discover, shell: "echo []", label: 3 }
  - id: build
    label: ""
    for_each: "{{discover.output}}"
    nodes:
      - { id: work, shell: "true", label: Work }
`, /node "discover": label must be a non-empty string[\s\S]*node "build": label must be a non-empty string/)
})

test('a readable label is accepted on any node', () => {
  const repo = new TestRepo()
  repo.writeFlow('ok', `
run_branch: pf/ok
nodes:
  - { id: discover, shell: "echo '[]'", label: Find the work }
  - id: build
    label: Build each piece
    for_each: "{{discover.output}}"
    nodes:
      - { id: work, shell: "true", label: Work }
      - id: landing
        label: Land it
        lock: run_branch
        nodes:
          - { id: merge, merge: {}, label: Merge }
`)

  const r = repo.cli('start', 'ok')

  assert.equal(r.code, 0, r.stdout + r.stderr)
})

test('an ask needs a question, or one template naming an earlier node\'s output', () => {
  assertRefused(`
run_branch: pf/bad
nodes:
  - { id: a, ask: { show: [plan.md] } }
`, /node "a": ask needs a "question"/)
  assertRefused(`
run_branch: pf/bad
nodes:
  - { id: a, ask: "Which one?" }
`, /node "a": ask must be a question, or one template naming an earlier node's output/)
  assertRefused(`
run_branch: pf/bad
nodes:
  - { id: a, ask: { question: "Which one?", options: [SQLite] } }
`, /node "a": ask: option 1 needs a "label"/)
})

test('an ask can\'t be a handler, and a question can\'t refer to a node that hasn\'t run', () => {
  assertRefused(`
run_branch: pf/bad
handlers:
  - { id: h, ask: { question: "Why?" } }
nodes:
  - { id: a, shell: "true", on_failure: [h] }
`, /node "h": a handler can't ask/)
  assertRefused(`
run_branch: pf/bad
nodes:
  - { id: a, ask: { question: "Build {{b.output}}?" } }
  - { id: b, shell: "true" }
`, /node "a": \{\{b\.output\}\} refers to "b", which can't have run yet/)
})

test('an approval is answered Yes or No, so it can\'t have its own options', () => {
  assertRefused(`
run_branch: pf/bad
nodes:
  - { id: a, shell: "true" }
  - { id: b, ask: { question: "Build it?", options: [{ label: Ship }] }, retry_from: a }
`, /node "b": an approval \(ask with retry_from\) is answered Yes or No, so it can't have "options"/)
})

test('an ask\'s kind names what its questions are, and only gaps, changes and plan are known', () => {
  assertRefused(`
run_branch: pf/bad
nodes:
  - { id: a, ask: { question: "Which one?" }, kind: report }
`, /node "a": kind must be gaps, changes or plan/)
})

test('a plan approval is an approval with the file of its plan, and only it has a plan file', () => {
  assertRefused(`
run_branch: pf/bad
nodes:
  - { id: a, ask: { question: "Build this plan?" }, kind: plan, plan: plan.json }
  - { id: b, ask: { question: "Which one?" }, plan: plan.json }
`, /node "a": a plan approval is an approval[\s\S]*node "b": only an ask with kind plan has plan/)
  assertRefused(`
run_branch: pf/bad
nodes:
  - { id: write, agent: Write the plan. }
  - { id: a, ask: { question: "Build this plan?" }, kind: plan, retry_from: write }
`, /node "a": an ask with kind plan needs plan, the JSON file that holds the plan/)
})

test('an ask of gaps shows a list an earlier agent wrote, never one fixed question', () => {
  assertRefused(`
run_branch: pf/bad
nodes:
  - { id: a, ask: { question: "Which one?" }, kind: gaps }
`, /node "a": gaps are a list of questions an earlier agent wrote, so an ask with kind gaps can't be one fixed question/)
})

test('can_ask must be true or false, and an agent can\'t both ask while it works and write a list of questions', () => {
  assertRefused(`
run_branch: pf/bad
nodes:
  - { id: grill, agent: Grill me., can_ask: "yes" }
`, /node "grill": can_ask must be true or false/)
  assertRefused(`
run_branch: pf/bad
nodes:
  - { id: grill, agent: Grill me., can_ask: true, writes_questions: true }
`, /node "grill": can_ask and writes_questions can't both be true/)
})

test('only an ask of gaps keeps the PR checklist', () => {
  assertRefused(`
run_branch: pf/bad
nodes:
  - { id: a, ask: { question: "Which one?" }, pr_checklist: true }
`, /node "a": only an ask with kind gaps keeps the PR checklist/)
})

test('pr_checklist is true or false', () => {
  assertRefused(`
run_branch: pf/bad
nodes:
  - { id: list, shell: "echo []" }
  - { id: a, ask: "{{list.output}}", kind: gaps, pr_checklist: "yes" }
`, /node "a": pr_checklist must be true or false/)
})

test('only a merge approval has pr_merge, and it names a gate of the flow', () => {
  assertRefused(`
run_branch: pf/bad
gates:
  full: { checks: [{ id: t, run: "true" }] }
nodes:
  - { id: a, ask: { question: "Which one?" }, pr_merge: full }
`, /node "a": only a merge approval \(an ask with kind changes\) has pr_merge/)
  assertRefused(`
run_branch: pf/bad
nodes:
  - { id: list, shell: "echo []" }
  - { id: decide, ask: "{{list.output}}", kind: gaps }
  - { id: fix, shell: "true" }
  - { id: approve, ask: { question: "Merge?" }, kind: changes, gaps: decide, retry_from: fix, pr_merge: nope }
`, /node "approve": pr_merge: no gate named "nope"/)
})

test('a test node needs its test paths, runs once per run, and is never a handler', () => {
  assertRefused(`
run_branch: pf/bad
nodes:
  - { id: test, test: Walk it., start_app: Start it. }
`, /node "test": a test node needs test_paths, the JSON file with the test paths/)
  assertRefused(`
run_branch: pf/bad
nodes:
  - { id: list, shell: "echo '[]'" }
  - id: each
    for_each: "{{list.output}}"
    nodes:
      - { id: test, test: Walk it., start_app: Start it., test_paths: paths.json }
`, /node "test": a test node runs once per run, so it can't be inside a for-each/)
  assertRefused(`
run_branch: pf/bad
handlers:
  - { id: test, test: Walk it., start_app: Start it., test_paths: paths.json }
nodes:
  - { id: a, shell: "touch ran" }
`, /node "test": a handler can't be a test node/)
})

test('the lanes of a test node are a whole number from 1 to 5, or an input that holds one', () => {
  const withLanes = (lanes: string, input = '{ type: number, default: 3 }'): string => `
run_branch: pf/bad
inputs:
  lanes: ${input}
nodes:
  - { id: test, test: Walk it., start_app: Start it., test_paths: paths.json, lanes: ${lanes} }
`
  const wrong = /node "test": lanes must be a whole number from 1 to 5, or one number input, as in "\{\{inputs\.lanes\}\}"/
  for (const lanes of ['0', '6', '2.5', 'many', '"{{run.id}}"']) assertRefused(withLanes(lanes), wrong)
  assertRefused(withLanes('"{{inputs.lanes}}"', '{ type: string, default: "3" }'), wrong)
  assertRefused(withLanes('"{{inputs.lanes}}"', '{ type: number, default: 9 }'), wrong)
})

test('a node says what kind of result it has only as a test report, and an ask never does', () => {
  assertRefused(`
run_branch: pf/bad
nodes:
  - { id: test, shell: "echo {}", result: report }
`, /node "test": result must be test-report/)
  assertRefused(`
run_branch: pf/bad
nodes:
  - { id: ok, ask: { question: Go? }, result: test-report }
`, /node "ok": unknown key "result"/)
})
