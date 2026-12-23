// Whether the run still has to find out how this repo checks its code: it has code, no checks file yet,
// and not the two commands the flow's gates run by themselves, `npm ci` and `npm run gate`.
// Usage: node needs-checks.mjs <checks file>   Prints true or false.
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const [file] = process.argv.slice(2)
if (!file) {
  console.error('usage: node needs-checks.mjs <checks file>')
  process.exit(2)
}

/** Whether the repo has what the flow's own gates run. */
function hasGateCommand() {
  try {
    return JSON.parse(readFileSync('package.json', 'utf8')).scripts?.gate !== undefined && existsSync('package-lock.json')
  } catch {
    return false
  }
}

const hasCode = execFileSync(process.execPath, [join(import.meta.dirname, 'has-code.mjs')], { encoding: 'utf8' }).trim() === 'true'
console.log(hasCode && !existsSync(file) && !hasGateCommand())
