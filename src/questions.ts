// The question format: how a session hands over a list of questions at the end of its turn.
import { existsSync } from 'node:fs'
import { isAbsolute, relative, resolve, sep } from 'node:path'

/** One question in the format, as an example. */
const EXAMPLE_QUESTION = `  {
    "title": "Database",
    "question": "The full question, understandable on its own. Markdown is allowed.",
    "options": [
      { "label": "SQLite", "explanation": "What choosing it means." },
      { "label": "Postgres", "explanation": "What choosing it means." }
    ],
    "recommended": "SQLite",
    "why": "Why you recommend it.",
    "pick_several": false,
    "attachments": ["docs/plan.md"]
  }`

/** What each question of a list may hold. */
const QUESTION_FIELDS = `Only "title" and "question" are required. Leave out "options" for an open question; the user can always answer in their own words. Every option needs a "label" and an "explanation". "recommended" repeats an option's label exactly, and "why" says why you recommend it; when "pick_several" is true "recommended" may be a list of labels. "attachments" lists files in the worktree (Markdown, images), as paths relative to it, or links for the user to look at.

A question may also have:
- "diagram": a list of short steps showing what happens today; an option may have its own "diagram" showing what choosing it would do.
- "explain_more": a longer explanation, with a comparison from everyday life, for when the user asks for more.
- "label": a short tag such as "fix before merging" or "can wait".
- "can_skip": true if the user may skip it and decide later.
An option may have "needs_no_work": true when choosing it changes nothing.`

/** Taught in the preamble of an agent that writes a list of questions. */
export const QUESTIONS_FORMAT = `Your work is to write a list of questions for the user. They see only the list you hand over, in the format below.

End your turn by making this block the very last thing in your reply:

<questions>
[
${EXAMPLE_QUESTION}
]
</questions>

It is a JSON array. Put the <questions> and </questions> tags each on a line of their own: the opening tag counts only at the start of a line. Write [] if there is nothing to ask.

${QUESTION_FIELDS}`

/** Taught in the preamble of an agent with `can_ask`: it asks in rounds while it works, and says when it is finished. */
export const CAN_ASK_FORMAT = `You may ask the user questions while you work. Every turn ends in one of two ways, as the very last thing in your reply:

1. With a round of questions, when you need the user's answers to go on:

<questions>
[
${EXAMPLE_QUESTION}
]
</questions>

All questions of a round are shown together and answered together, so ask everything you need at that point in one round. The answers come back as your next message, and you go on from there. Ask only what changes the result; decide small things yourself.

A round may also attach a file kept in the run home, outside the repo, by its full path.

To list the small things you decided yourself, so that the user can change them, write an object instead of the array: {"questions": [...], "decided": ["Dates are shown as 22 Dec 2026", "..."]}. Each decided entry is one short sentence.

2. With this line, once your work is done and you have nothing more to ask:

<finished/>

What you write before <finished/> is your final output, which later nodes of the flow see. They never see your questions and answers, so put everything they need into it.

Put the <questions> and </questions> tags, and <finished/>, each on a line of their own: the opening tag counts only at the start of a line. The block between the tags is JSON.

${QUESTION_FIELDS}`

/** How many times an unreadable list goes back to its session before the node fails. */
export const MAX_QUESTION_CORRECTIONS = 2

/** The next message to a session whose list could not be read: what was wrong, and how to put it right. */
export function buildCorrection(error: string, { canAsk = false }: { canAsk?: boolean } = {}): string {
  return canAsk
    ? `${error}\nEnd your reply with a <questions> block or with <finished/>, exactly as the format in your instructions says.`
    : `${error}\nEnd your reply with the <questions> block exactly as the format in your instructions says.`
}

/** How a can_ask agent's turn ended: a round of questions, or finished with its final output. */
export type TurnRead = { ok: true, finished: true, output: string } | { ok: true, finished: false, questions: unknown[], decided: string[] } | { ok: false, error: string }

/**
 * Reads the end of a can_ask agent's turn: `<finished/>` or a round of questions. A round may attach
 * files kept in the run home, such as designs, by their full path.
 */
export function readTurn(output: string, worktree: string, runHome?: string): TurnRead {
  const text = output.trim()
  const finished = /(?:^|\n)<finished\/>$/.exec(text)
  if (finished) return { ok: true, finished: true, output: text.slice(0, finished.index).trim() }
  if (!text.endsWith('</questions>')) return { ok: false, error: 'Your reply ended with neither a <questions> block nor <finished/>.' }
  const read = readQuestions(text, worktree, { isRound: true, runHome })
  if (!read.ok) return read
  const decided = read.decided ?? []
  if (!read.questions.length && !decided.length) return { ok: false, error: 'The <questions> block holds no question. End your reply with <finished/> when you have nothing to ask.' }
  return { ok: true, finished: false, questions: read.questions, decided }
}

export type QuestionsRead = { ok: true, questions: unknown[], decided?: string[] } | { ok: false, error: string }

/**
 * Reads the list of questions a turn ended with. A round of a can_ask agent may instead be an object
 * with the list as "questions" and the small things it decided by itself as "decided".
 */
export function readQuestions(output: string, worktree: string, { isRound = false, runHome }: { isRound?: boolean, runHome?: string } = {}): QuestionsRead {
  const text = output.trim()
  if (!text.endsWith('</questions>')) return { ok: false, error: 'Your reply did not end with a <questions> block.' }
  // Only an opening tag at the start of a line counts; the text of a question may mention the tag.
  const opens = [...text.matchAll(/^<questions>/gm)]
  if (!opens.length) return { ok: false, error: 'There is no <questions> line before </questions>.' }
  let list: unknown
  let problem = ''
  for (const open of opens) {
    try {
      list = JSON.parse(text.slice(open.index + '<questions>'.length, -'</questions>'.length))
      break
    } catch (err) {
      problem = (err as Error).message
    }
  }
  if (list === undefined) return { ok: false, error: `The <questions> block is not valid JSON: ${problem}` }
  let decided: string[] | undefined
  if (isRound && isMap(list)) {
    if (list.decided !== undefined && (!isTextList(list.decided) || (list.decided as string[]).some((d) => d.trim() === ''))) return { ok: false, error: 'The <questions> block: "decided" must be a list of sentences, each a text.' }
    if (!Array.isArray(list.questions)) return { ok: false, error: 'The <questions> block: "questions" must be a JSON array.' }
    decided = list.decided as string[] | undefined
    list = list.questions
  }
  if (!Array.isArray(list)) return { ok: false, error: 'The <questions> block must be a JSON array.' }
  // An empty recommendation is no recommendation.
  const questions = list.map((q: unknown) => {
    if (!isMap(q)) return q
    const isEmpty = q.recommended === '' || q.recommended === null || (Array.isArray(q.recommended) && !q.recommended.length)
    if (!isEmpty) return q
    const rest = { ...q }
    delete rest.recommended
    return rest
  })
  for (const [i, q] of questions.entries()) {
    const error = checkQuestion(q, `Question ${i + 1}`, worktree, runHome)
    if (error !== undefined) return { ok: false, error }
  }
  return { ok: true, questions, ...decided !== undefined && { decided } }
}

const isMap = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const isTextList = (v: unknown): boolean => Array.isArray(v) && v.every((entry) => typeof entry === 'string')

/**
 * Whether a file, by its full path, is kept in the run home itself, such as a design. The run's
 * worktrees check out the repo inside the run home, so a file in one of them is in the repo, not kept here.
 */
export function isKeptInRunHome(file: string, runHome: string): boolean {
  const path = relative(runHome, file)
  if (!isAbsolute(file) || path === '' || path === '..' || path.startsWith(`..${sep}`) || isAbsolute(path)) return false
  const top = path.split(sep)[0]
  return top !== 'run' && top !== 'worktrees'
}

/** Why one question of a list can't be read, or undefined if it can. */
function checkQuestion(q: unknown, at: string, worktree: string, runHome?: string): string | undefined {
  if (!isMap(q) || typeof q.title !== 'string' || q.title === '' || typeof q.question !== 'string') return `${at} needs a "title" and a "question".`
  for (const key of ['why', 'explain_more', 'label']) if (q[key] !== undefined && typeof q[key] !== 'string') return `${at}: "${key}" must be text.`
  for (const key of ['pick_several', 'can_skip']) if (q[key] !== undefined && typeof q[key] !== 'boolean') return `${at}: "${key}" must be true or false.`
  if (q.diagram !== undefined && !isTextList(q.diagram)) return `${at}: "diagram" must be a list of steps, each a text.`
  const options = q.options ?? []
  if (!Array.isArray(options)) return `${at}: "options" must be a list.`
  for (const [j, option] of options.entries()) {
    const atOption = `${at}, option ${j + 1}`
    if (!isMap(option) || typeof option.label !== 'string' || typeof option.explanation !== 'string') return `${atOption} needs a "label" and an "explanation".`
    if (option.diagram !== undefined && !isTextList(option.diagram)) return `${atOption}: "diagram" must be a list of steps, each a text.`
    if (option.needs_no_work !== undefined && typeof option.needs_no_work !== 'boolean') return `${atOption}: "needs_no_work" must be true or false.`
  }
  if (q.recommended !== undefined) {
    if (Array.isArray(q.recommended) && q.pick_several !== true) return `${at}: "recommended" can be a list only when several can be picked ("pick_several": true).`
    const recommended = Array.isArray(q.recommended) ? q.recommended : [q.recommended]
    if (!recommended.every((r) => typeof r === 'string')) return `${at}: "recommended" must be an option's label, or a list of them.`
    if (options.length && !recommended.every((r) => options.some((o) => o.label === r))) return `${at}: "recommended" must repeat an option's label exactly.`
    if (typeof q.why !== 'string' || q.why === '') return `${at}: a "recommended" needs a "why".`
  }
  if (q.attachments !== undefined) {
    if (!isTextList(q.attachments)) return `${at}: "attachments" must be a list of files in the worktree or links.`
    for (const file of q.attachments as string[]) {
      if (/^https?:\/\//.test(file)) continue
      if (runHome !== undefined && isKeptInRunHome(file, runHome)) {
        if (!existsSync(file)) return `${at}: "attachments" names ${file}, which does not exist.`
        continue
      }
      const path = relative(worktree, resolve(worktree, file))
      if (isAbsolute(file) || path === '..' || path.startsWith(`..${sep}`)) return `${at}: "attachments" names ${file}, which is not in the worktree${runHome !== undefined ? ' or kept in the run home' : ''}.`
      if (!existsSync(resolve(worktree, file))) return `${at}: "attachments" names ${file}, which does not exist.`
    }
  }
  return undefined
}
