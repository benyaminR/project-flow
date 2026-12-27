// The test report, ready to draw: one sentence on how many test paths work, every path with its
// video and steps, the mismatches as dots on its video's bar, and where the screen opens.
import type { Box, Mismatch, PathReport, StepReport, TestPathToCome, TestReport } from './tester.ts'

export interface ViewMismatch {
  kind: Mismatch['kind'], expected: string, seen: string, screenshot: string | null, design: string | null
  where: { app?: Box, design?: Box } | null
  /** The second of the video at which its step starts; null when the video doesn't say. */
  at: number | null
  /** The gap it became, once the gaps are asked; null before. */
  gap: GapLink | null
}

/** A gap of an ask of gaps: the question, its place among the gaps, its number and its title. */
export interface GapLink { question: string, index: number, number: number, title: string }

/** A gap's mismatch as its screen shows it: the path and step, the pictures, and the second of the video. */
export interface GapMismatch {
  pathId: string, path: string, step: string, kind: Mismatch['kind'], expected: string, seen: string, screenshot: string | null, design: string | null
  where: { app?: Box, design?: Box } | null, video: string | null, at: number | null
}

/** Which mismatch a gap is, as the gap names it: the test path's id and the step's number. */
export interface MismatchRef { path: string, step: number }

/** Finds the gap a mismatch became, by its test path's id and its step's number. */
export type FindGap = (path: string, step: number) => GapLink | null

/** The mismatch a gap names, ready for its screen; null when no report has it. */
export function findGapMismatch(reports: TestReport[], ref: MismatchRef): GapMismatch | null {
  for (const report of reports) {
    const path = report.paths.find((p) => p.id === ref.path)
    const mismatch = path?.mismatches.find((m) => m.step === ref.step)
    if (path === undefined || mismatch === undefined) continue
    const step = path.steps.find((s) => s.step === ref.step)
    return {
      pathId: path.id, path: path.title, step: step?.do ?? '', kind: mismatch.kind, expected: mismatch.expected, seen: mismatch.seen,
      screenshot: mismatch.screenshot ?? null, design: mismatch.design_screenshot ?? mismatch.design ?? null, where: mismatch.where ?? null, video: path.video ?? null, at: step?.video_at ?? null,
    }
  }
  return null
}

export interface ViewStep {
  step: number, do: string, see: string, result: StepReport['result'], retried: boolean, notTestedBecause: string | null
  /** The second of the video at which it starts; null for a step that was never reached. */
  at: number | null
  mismatches: ViewMismatch[]
  /** What the screen should look like, shown beside the video, with where the app differs; null without a design. */
  design: { file: string, differences: Box[] } | null
}

export interface ViewPath {
  /** `testing` and `next` while the tester works: the paths it walks now, one per lane, and those after them. */
  id: string, title: string, result: PathReport['result'] | 'testing' | 'next', notTestedBecause: string | null, video: string | null
  steps: ViewStep[]
  /** The seconds of the video at which a mismatch is, as dots on its video's bar. */
  dots: number[]
}

export interface ViewTestReport {
  sentence: string
  paths: ViewPath[]
  /** Where the screen opens: at the first mismatch, or at the start of the first path. */
  open: { path: number, at: number }
}

const count = (n: number, one: string, more: string): string => `${n} ${n === 1 ? one : more}`

/** "a", "a and b", "a, b and c". */
const listInWords = (parts: string[]): string => parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`

/** How many of `paths` have a mismatch and weren't tested, each a part of a sentence; none for none. */
function describeProblems(paths: PathReport[], notWalked: number): string[] {
  const mismatches = paths.filter((p) => p.result === 'mismatch').length
  const notTested = paths.filter((p) => p.result === 'not-tested').length + notWalked
  return [
    ...mismatches ? [`${count(mismatches, 'has', 'have')} a mismatch`] : [],
    ...notTested ? [`${count(notTested, 'wasn\'t', 'weren\'t')} tested`] : [],
  ]
}

/** How many test paths work, have a mismatch or weren't tested, in one sentence; `notWalked` were never walked. */
function describeReport(paths: PathReport[], notWalked: number): string {
  const total = paths.length + notWalked
  const passed = paths.filter((p) => p.result === 'passed').length
  if (total === 0) return 'There are no test paths.'
  if (passed === total) return total === 1 ? 'The test path works.' : `All ${total} test paths work.`
  return `${listInWords([`${passed} of ${count(total, 'test path works', 'test paths work')}`, ...describeProblems(paths, notWalked)])}.`
}

/** The design a step is compared with: the one its mismatches name, else the one the step leads to. */
function findStepDesign(step: StepReport, mismatches: ViewMismatch[]): ViewStep['design'] {
  const file = mismatches.find((m) => m.design !== null)?.design ?? step.design
  if (file === undefined) return null
  return { file, differences: mismatches.filter((m) => m.design === file).flatMap((m) => m.where?.design ?? []) }
}

function toViewPath(path: PathReport, findGap: FindGap): ViewPath {
  const steps = path.steps.map((step): ViewStep => {
    const at = step.video_at ?? null
    const mismatches = path.mismatches.filter((m) => m.step === step.step).map((m): ViewMismatch => ({
      kind: m.kind, expected: m.expected, seen: m.seen, screenshot: m.screenshot ?? null, design: m.design_screenshot ?? m.design ?? null, where: m.where ?? null, at, gap: findGap(path.id, m.step),
    }))
    return {
      step: step.step, do: step.do, see: step.see, result: step.result, retried: step.retried, notTestedBecause: step.not_tested_because ?? null, at,
      mismatches, design: findStepDesign(step, mismatches),
    }
  })
  return {
    id: path.id, title: path.title, result: path.result, notTestedBecause: path.not_tested_because ?? null, video: path.video ?? null, steps,
    dots: steps.flatMap((s) => s.mismatches.map((m) => m.at)).filter((at) => at !== null),
  }
}

/** How far the tester is, and how many of the test paths it walked so far work, have a mismatch or weren't tested. */
function describeProgress(walked: PathReport[], walking: number, total: number): string {
  const passed = walked.filter((p) => p.result === 'passed').length
  const parts = [...passed ? [count(passed, 'works', 'work')] : [], ...describeProblems(walked, 0)]
  const now = walking > 1 ? `Walking ${walking} test paths at once, ${walked.length} of ${total} done` : `Walking test path ${walked.length + 1} of ${total}`
  return `${now}${parts.length ? `; so far ${listInWords(parts)}` : ''}.`
}

/**
 * The report ready to draw. While the tester works, `toCome` names the test paths it hasn't finished, each at
 * its place among the others: those it walks now say so, else it is the first. When it stopped before them,
 * they weren't tested.
 */
export function buildTestReportView(report: TestReport, findGap: FindGap, toCome: TestPathToCome[] = [], isWorking = false): ViewTestReport {
  const walking = toCome.filter((path) => path.is_walking).length
  const paths = report.paths.map((p) => toViewPath(p, findGap))
  for (const [k, { id, title, place, is_walking }] of toCome.entries()) {
    const isWalked = walking ? is_walking === true : k === 0
    paths.splice(place ?? paths.length, 0, {
      id, title, result: !isWorking ? 'not-tested' : isWalked ? 'testing' : 'next',
      notTestedBecause: isWorking ? null : 'The tester stopped before this test path.', video: null, steps: [], dots: [],
    })
  }
  const first = paths.findIndex((p) => p.steps.some((s) => s.mismatches.length))
  const open = first === -1 ? { path: 0, at: 0 } : { path: first, at: paths[first].steps.find((s) => s.mismatches.length)!.at ?? 0 }
  const sentence = isWorking && toCome.length ? describeProgress(report.paths, walking, paths.length) : describeReport(report.paths, toCome.length)
  return { sentence, paths, open }
}
