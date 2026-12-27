// The gate's mutation testing: puts small mistakes into the lines that changed, and fails when the tests
// notice too few of them. Each workspace with a `stryker.config.json` and a `mutation` script is held to its own
// bar (`thresholds.break`), all of them at the same time.
//
// It works in a copy of the worktree, so that the other checks of the gate can run beside it: Stryker
// writes copies of the tests and the code, which a test run or a linter next to it would pick up. What it
// found out is kept in the run home, so that the next gate only tries the mistakes that are new.
//
// Usage: node check-mutation.mjs   in a worktree, with what every gate check gets:
//   PROJECT_FLOW_CHANGED_SINCE   the commit the changes began at; without it there is nothing to check
//   PROJECT_FLOW_RUN_HOME        keeps what is known between gates, in mutation/
//   PROJECT_FLOW_LOG_FOLDER      gets weak-tests.md, with every mistake no test noticed
import { execFileSync, spawn } from 'node:child_process'
import { constants, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { availableParallelism, tmpdir } from 'node:os'
import { basename, dirname, join, matchesGlob } from 'node:path'
import { setTimeout } from 'node:timers'

/** With fewer mistakes than this, one may go unnoticed: a single one would already miss an 80 % bar. */
const FEW = 10
/** Mistakes tried at the same time, whatever the workspace's config says: half the machine, as other gates and sessions run beside this one. */
const CONCURRENCY = Math.max(4, Math.floor(availableParallelism() / 2))
/** So many mistakes are written down per workspace: enough to begin with, and few enough to read. */
const LISTED = 150
const REPORT = 'reports/mutation/mutation.json'
const INCREMENTAL = 'reports/stryker-incremental.json'

const { PROJECT_FLOW_CHANGED_SINCE: since, PROJECT_FLOW_RUN_HOME: runHome, PROJECT_FLOW_LOG_FOLDER: logFolder } = process.env

function skip(why) {
  console.log(`skipped: ${why}`)
  process.exit(0)
}

function listGitFiles(...args) {
  return execFileSync('git', [...args, '-z'], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 }).split('\0').filter(Boolean)
}

function readScripts(folder) {
  try {
    return JSON.parse(readFileSync(join(folder, 'package.json'), 'utf8')).scripts ?? {}
  } catch {
    return {}
  }
}

/** Copies a folder without its packages and what an earlier Stryker left; a file that vanishes meanwhile is left out. */
function copyTree(from, to) {
  mkdirSync(to, { recursive: true })
  for (const entry of readdirSync(from, { withFileTypes: true })) {
    const [source, target] = [join(from, entry.name), join(to, entry.name)]
    if (entry.name === '.git' || entry.name === 'stryker-tmp' || entry.name === '.stryker-tmp') continue
    try {
      if (entry.name === 'node_modules') linkPackages(source, target)
      else if (entry.isDirectory()) copyTree(source, target)
      else if (entry.isSymbolicLink()) symlinkSync(readlinkSync(source), target)
      else if (entry.isFile()) copyFileSync(source, target, constants.COPYFILE_FICLONE)
    } catch (err) {
      if (err.code !== 'ENOENT') throw err
    }
  }
}

/** Links to every installed package, which is far quicker than a copy; the repo's own workspaces are links already, to the copy's. */
function linkPackages(from, to) {
  mkdirSync(to, { recursive: true })
  for (const name of readdirSync(from)) {
    const [source, target] = [join(from, name), join(to, name)]
    if (lstatSync(source).isSymbolicLink()) symlinkSync(readlinkSync(source), target)
    else if (name.startsWith('@')) linkPackages(source, target)
    else symlinkSync(source, target)
  }
}

/** Whether Stryker's `mutate` list covers a file: the last pattern that matches it decides. */
function isMutated(file, patterns) {
  let isIn = false
  for (const pattern of patterns) {
    const isOut = pattern.startsWith('!')
    if (matchesGlob(file, (isOut ? pattern.slice(1) : pattern).replace(/^\.\//, ''))) isIn = !isOut
  }
  return isIn
}

/**
 * The lines of a file that are new or different since the start, as `[first, last]` pairs; undefined for a file
 * that is new as a whole. So a small change to a big file answers for itself, not for what was there before.
 */
function readChangedLines(file) {
  if (added.has(file)) return undefined
  const diff = execFileSync('git', ['diff', '-U0', '--no-renames', '--no-ext-diff', '--no-color', since, '--', `:(literal)${file}`], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 })
  return [...diff.matchAll(/^@@ -\S+ \+(\d+)(?:,(\d+))? @@/gm)]
    .map(([, first, count = '1']) => [Number(first), Number(first) + Number(count) - 1])
    .filter(([first, last]) => last >= first)
}

const isInLines = ({ location: { start, end } }, lines) => lines === undefined || lines.some(([first, last]) => start.line >= first && end.line <= last)

/** A file name as a glob that matches only itself, such as an app's route `[id].ts`. */
const escapeGlob = (file) => file.replaceAll(/[[\]*?{}]/g, (c) => `[${c}]`)

/** The changed files as Stryker's `--mutate` takes them: `file`, or `file:first-last` for each stretch of changed lines. */
const formatMutate = (files) => files.flatMap(({ name, lines }) => lines === undefined ? [escapeGlob(name)] : lines.map(([first, last]) => `${escapeGlob(name)}:${first}-${last}`)).join(',')

let isStopping = false

function runMutation(folder, files, isPerTest) {
  if (isStopping) return new Promise(() => {})
  // `--ignoreStatic`: each mistake runs only the tests that touch its line. Without it, one in a line that also runs
  // while a file loads runs the whole suite, which was 19 % of the mistakes and 73 % of the time. What no test touches
  // but by loading the file, such as a schema, is left out of the count.
  rmSync(join(folder, REPORT), { force: true })
  return new Promise((resolve) => {
    const child = spawn('npm', ['run', 'mutation', '--', '--mutate', formatMutate(files), '--reporters', 'clear-text,json', '--incremental', '--incrementalFile', INCREMENTAL, '--concurrency', String(CONCURRENCY), ...isPerTest ? ['--ignoreStatic'] : []], { cwd: folder, stdio: ['ignore', 'pipe', 'pipe'] })
    let output = ''
    child.stdout.on('data', (chunk) => { output += chunk })
    child.stderr.on('data', (chunk) => { output += chunk })
    child.on('error', (err) => resolve(String(err)))
    child.on('close', () => resolve(output))
  })
}

/** How many of the mistakes in `files` were noticed, as Stryker counts it, and the ones that were not. Undefined without a report. */
function readReport(folder, files) {
  if (!existsSync(join(folder, REPORT))) return undefined
  const report = JSON.parse(readFileSync(join(folder, REPORT), 'utf8'))
  const linesOf = new Map(files.map(({ name, lines }) => [name, lines]))
  // What is known from an earlier gate is in the report too, also of lines this change left alone.
  const mutants = Object.entries(report.files).filter(([name]) => linesOf.has(name))
    .flatMap(([name, { source, mutants }]) => mutants.filter((m) => isInLines(m, linesOf.get(name))).map((m) => ({ ...m, name, line: source?.split('\n')[m.location.start.line - 1]?.trim() ?? '' })))
  const noticed = mutants.filter((m) => m.status === 'Killed' || m.status === 'Timeout').length
  return { noticed, missed: mutants.filter((m) => m.status === 'Survived' || m.status === 'NoCoverage') }
}

function isEnough({ noticed, missed }, bar) {
  const total = noticed + missed.length
  return total === 0 || bar === null || (noticed / total) * 100 >= bar || (total < FEW && missed.length <= 1)
}

/** One workspace's changed files, held to its bar. What the last gate found out saves time, but never fails one: that is tried again without it. */
async function checkWorkspace({ name, folder, files, bar, isPerTest }) {
  const kept = runHome && join(runHome, 'mutation', `${name.replaceAll('/', '+')}.json`)
  const incremental = join(folder, INCREMENTAL)
  const hasKept = Boolean(kept && existsSync(kept))
  mkdirSync(dirname(incremental), { recursive: true })
  rmSync(incremental, { force: true })
  if (hasKept) copyFileSync(kept, incremental)
  let output = await runMutation(folder, files, isPerTest)
  let result = readReport(folder, files)
  if (hasKept && (result === undefined || !isEnough(result, bar))) {
    rmSync(incremental, { force: true })
    output += await runMutation(folder, files, isPerTest)
    result = readReport(folder, files)
  }
  if (kept && result !== undefined && existsSync(incremental)) {
    mkdirSync(dirname(kept), { recursive: true })
    copyFileSync(incremental, `${kept}.${process.pid}`)
    renameSync(`${kept}.${process.pid}`, kept) // whole or not at all: another part's gate may be reading it
  }
  return { name, bar, output, result, isOk: result !== undefined && isEnough(result, bar) }
}

const describeScore = ({ name, bar, result: { noticed, missed } }) => {
  const total = noticed + missed.length
  return `${name}: the tests notice ${noticed} of ${total} mistakes${total ? ` (${((noticed / total) * 100).toFixed(1)} %${bar === null ? '' : `, the bar is ${bar} %`})` : ''}`
}

const describeMistake = (m) =>
  `- \`${m.name}:${m.location.start.line}\` ${m.status === 'NoCoverage' ? '(no test runs it) ' : ''}\`${m.line.slice(0, 160)}\`: ${m.mutatorName}${m.replacement ? ` → \`${m.replacement.replaceAll(/\s+/g, ' ').slice(0, 120)}\`` : ''}`

const GUIDE = `# What the tests don't notice

Mutation testing puts one small mistake at a time into the lines you changed, and runs the tests. The ones
below went unnoticed: the tests would let them through. Write the tests that are missing.

- **Start where a real mistake would hurt most**: money, someone else's data, a wrong number, a lost entry.
- Read the line of each mistake and say what a user would see if it were real. Test **that**, through the
  seam its neighbours are tested at. One good test often notices several.
- An assertion is on what comes out, never on how the code does it.
- A mistake that changes nothing anyone could see is no mistake: leave it.
- Code that no behaviour needs is best taken out, and its mistakes go with it.
- **The bar, and what is left out of the count, stay as they are**: change no setting of the mutation testing.
- A test that finds a real bug stays, and you fix the bug.

Don't run the mutation testing yourself: it takes long, and the gate does it again after you.
`

if (!since) skip('nothing says where the changes began')
const configs = listGitFiles('ls-files').filter((file) => basename(file) === 'stryker.config.json' && existsSync(file) && readScripts(dirname(file)).mutation !== undefined)
if (!configs.length) skip('no workspace has a stryker.config.json and a `mutation` script')
const untracked = listGitFiles('ls-files', '--others', '--exclude-standard')
const added = new Set([...listGitFiles('diff', '--name-only', '--no-renames', '--diff-filter=A', since), ...untracked])
const changed = [...new Set([...listGitFiles('diff', '--name-only', '--no-renames', '--diff-filter=d', since), ...untracked])]

const picked = []
for (const file of configs) {
  const root = dirname(file)
  const { mutate = [], thresholds, coverageAnalysis = 'perTest' } = JSON.parse(readFileSync(file, 'utf8'))
  const files = changed.filter((f) => root === '.' || f.startsWith(`${root}/`))
    .map((path) => ({ path, name: root === '.' ? path : path.slice(root.length + 1) }))
    .filter(({ name }) => isMutated(name, mutate))
    .map(({ path, name }) => ({ name, lines: readChangedLines(path) }))
    .filter(({ lines }) => lines === undefined || lines.length)
  if (files.length) picked.push({ name: root === '.' ? basename(process.cwd()) : root, root, files, bar: thresholds?.break ?? null, isPerTest: coverageAnalysis === 'perTest' })
}
if (!picked.length) skip('no changed file is one that mutation testing covers')

const copy = realpathSync(mkdtempSync(join(tmpdir(), 'project-flow-mutation-')))
const removeCopy = () => rmSync(copy, { recursive: true, force: true, maxRetries: 5 })
for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => {
  // Stopped, such as by a gate that failed beside it. Stryker is told at the same moment, and still writes while it ends.
  isStopping = true
  setTimeout(() => {
    try { removeCopy() } finally { process.exit(1) }
  }, 1500)
})
let results
try {
  copyTree(process.cwd(), copy)
  results = await Promise.all(picked.map((workspace) => checkWorkspace({ ...workspace, folder: join(copy, workspace.root) })))
} finally {
  removeCopy()
}

for (const { name, output } of results) console.log(`---- ${name}\n${output.trimEnd()}\n`)
for (const each of results) if (each.isOk) console.log(describeScore(each))
const weak = results.filter((each) => !each.isOk)
if (weak.length) {
  const list = join(logFolder ?? '.', 'weak-tests.md')
  writeFileSync(list, [GUIDE, ...weak.flatMap(({ result, output, ...each }) => result === undefined
    ? [`## ${each.name}: the mutation testing could not run`, '', 'Most often a test fails, also without any mistake put in. The end of what it printed:', '', '```', output.trimEnd().split('\n').slice(-60).join('\n'), '```', '']
    : [`## ${describeScore({ ...each, result })}`, '', ...result.missed.slice(0, LISTED).map(describeMistake), ...result.missed.length > LISTED ? [`- and ${result.missed.length - LISTED} more`] : [], ''])].join('\n'))
  for (const each of weak) console.log(each.result === undefined ? `${each.name}: the mutation testing could not run` : describeScore(each))
  console.log(`Read ${list} first: it has every mistake no test noticed, and how to go about them.`)
  // Not `process.exit`: that drops what a pipe hasn't taken yet, and these last lines are the ones a session needs.
  process.exitCode = 1
}
