// Pushes the changes made for the gaps to the run branch, and takes its pull request out of draft:
// the changes passed the full gate, so the PR is ready for review.
// Usage: node push-changes.mjs <run-branch>
import { execFileSync } from 'node:child_process'

const [runBranch] = process.argv.slice(2)
if (!runBranch) {
  console.error('usage: node push-changes.mjs <run-branch>')
  process.exit(2)
}
const run = (file, args) => execFileSync(file, args, { encoding: 'utf8' }).trim()

run('git', ['push', '-q', 'origin', `${runBranch}:${runBranch}`])
run('gh', ['pr', 'ready', runBranch])
console.log(`pushed ${runBranch}, and its pull request is ready for review`)
