// The question format: how a session hands over a list of questions at the end of its turn.
import { existsSync } from 'node:fs'
import { isAbsolute, relative, resolve, sep } from 'node:path'

/** Taught in the preamble of an agent that writes a list of questions. */
export const QUESTIONS_FORMAT = `Your work is to write a list of questions for the user. They see only the list you hand over, in the format below.

End your turn by making this block the very last thing in your reply:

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
    "why": "Why you recommend it.",
    "pick_several": false,
    "attachments": ["docs/plan.md"]
  }
]
</questions>

It is a JSON array. Put the <questions> and </questions> tags each on a line of their own: the opening tag counts only at the start of a line. Write [] if there is nothing to ask.

Only "title" and "question" are required. Leave out "options" for an open question; the user can always answer in their own words. Every option needs a "label" and an "explanation". "recommended" repeats an option's label exactly, and "why" says why you recommend it; when "pick_several" is true "recommended" may be a list of labels. "attachments" lists files in the worktree (Markdown, images), as paths relative to it, or links for the user to look at.

A question may also have:
- "diagram": a list of short steps showing what happens today; an option may have its own "diagram" showing what choosing it would do.
- "explain_more": a longer explanation, with a comparison from everyday life, for when the user asks for more.
- "label": a short tag such as "fix before merging" or "can wait".
- "can_skip": true if the user may skip it and decide later.
An option may have "needs_no_work": true when choosing it changes nothing.`

/** How many times an unreadable list goes back to its session before the node fails. */
export const MAX_QUESTION_CORRECTIONS = 2

/** The next message to a session whose list could not be read: what was wrong, and how to put it right. */
export function buildCorrection(error: string): string {
  return `${error}\nEnd your reply with the <questions> block exactly as the format in your instructions says.`
}

export type QuestionsRead = { ok: true, questions: unknown[] } | { ok: false, error: string }

/** Reads the list of questions a turn ended with. */
export function readQuestions(output: string, worktree: string): QuestionsRead {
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
    const error = checkQuestion(q, `Question ${i + 1}`, worktree)
    if (error !== undefined) return { ok: false, error }
  }
  return { ok: true, questions }
}

const isMap = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const isTextList = (v: unknown): boolean => Array.isArray(v) && v.every((entry) => typeof entry === 'string')

/** Why one question of a list can't be read, or undefined if it can. */
function checkQuestion(q: unknown, at: string, worktree: string): string | undefined {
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
      const path = relative(worktree, resolve(worktree, file))
      if (isAbsolute(file) || path === '..' || path.startsWith(`..${sep}`)) return `${at}: "attachments" names ${file}, which is not in the worktree.`
      if (!existsSync(resolve(worktree, file))) return `${at}: "attachments" names ${file}, which does not exist.`
    }
  }
  return undefined
}
