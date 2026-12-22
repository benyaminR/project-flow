// Pushes the run branch, then opens its pull request against the base as a draft, or updates the
// open one. Never merges. The description is for a person who didn't write the code: verdict, summary with a
// sketch, evidence, one checkbox per gap, one folded prompt that walks through the gaps, merge
// danger and a footer. Everything meant for an agent goes to the first comment.
// Usage: node open-pr.mjs <spec> <run-branch> <base>
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'

const [spec, runBranch, base] = process.argv.slice(2)
if (!spec || !runBranch || !base) {
  console.error('usage: node open-pr.mjs <spec> <run-branch> <base>')
  process.exit(2)
}
const run = (file, args) => execFileSync(file, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).trim()
const statusOf = (name) => process.env[`${name}_STATUS`] ?? 'skipped'
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`

/** GitHub refuses a comment longer than 65,536 characters; this leaves room for the lines added around the blocks. */
const COMMENT_LIMIT = 64_000
/** How a run finds the comments it wrote; GitHub doesn't show it. */
const COMMENT_MARKER = '<!-- project-flow: first comment -->\n'
const COMMENT_INTRO = 'The details behind this PR\'s checklist, written for the agent that settles it. You don\'t need to read this.'
const COMMENT_CONTINUED = 'The details behind this PR\'s checklist, continued.'
const CONTINUES = '<sub>This continues in the next comment.</sub>'

const REVIEWS = [['naming fix', 'NAMING_FIX'], ['spec review', 'SPEC_REVIEW'], ['architecture review', 'ARCHITECTURE_REVIEW'], ['finding check', 'GAPS']]
const failedReviews = REVIEWS.filter(([, name]) => statusOf(name) !== 'done').map(([title]) => title)
const isChecked = statusOf('GAPS') === 'done'
const gaps = (isChecked ? JSON.parse(process.env.GAPS || '[]') : []).map((gap, i) => ({ ...gap, number: gap.number ?? i + 1 }))
const issues = JSON.parse(process.env.ISSUES || '[]')

/** The sections of a Markdown text by their `## ` heading, such as the checking session's findings.md. */
function sections(text) {
  const found = {}
  for (const part of `\n${text}`.split(/\n## /).slice(1)) {
    const [heading, ...rest] = part.split('\n')
    found[heading.trim()] = rest.join('\n').trim()
  }
  return found
}

const findings = sections(process.env.FINDINGS && existsSync(process.env.FINDINGS) ? readFileSync(process.env.FINDINGS, 'utf8') : '')
const countNumbered = (text) => (text ?? '').split('\n').filter((line) => /^\d+\.\s/.test(line)).length
const minorPoints = countNumbered(findings['Minor points'])
const notReal = countNumbered(findings['Not real'])
const described = statusOf('DESCRIPTION') === 'done' ? sections(process.env.DESCRIPTION ?? '') : {}

function buildVerdict() {
  if (!isChecked) return '**Not ready to merge: the findings were not checked, so nobody knows which need a decision.**'
  if (gaps.length) return `**Not ready to merge: ${plural(gaps.length, 'gap needs', 'gaps need')} your decision.**`
  if (failedReviews.length) return `**Ready to merge, with care: no gap needs a decision, but ${plural(failedReviews.length, 'review', 'reviews')} failed to run.**`
  return '**Ready to merge: no gap needs a decision.**'
}

function buildSummary() {
  return described.Summary || 'The summary is missing: the session that writes it did not finish. The first comment has the full reports.'
}

function buildEvidence() {
  const lines = []
  if (described.Evidence) lines.push(described.Evidence)
  lines.push(...buildTested())
  if (failedReviews.length) lines.push(`- **Failed to run:** the ${failedReviews.join(', the ')}. What it would have checked is unchecked, so a short list here is not a clean result.`)
  lines.push(`- **Minor points:** ${minorPoints}, in the first comment. They need no decision.`)
  return lines.join('\n')
}

/** What the tester saw working, and every test path and step it could not test, which are never gaps. */
function buildTested() {
  const status = process.env.TEST_STATUS
  if (status === undefined) return ['- **Not seen working:** nobody has used the app with this change. This flow has no tester.']
  if (status === 'skipped') {
    const kept = process.env.TEST_PATHS && existsSync(process.env.TEST_PATHS) ? JSON.parse(readFileSync(process.env.TEST_PATHS, 'utf8')) : {}
    return [`- **Not tested:** nothing was tested in the app: ${(kept.no_test_paths ?? 'no test paths were approved').trim().replace(/\.$/, '')}.`]
  }
  if (status !== 'done') return [`- **Not seen working:** the tester failed to run (${status}), so nobody has used the app with this change.`]
  const paths = JSON.parse(process.env.TEST_REPORT || '{"paths":[]}').paths
  const passed = paths.filter((path) => path.result === 'passed').length
  const reason = (text) => (text ?? 'no reason given').trim().replace(/\.$/, '')
  const notTested = paths.flatMap((path) => path.result === 'not-tested'
    ? [`- **Not tested:** ${path.title}: ${reason(path.not_tested_because)}.`]
    : path.steps.filter((step) => step.result === 'not-tested').map((step) => `- **Not tested:** ${path.title}, step ${step.step}: ${reason(step.not_tested_because)}.`))
  return [`- **Seen working in the app:** ${passed} of ${plural(paths.length, 'test path', 'test paths')} passed on an iPhone simulator, on video.`, ...notTested]
}

/** One plain sentence for a gap's checkbox: its own summary, or what happens today. */
function gapSentence(gap) {
  if (gap.summary) return gap.summary.trim()
  const today = (gap.question ?? '').match(/\*\*Today:\*\*\s*([^\n]*)/)
  const text = (today ? today[1] : (gap.question ?? '').split('\n')[0]).trim()
  return text.charAt(0).toUpperCase() + text.slice(1)
}

const gapTitle = (gap) => `${gap.number}. ${(gap.title ?? '').trim().replace(/\.$/, '')}.`

function buildChecklist() {
  if (!isChecked) return `The findings were not checked: the checking session is ${statusOf('GAPS')}. Every report is in the first comment.`
  if (!gaps.length) return 'Nothing: no finding needs a decision.'
  const groups = [['fix before merging', 'Fix before merging'], ['can wait', 'Can wait']]
  const lines = []
  for (const [label, heading] of [...groups, [undefined, 'Decide']]) {
    const inGroup = gaps.filter((gap) => label === undefined ? !groups.some(([l]) => l === gap.label) : gap.label === label)
    if (!inGroup.length) continue
    lines.push(`**${heading}**`, '', ...inGroup.map((gap) => `- [ ] **${gapTitle(gap)}** ${gapSentence(gap)}`), '')
  }
  return lines.join('\n').trim()
}

function buildPrompt() {
  return `<details><summary><b>Settle them with Claude</b>: open, copy, and paste into Claude Code</summary>

\`\`\`text
Help me settle the open gaps in the pull request of branch ${runBranch}
(gh pr view ${runBranch}).

I didn't write this code and don't know its file or module names.

First, without asking me anything:
- Read the PR description. The gaps are the unticked boxes under "To do".
- Read the PR's first comment, and the second one if it continues there.
  It has the evidence for each gap, under the same number: files, lines
  and the quote from the spec.
- Read the spec (issue #${spec}) and GLOSSARY.md, and check out the PR's branch.
- Check in the code that each gap is still real.

Then take me through the gaps one at a time, in order. For each one:
1. Tell me what goes wrong, in plain words, with an example of when I'd
   notice it. Leave out file names unless I ask.
2. If it isn't real any more, say why and move on.
3. Give me two or three options, including leaving it as it is. Say what
   each one means for me. Recommend one.
4. Wait for my answer. Don't change any code yet.
5. Tick the gap in the PR description and add my decision under it, as
   one indented line "  **Decision:** ...": fix it, leave it as it is, or
   not a real gap. Change no other line.

After the last gap, list my decisions and ask if you can start. Then:
- Make the changes, keep them small, and add a test for each fix.
- Run the gates, and push to the PR's branch.
- In the PR description, change "fix it" to "fixed" for each one that is done.
- Tell me if the PR is ready to merge. Don't merge it yourself.
\`\`\`
</details>`
}

function buildMergeDanger() {
  return described['Merge Danger'] || 'Unknown: the session that judges it did not finish. Read the change before merging.'
}

function buildFooter() {
  const inComment = [
    gaps.length ? 'the evidence for each gap' : '',
    plural(minorPoints, 'minor point', 'minor points'),
    plural(notReal, 'finding that wasn\'t real', 'findings that weren\'t real'),
    'the full reports',
  ].filter(Boolean)
  const list = `${inComment.slice(0, -1).join(', ')} and ${inComment.at(-1)}`
  return `<sub>Closes #${spec} · ${plural(issues.length, 'issue', 'issues')} · ${list} are in the first comment</sub>`
}

const fold = (summary, text) => `<details><summary>${summary}</summary>\n\n${text.trim()}\n\n</details>`

/**
 * One folded block, or several when its text alone is too long for one comment: cut between lines,
 * with an open code block closed at the cut and opened again after it.
 */
function foldInParts(summary, text) {
  const room = COMMENT_LIMIT - COMMENT_INTRO.length - COMMENT_MARKER.length - summary.length - 200
  const pieces = []
  let lines = []
  let length = 0
  let fence = null
  const cut = () => {
    pieces.push([...lines, ...(fence ? ['```'] : [])].join('\n'))
    lines = fence ? [fence] : []
    length = lines.join('\n').length
  }
  for (let line of text.trim().split('\n')) {
    while (line.length > room) {
      if (lines.length) cut()
      lines.push(line.slice(0, room))
      cut()
      line = line.slice(room)
    }
    if (length + line.length + 1 > room) cut()
    lines.push(line)
    length += line.length + 1
    if (/^\s*```/.test(line)) fence = fence ? null : line.trim()
  }
  pieces.push(lines.join('\n'))
  return pieces.length === 1 ? [fold(summary, pieces[0])] : pieces.map((piece, i) => fold(`${summary}, part ${i + 1} of ${pieces.length}`, piece))
}

/** A gap's evidence for the agent that settles it: the lines that show it, quoted, and the full question. */
function buildGapEvidence(gap) {
  const lines = (gap.evidence ?? []).map((e) => `- \`${e.file}:${e.line}\`${e.quote ? `\n\n  > ${String(e.quote).replaceAll('\n', '\n  > ')}` : ''}`)
  return [
    `**${gapTitle(gap)}** ${gap.label ? `(${gap.label})` : ''}`.trim(),
    lines.length ? lines.join('\n') : 'No evidence given.',
    gap.question ?? '',
    ...(gap.options ?? []).map((o) => `- **${o.label}**${o.label === gap.recommended ? ' (recommended)' : ''}: ${o.explanation}`),
    gap.why ? `Recommended because: ${gap.why}` : '',
  ].filter(Boolean).join('\n\n')
}

/** A report's text when its node is done, else one line on why it is missing. */
function buildReport(name) {
  const status = statusOf(name)
  const text = (process.env[name] ?? '').trim()
  if (status === 'done' && text) return text
  return `It is missing: its node is ${status === 'done' ? 'done but returned nothing' : status}.`
}

/** The first comment's blocks, each folded: the gaps' evidence, the minor points, the disproved findings, the reports. */
function buildCommentBlocks() {
  const blocks = []
  if (gaps.length) {
    const summary = gaps.length === 1 ? `Evidence for gap ${gaps[0].number}` : `Evidence for gaps ${gaps.map((gap) => gap.number).join(', ')}`
    blocks.push(...foldInParts(summary, gaps.map(buildGapEvidence).join('\n\n---\n\n')))
  }
  blocks.push(...foldInParts(plural(minorPoints, 'minor point', 'minor points'), findings['Minor points'] || 'None found.'))
  blocks.push(...foldInParts(plural(notReal, 'finding that wasn\'t real', 'findings that weren\'t real'), findings['Not real'] || 'None found.'))
  for (const [title, name] of REVIEWS.filter(([, name]) => name !== 'GAPS')) {
    blocks.push(...foldInParts(title.charAt(0).toUpperCase() + title.slice(1), buildReport(name)))
  }
  return blocks
}

/** The first comment's blocks packed into as few comments as GitHub allows, whole blocks each. */
function splitComment(blocks) {
  const parts = [[COMMENT_INTRO]]
  for (const block of blocks) {
    const part = parts.at(-1)
    if (part.length > 1 && [...part, block, CONTINUES].join('\n\n').length > COMMENT_LIMIT) parts.push([COMMENT_CONTINUED, block])
    else part.push(block)
  }
  return parts.map((part, i) => [COMMENT_MARKER + part[0], ...part.slice(1), ...(i < parts.length - 1 ? [CONTINUES] : [])].join('\n\n'))
}

const specTitle = run('gh', ['issue', 'view', spec, '--json', 'title', '--jq', '.title'])
const title = `#${spec} — ${specTitle}`
const body = [
  buildVerdict(),
  '## Summary',
  buildSummary(),
  '## Evidence',
  buildEvidence(),
  '## To do',
  buildChecklist(),
  buildPrompt(),
  '## Merge Danger',
  buildMergeDanger(),
  buildFooter(),
].join('\n\n')

run('git', ['push', '-q', '-u', 'origin', `${runBranch}:${runBranch}`])
const open = JSON.parse(run('gh', ['pr', 'list', '--head', runBranch, '--base', base, '--state', 'open', '--json', 'number,url']))
let number
if (open.length) {
  number = open[0].number
  run('gh', ['pr', 'edit', String(number), '--title', title, '--body', body])
  console.log(`updated ${open[0].url}`)
} else {
  // A draft until the changes for its gaps are made and pass the gate.
  const url = run('gh', ['pr', 'create', '--draft', '--head', runBranch, '--base', base, '--title', title, '--body', body])
  const created = url.match(/\/pull\/(\d+)/)
  if (!created) throw new Error(`gh pr create printed no pull request URL: ${url}`)
  number = Number(created[1])
  console.log(`opened ${url}`)
}

// A run that comes again edits the comments an earlier run left, in order, and removes the parts it no longer needs.
const earlier = run('gh', ['api', '--paginate', `repos/{owner}/{repo}/issues/${number}/comments`, '--jq', '.[] | {id, body} | @json'])
  .split('\n').filter(Boolean).map((line) => JSON.parse(line)).filter((c) => c.body.startsWith(COMMENT_MARKER))
const parts = splitComment(buildCommentBlocks())
for (const [i, part] of parts.entries()) {
  if (earlier[i]) run('gh', ['api', '-X', 'PATCH', `repos/{owner}/{repo}/issues/comments/${earlier[i].id}`, '-f', `body=${part}`])
  else run('gh', ['api', '-X', 'POST', `repos/{owner}/{repo}/issues/${number}/comments`, '-f', `body=${part}`])
}
for (const extra of earlier.slice(parts.length)) run('gh', ['api', '-X', 'DELETE', `repos/{owner}/{repo}/issues/comments/${extra.id}`])
