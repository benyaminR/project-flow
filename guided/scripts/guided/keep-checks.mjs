// Reads the checks an agent found and the user confirmed, and with a file to keep them in, puts them
// into the repo, where the gates of this run and of every later one read them.
// Usage: node keep-checks.mjs <found checks.json> [<checks file of the repo>]   Prints what it did.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

const [found, file] = process.argv.slice(2)
if (!found) {
  console.error('usage: node keep-checks.mjs <found checks.json> [<checks file of the repo>]')
  process.exit(2)
}
if (!existsSync(found)) {
  if (file) {
    console.log('no checks to keep: the repo already has them, or needs none of its own')
    process.exit(0)
  }
  console.error(`${found} was not written`)
  process.exit(1)
}

const refuse = (why) => {
  console.error(`${found}: ${why}`)
  process.exit(1)
}
let checks
try {
  checks = JSON.parse(readFileSync(found, 'utf8')).checks
} catch (err) {
  refuse(`not valid JSON: ${err.message}`)
}
if (!Array.isArray(checks) || !checks.length) refuse('needs a list of "checks"')
const ids = new Set()
for (const [i, check] of checks.entries()) {
  const extra = Object.keys(check ?? {}).filter((key) => !['id', 'run', 'cwd', 'timeout'].includes(key))
  if (typeof check?.id !== 'string' || !/^(?!\.\.?$)[\w.-]+$/.test(check.id)) refuse(`check ${i + 1} needs an "id" of letters, digits, ".", "_" and "-"`)
  if (ids.has(check.id)) refuse(`two checks have the id "${check.id}"`)
  ids.add(check.id)
  if (typeof check.run !== 'string' || !check.run.trim()) refuse(`check "${check.id}" needs its command as "run"`)
  if (check.cwd !== undefined && typeof check.cwd !== 'string') refuse(`check "${check.id}": "cwd" must be a folder of the repo`)
  if (check.timeout !== undefined && !/^(?=\d)(\d+h)?(\d+m)?(\d+s)?$/.test(check.timeout)) refuse(`check "${check.id}": "timeout" must be a duration like 15m`)
  if (extra.length) refuse(`check "${check.id}": unknown key "${extra[0]}"`)
}
if (file) {
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, `${JSON.stringify({ checks }, null, 2)}\n`)
}
console.log(checks.map((check) => check.run).join('\n'))
