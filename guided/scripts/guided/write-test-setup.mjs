// Puts the test setup an approved plan wrote into the repo, where later runs find it and use it without
// asking. A plan leaves it out when the repo already has one, or when there is nothing to test.
// The test setup is always the one file given here, whatever file the plan named, so later runs find it.
// Usage: node write-test-setup.mjs <plan.json> <test-setup file>   Run in the run worktree; prints what it did.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

const [planPath, file] = process.argv.slice(2)
if (!planPath || !file) {
  console.error('usage: node write-test-setup.mjs <plan.json> <test-setup file>')
  process.exit(2)
}

const setup = JSON.parse(readFileSync(planPath, 'utf8')).test_setup
if (setup === undefined) {
  console.log('no new test setup')
  process.exit(0)
}
mkdirSync(dirname(file), { recursive: true })
writeFileSync(file, String(setup.text).replace(/\n*$/, '\n'))
console.log(`test setup written to ${file}`)
