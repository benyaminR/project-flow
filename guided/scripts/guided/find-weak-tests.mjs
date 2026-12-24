// Runs the repo's mutation testing, and writes down which mistakes no test noticed. A repo without a
// `mutation` script has nothing to run. A bar that isn't met is not a failure here: the next node acts on it.
// Usage: node find-weak-tests.mjs <weak-tests.md>   Prints true when the tests have to get stronger, else false.
import { execFileSync, spawnSync } from 'node:child_process'
import { globSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

const [out] = process.argv.slice(2)
if (!out) {
  console.error('usage: node find-weak-tests.mjs <weak-tests.md>')
  process.exit(2)
}
if (execFileSync(process.execPath, [join(import.meta.dirname, 'has-mutation.mjs')], { encoding: 'utf8' }).trim() !== 'true') {
  console.log('false')
  process.exit(0)
}

/** So many mutants are written down per workspace: enough to begin with, and few enough to read. */
const LISTED = 150
const REPORT = 'reports/mutation/mutation.json'

const began = Date.now()
const run = spawnSync('npm', ['run', 'mutation'], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 })
process.stderr.write(`${run.stdout ?? ''}${run.stderr ?? ''}`)
if (run.status === 0) {
  console.log('false')
  process.exit(0)
}

/** What one workspace's report says: its score as Stryker counts it, and the mutants no test noticed. */
function describeReport(file) {
  const { files } = JSON.parse(readFileSync(file, 'utf8'))
  const mutants = Object.entries(files).flatMap(([name, { source, mutants }]) => mutants.map((m) => ({ ...m, name, line: source?.split('\n')[m.location.start.line - 1]?.trim() ?? '' })))
  const noticed = mutants.filter((m) => m.status === 'Killed' || m.status === 'Timeout').length
  const missed = mutants.filter((m) => m.status === 'Survived' || m.status === 'NoCoverage')
  const counted = noticed + missed.length
  const listed = missed.slice(0, LISTED).map((m) => `- \`${m.name}:${m.location.start.line}\` ${m.status === 'NoCoverage' ? '(no test runs it) ' : ''}\`${m.line}\`: ${m.mutatorName}${m.replacement ? ` → \`${m.replacement.replaceAll(/\s+/g, ' ').slice(0, 120)}\`` : ''}`)
  return [
    `## ${dirname(dirname(dirname(file)))}: ${counted ? ((noticed / counted) * 100).toFixed(1) : '100'} % noticed, ${missed.length} not`, '',
    ...listed, ...missed.length > LISTED ? [`- and ${missed.length - LISTED} more, in \`${file}\``] : [], '',
  ]
}

const reports = globSync(`**/${REPORT}`, { exclude: (name) => name === 'node_modules' || name === '.git' }).filter((file) => statSync(file).mtimeMs >= began)
const tail = `${run.stdout ?? ''}${run.stderr ?? ''}`.trim().split('\n').slice(-40).join('\n')
writeFileSync(out, [
  '# What the tests don\'t notice', '',
  ...reports.length ? reports.sort().flatMap(describeReport) : ['The mutation testing could not run at all.', ''],
  '## The end of what `npm run mutation` printed', '', '```', tail, '```', '',
].join('\n'))
console.log('true')
