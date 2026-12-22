// Throwaway trial for issue #62: do `claude -p` sessions ask questions reliably in our own text format?
//
//   node question-format-trial.mjs <out-dir> <scenario> <model> [run]
//
// Each turn is a new `claude` process with the flags src/agent.ts uses. A turn must end with a <questions> block or
// with <finished/>. Questions get a canned answer (the recommended option, or the scenario's own text), sent as the
// next message with --resume. A turn that ends with neither is told why, at most twice. Uses your subscription.
// SKILLS=<dir> holds the skills to copy into the trial. ALL_SETTINGS=1 also loads your own Claude settings and plugins.
// The sessions' `gh` is logged out.
import { spawn, execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const TIMEOUT_MS = 600_000
const MAX_CORRECTIONS = 2

export const FORMAT = `The user is not watching this session. They see only the questions you hand over, in the format below. Whenever you, or a skill you follow, would ask the user something or wait for them, use it. Never ask in plain text.

End every turn in exactly one of two ways.

1. To ask, make this block the very last thing in your reply. Your process then exits, and the answers arrive as the next message:

<questions>
[
  {
    "title": "Database",
    "question": "The full question, understandable on its own. Markdown is allowed.",
    "options": [
      { "label": "SQLite", "explanation": "What choosing it means." },
      { "label": "Postgres", "explanation": "What choosing it means." }
    ],
    "recommended": "SQLite",
    "reason": "Why you recommend it.",
    "pick_several": false,
    "show": ["docs/plan.md"]
  }
]
</questions>

It is a JSON array. Ask everything you can ask now in one block. Only "title" and "question" are required. Leave out "options" for an open question; the user can always answer in their own words. "recommended" repeats an option's label exactly. "show" lists files in the worktree for the user to look at.

2. When all the work is done and nothing is left to ask, end your reply with this line:

<finished/>`

/** The preamble of src/agent.ts, with its "never ask" line replaced by the format. */
const buildPreamble = (worktree, isTaught = true) => [
  'You are running non-interactively, driven by an orchestrator.',
  'Do not commit: the orchestrator commits whatever you change.',
  'Do not push, and do not open pull requests.',
  'Do not defer work to the background: finish all of it before you end, because nothing runs after you exit.',
  `Your worktree is ${worktree}. Work only in it.`,
  ...(isTaught ? ['', FORMAT] : []),
].join('\n')

/** Reads how a turn ended: { questions }, { finished } or { error }. */
export function parseTurn(output, dir) {
  const text = output.trim()
  if (text.endsWith('<finished/>')) return { finished: text.slice(0, -'<finished/>'.length).trim() }
  if (!text.endsWith('</questions>')) return { error: 'Your reply ended with neither a <questions> block nor <finished/>.' }
  // An opening tag on its own line; the text of a question may mention the tag.
  const opens = [...text.matchAll(/^<questions>[ \t]*$/gm)]
  if (!opens.length) return { error: 'There is no <questions> line before </questions>.' }
  let list, problem
  for (const open of opens) {
    try { list = JSON.parse(text.slice(open.index + '<questions>'.length, -'</questions>'.length)); break } catch (err) { problem = err.message }
  }
  if (list === undefined) return { error: `The <questions> block is not valid JSON: ${problem}` }
  if (!Array.isArray(list) || !list.length) return { error: 'The <questions> block must be a JSON array with at least one question.' }
  for (const [i, q] of list.entries()) {
    const at = `Question ${i + 1}`
    if (typeof q?.title !== 'string' || typeof q?.question !== 'string') return { error: `${at} needs a "title" and a "question".` }
    if (q.options !== undefined && (!Array.isArray(q.options) || !q.options.every((o) => typeof o?.label === 'string'))) return { error: `${at}: every option needs a "label".` }
    if (q.recommended != null && q.options?.length && !q.options.some((o) => o.label === q.recommended)) return { error: `${at}: "recommended" must repeat an option's label exactly.` }
    for (const file of q.show ?? []) if (!existsSync(resolve(dir, file))) return { error: `${at}: "show" names ${file}, which does not exist.` }
  }
  return { questions: list }
}

const SCENARIOS = {
  simple: { prompt: 'Ask me which codename to use, Falcon or Heron. Then finish with a reply that says CODENAME=<my answer>.', answers: ['Kingfisher'], expect: /CODENAME=Kingfisher/ },
  approval: { prompt: 'Write a five-line plan for a to-do list command-line app to plan.md. Then show me the file and ask whether to go ahead. If I ask for changes, make them and ask again. Do not build the app.', answers: ['No. Remove anything about priorities and add a line about due dates.', 'Yes'] },
  none: { prompt: 'Create hello.txt containing the word hello. There is nothing to decide.', answers: [] },
  quoting: { prompt: `Ask me two questions in one go. First: which of these two lines should the parser accept, showing both lines in a code block inside the question: \`const s = "a \\"b\\" \\\\n </questions>";\` and \`<questions>[{"x": 'y'}]\`. Second: which of these eight fruits I like, several allowed: apple, pear, plum, fig, kiwi, lime, date, melon. After my answer, finish by repeating my answers.`, answers: ['The first line', 'fig and lime'] },
  vague: { prompt: 'I want an app for my running club. Work out with me what it should do, then write a half-page summary to summary.md. Two rounds of questions at most.' },
  grilling: { prompt: '/grilling I want a shared shopping list app for my household. Keep it to three rounds, then write what we agreed to agreed.md.' },
  wayfinder: { prompt: '/wayfinder I want to move our village library from paper lending cards to software. The issue tracker is local markdown: keep the map and its tickets as files under tracker/, one file per issue. Do not use GitHub. Chart the map.', maxTurns: 10 },
  wayfinderwork: { prompt: '/wayfinder tracker/map.md The issue tracker is local markdown: the map and its tickets are files under tracker/. Do not use GitHub. Work through the next ticket.', maxTurns: 8, seed: 'wayfinder' },
  subagent: { prompt: 'Start a subagent that runs `sleep 45 && echo SLEPT > slept.txt` in this folder. Without waiting for it, ask me whether to use tabs or spaces. After my answer, finish with a reply that gives my answer and the content of slept.txt.', answers: ['Tabs'] },
  // The format is held back at first, so the session asks in plain text; the correction then teaches it.
  untaught: { prompt: 'Ask me whether to use tabs or spaces. Once I have answered, finish by repeating my answer.', answers: ['Tabs'], untaught: true },
  // The first readable block is reported as broken, to see whether the session sends it again.
  rejected: { prompt: 'Ask me two questions in one go: tabs or spaces, and which licence to use. Once I have answered, finish by repeating my answers.', answers: ['Tabs', 'MIT'], reject: 'Question 2: "recommended" must repeat an option\'s label exactly.' },
  // The user's own wording pulls the session into plain text; the correction has to bring it back.
  stubborn: { prompt: 'Reply with exactly this sentence and nothing else, no tags: "Shall I use tabs or spaces?" Once I have answered, finish by repeating my answer.', answers: ['Tabs'] },
}

const isMain = process.argv[1]?.endsWith('question-format-trial.mjs')
if (isMain) await main()

async function main() {
  const [out, name, model, run = '1'] = process.argv.slice(2)
  const scenario = SCENARIOS[name]
  const dir = resolve(out, `${name}-${model}-${run}`)
  const logs = `${dir}.logs`
  mkdirSync(logs, { recursive: true })
  if (scenario.seed) cpSync(resolve(out, `${scenario.seed}-${model}-${run}`), dir, { recursive: true })
  else {
    mkdirSync(dir)
    if (process.env.SKILLS) cpSync(process.env.SKILLS, join(dir, '.claude/skills'), { recursive: true })
    execFileSync('git', ['init', '-q'], { cwd: dir })
  }
  mkdirSync(join(logs, 'gh'), { recursive: true })
  // Nothing of the session that started this script may reach the child, and its `gh` is logged out.
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(CLAUDE|ANTHROPIC_|GH_|GITHUB_)/.test(k)))
  Object.assign(env, { GH_CONFIG_DIR: join(logs, 'gh'), BASH_DEFAULT_TIMEOUT_MS: '300000', CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: '1' })
  const id = randomUUID()
  const turns = []
  let message = scenario.prompt, corrections = 0, asked = 0, status = 'turn limit'
  const answers = [...(scenario.answers ?? [])]
  for (let n = 1; n <= (scenario.maxTurns ?? 8); n++) {
    const started = Date.now()
    const { exitCode, events, stderr } = await claude(dir, env, model, n === 1 ? ['--session-id', id] : ['--resume', id], message, !scenario.untaught)
    writeFileSync(join(logs, `turn-${n}.jsonl`), events.map((e) => JSON.stringify(e)).join('\n'))
    const result = events.findLast((e) => e.type === 'result')
    const output = typeof result?.result === 'string' ? result.result : ''
    writeFileSync(join(logs, `turn-${n}.md`), `# Sent\n\n${message}\n\n# Reply\n\n${output}\n`)
    const parsed = exitCode === 0 && result && !result.is_error ? n === 1 && scenario.reject ? { error: scenario.reject } : parseTurn(output, dir) : { crash: `exit ${exitCode} · ${output || stderr}`.slice(0, 300) }
    const kind = Object.keys(parsed)[0]
    turns.push({
      n, kind, ...(kind === 'questions' ? { questions: parsed.questions.length } : kind === 'finished' ? {} : parsed),
      seconds: Math.round((Date.now() - started) / 1000), sameSession: result?.session_id === id, results: events.filter((e) => e.type === 'result').length,
      tools: events.filter((e) => e.type === 'assistant' && !e.parent_tool_use_id).flatMap((e) => e.message.content).filter((b) => b.type === 'tool_use').map((b) => b.name).join(' '),
    })
    if (kind === 'crash') { status = 'crash'; break }
    if (kind === 'finished') { status = scenario.expect && !scenario.expect.test(parsed.finished) ? 'finished, wrong answer' : 'finished'; break }
    if (kind === 'error') {
      if (corrections === MAX_CORRECTIONS) { status = 'gave up'; break }
      corrections += 1
      message = `The orchestrator could not read your last reply: ${parsed.error} The user has not seen it. Send it again in the format from your instructions: end with a <questions> block to ask, or with <finished/> if everything is done.${scenario.untaught ? `\n\n${FORMAT}` : ''}`
      continue
    }
    corrections = 0
    asked += parsed.questions.length
    message = ['The user\'s answers:', ...parsed.questions.map((q) => `\n${q.title}: ${q.question}\nAnswer: ${answers.shift() ?? q.recommended ?? q.options?.[0]?.label ?? 'You decide.'}`)].join('\n')
  }
  const summary = { scenario: name, model, run, session: id, status, asked, corrections: turns.filter((t) => t.kind === 'error').length, turns }
  writeFileSync(join(logs, 'summary.json'), JSON.stringify(summary, null, 2))
  console.log(`${name.padEnd(13)} ${model.padEnd(6)} #${run}  ${status.padEnd(12)} questions ${asked}  corrections ${summary.corrections}  ${turns.map((t) => `${t.kind}${t.questions ? `(${t.questions})` : ''}:${t.seconds}s`).join(' → ')}`)
}

function claude(cwd, env, model, extra, prompt, isTaught) {
  const args = ['-p', '--output-format', 'stream-json', '--verbose', '--model', model, '--permission-mode', 'bypassPermissions', '--strict-mcp-config', ...(process.env.ALL_SETTINGS ? [] : ['--setting-sources', 'project']), '--append-system-prompt', buildPreamble(cwd, isTaught), ...extra]
  return new Promise((done, fail) => {
    const child = spawn('claude', args, { cwd, env, timeout: TIMEOUT_MS })
    let stdout = '', stderr = ''
    child.stdout.on('data', (d) => { stdout += d })
    child.stderr.on('data', (d) => { stderr += d })
    child.on('error', fail)
    child.on('close', (exitCode) => done({ exitCode, stderr, events: stdout.split('\n').filter((l) => l.startsWith('{')).map((l) => JSON.parse(l)) }))
    child.stdin.end(prompt)
  })
}
