// Puts the test setup an approved plan wrote into the repo, where later runs find it and use it without
// asking. A plan leaves it out when the repo already has one, or when there is nothing to test.
// Usage: node write-test-setup.mjs <plan.json>   Run in the run worktree; prints what it did.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, normalize } from 'node:path'

const [planPath] = process.argv.slice(2)
if (!planPath) {
  console.error('usage: node write-test-setup.mjs <plan.json>')
  process.exit(2)
}

const setup = JSON.parse(readFileSync(planPath, 'utf8')).test_setup
if (setup === undefined) {
  console.log('no new test setup')
  process.exit(0)
}
const file = normalize(String(setup.file))
if (isAbsolute(file) || file.startsWith('..')) {
  console.error(`the test setup's file ${setup.file} is not in the repo`)
  process.exit(1)
}
mkdirSync(dirname(file), { recursive: true })
writeFileSync(file, String(setup.text).replace(/\n*$/, '\n'))
console.log(`test setup written to ${file}`)
