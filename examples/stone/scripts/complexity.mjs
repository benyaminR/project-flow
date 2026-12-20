// The complexity scan of the files a Unit changed. The branch point is clean, so every finding in
// a changed file arrived with the Unit.
// - TypeScript: `npm run complexity` (ESLint) over the changed files under apps/*/src and packages/*/src.
// - C#: the gate's build log services/api/obj/complexity.log, filtered to the changed .cs files.
// Usage: node complexity.mjs <run-branch>             prints true or false: are there findings?
//        node complexity.mjs <run-branch> --report    prints the findings as markdown
// A scan that fails prints false: simplify is skipped, never the Unit.
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const TS_SCOPE = /^(apps|packages)\/[^/]+\/src\/.+\.tsx?$/
const CS_SCOPE = /^services\/api\/src\/.+\.cs$/
const CS_RULES = new Set(['CA1502', 'S3776', 'S107', 'S3358', 'S4144'])
const CS_LOG = 'services/api/obj/complexity.log'
const MSBUILD_WARNING = /^\s*(?:\d+>)?(.+?)\((\d+),\d+\): warning ([A-Za-z]+\d+): (.*?)(?: \[[^[\]]*\])?$/

const [runBranch, flag] = process.argv.slice(2)
const isReport = flag === '--report'
if (!runBranch) {
  console.error('usage: node complexity.mjs <run-branch> [--report]')
  process.exit(2)
}
const root = process.cwd()

/** ESLint's JSON report, from output that npm may have wrapped in other lines. */
function readEslintReport(stdout) {
  const start = stdout.indexOf('[')
  const end = stdout.lastIndexOf(']')
  if (start === -1 || end < start) throw new Error(`the TypeScript scan printed no JSON report:\n${stdout.slice(-600)}`)
  return JSON.parse(stdout.slice(start, end + 1))
}

function scanTypeScript(files) {
  const scan = spawnSync('npm', ['run', '--silent', 'complexity', '--', '--format', 'json', ...files], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  return readEslintReport(scan.stdout ?? '').flatMap((file) => (file.messages ?? [])
    .filter((message) => message.severity === 2)
    .map((message) => ({ file: file.filePath, line: message.line ?? 0, rule: message.ruleId ?? 'eslint', message: message.message })))
}

function scanCSharp(files) {
  if (!existsSync(CS_LOG)) throw new Error(`the gate's build left no ${CS_LOG}, so the C# findings are unknown`)
  const changed = new Set(files.map((file) => resolve(root, file)))
  const seen = new Set()
  const findings = []
  for (const line of readFileSync(CS_LOG, 'utf8').split('\n')) {
    const match = MSBUILD_WARNING.exec(line.trimEnd())
    if (!match || !CS_RULES.has(match[3])) continue
    const [, file, lineNumber, rule, message] = match
    const key = `${file}:${lineNumber}:${rule}`
    if (!changed.has(resolve(root, 'services/api', file)) && !changed.has(resolve(root, file))) continue
    if (seen.has(key)) continue
    seen.add(key)
    findings.push({ file, line: Number(lineNumber), rule, message })
  }
  return findings
}

function formatFindings(findings) {
  const byFile = Map.groupBy(findings, (f) => f.file.startsWith(`${root}/`) ? f.file.slice(root.length + 1) : f.file)
  return [...byFile].map(([file, list]) => [`### ${file}`, ...list.map((f) => `- line ${f.line} — ${f.rule}: ${f.message}`)].join('\n')).join('\n\n')
}

let findings
try {
  const changed = execFileSync('git', ['diff', '--name-only', `${runBranch}...HEAD`], { encoding: 'utf8' }).split('\n').filter((file) => file && existsSync(file))
  const ts = changed.filter((file) => TS_SCOPE.test(file))
  const cs = changed.filter((file) => CS_SCOPE.test(file))
  findings = [...(ts.length ? scanTypeScript(ts) : []), ...(cs.length ? scanCSharp(cs) : [])]
} catch (err) {
  console.error(`complexity scan failed: ${err.message}`)
  console.log(isReport ? 'The scan failed, so the findings are unknown.' : 'false')
  process.exit(0)
}
if (isReport) console.log(findings.length ? formatFindings(findings) : 'No findings.')
else {
  console.error(`${findings.length} complexity finding${findings.length === 1 ? '' : 's'}`)
  console.log(findings.length ? 'true' : 'false')
}
