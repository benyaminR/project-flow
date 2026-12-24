// Pushes the changes made for the gaps to the run branch, says in its pull request how it stands now, and
// takes it out of draft: the changes passed the full gate, a review and the tester, so it is ready for you.
// Only the verdict and the section "After your decisions" are written; every other line stays.
// Usage: node push-changes.mjs <run-branch>
import { execFileSync } from 'node:child_process'
import { describeMismatch, describeResult } from './pr-text.mjs'

const [runBranch] = process.argv.slice(2)
if (!runBranch) {
  console.error('usage: node push-changes.mjs <run-branch>')
  process.exit(2)
}
const run = (file, args, input) => execFileSync(file, args, { encoding: 'utf8', input, maxBuffer: 64 * 1024 * 1024 }).trim()
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`
const readJson = (text, otherwise) => {
  try {
    return JSON.parse(text || '')
  } catch {
    return otherwise
  }
}

const work = readJson(process.env.WORK, [])
const undecided = readJson(process.env.DECISIONS, []).filter((d) => d.answer === null).length
const isRetested = process.env.RETEST_STATUS === 'done'
const paths = isRetested ? readJson(process.env.RETEST, { paths: [] }).paths : []
const wrong = paths.filter((path) => path.mismatches?.length)
const count = wrong.reduce((n, path) => n + path.mismatches.length, 0)
const notTested = paths.flatMap((path) => path.steps.filter((step) => step.result === 'not-tested').map((step) => ({ path, step })))
const hasFailed = process.env.RETEST_STATUS === 'failed'

function buildVerdict() {
  if (undecided) return `**Not ready to merge: ${plural(undecided, 'gap needs', 'gaps need')} your decision.**`
  if (count) return `**Not ready to merge: after the changes, the app still shows ${plural(count, 'thing that isn\'t', 'things that aren\'t')} right.**`
  if (hasFailed) return '**Ready to merge, with care: every gap is decided, but nobody has seen the changes in the app.**'
  if (notTested.length) return `**Ready to merge, with care: every gap is decided, but ${plural(notTested.length, 'step', 'steps')} could not be tested again.**`
  return '**Ready to merge: every gap is decided, and the changes are made and checked.**'
}

const BEGIN = '<!-- project-flow: after the decisions -->'
const END = '<!-- project-flow: end of after the decisions -->'

/** What was done after the decisions, and what the app shows since: written anew each time. */
function buildSection() {
  if (!work.length && process.env.RETEST_STATUS === 'skipped') return ''
  const passed = paths.filter((path) => path.result === 'passed').length
  const seen = isRetested ? `${passed} of ${plural(paths.length, 'test path', 'test paths')} walked again passed on an iPhone simulator. The videos are in the app.`
    : hasFailed ? 'nothing. The tester failed to run, so nobody has used the app since the changes.'
    : 'nothing. No test path covers the changes.'
  return [
    BEGIN, '## After your decisions', '',
    `- **Changed:** ${plural(work.length, 'gap', 'gaps')}. The full gate passes, and a review read every change.`,
    `- **Seen working after the changes:** ${seen}`,
    ...wrong.flatMap((path) => [`- **${path.title}:** ${describeResult(path)}`, ...path.mismatches.flatMap((m) => describeMismatch(m, m.gap, '  '))]),
    ...notTested.map(({ path, step }) => `- **Not tested again:** ${path.title}, step ${step.step}: ${(step.not_tested_because ?? 'no reason given').trim().replace(/\.$/, '')}.`),
    '', 'What the sections below say was seen before these changes.', END,
  ].join('\n')
}

run('git', ['push', '-q', 'origin', `${runBranch}:${runBranch}`])
const body = run('gh', ['pr', 'view', runBranch, '--json', 'body', '--jq', '.body'])
const section = buildSection()
const withoutSection = body.replace(new RegExp(`${BEGIN}[^]*?${END}\\n*`), '')
const isDecided = undecided > 0 || section !== '' || readJson(process.env.DECISIONS, []).length > 0
// The verdict is the description's first line, unless a person rewrote it.
const VERDICT = /^\*\*(?:Not ready|Ready) to merge[^\n]*\*\*(?=\n|$)/
const judged = isDecided ? withoutSection.replace(VERDICT, () => buildVerdict()) : withoutSection
const first = judged.search(/^## /m)
const edited = section === '' ? judged : first === -1 ? `${judged}\n\n${section}` : `${judged.slice(0, first)}${section}\n\n${judged.slice(first)}`
if (edited !== body) run('gh', ['pr', 'edit', runBranch, '--body-file', '-'], edited)
run('gh', ['pr', 'ready', runBranch])
console.log(`pushed ${runBranch}, and its pull request is ready for review`)
