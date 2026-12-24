// Whether this repo has mutation testing: a `mutation` script in its package.json.
// Usage: node has-mutation.mjs   Prints true or false.
import { readFileSync } from 'node:fs'

let scripts
try {
  scripts = JSON.parse(readFileSync('package.json', 'utf8')).scripts
} catch {
  // A repo without a package.json has none.
}
console.log(typeof scripts?.mutation === 'string')
