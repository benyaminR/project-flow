// What the scripts that write the pull request's description share: how a test path and its mismatches read.

/** What a mismatch is, by its kind, as the description says it. */
const KINDS = { 'does-not-work': '❌ Doesn\'t work', 'broken-on-the-way': '❌ Broken on the way', 'differs-from-design': '🎨 Looks different' }

/** Seconds into a video as m:ss. */
const clock = (seconds) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`

const endless = (text) => (text ?? '').trim().replace(/\.$/, '')
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`

/** Text as one line that can't break out of its list item. */
const oneLine = (text) => (text ?? '').replace(/\s+/g, ' ').trim()

/** One mismatch in two lines, what was expected and what was seen, with the gap it became. */
export function describeMismatch(mismatch, gapNumber, indent = '   ') {
  return [
    `${indent}- **${KINDS[mismatch.kind] ?? KINDS['does-not-work']}**${gapNumber === undefined ? '' : ` (gap ${gapNumber})`}`,
    `${indent}  - **Expected:** ${oneLine(mismatch.expected) || 'not said'}`,
    `${indent}  - **Seen:** ${oneLine(mismatch.seen) || 'not said'}`,
  ]
}

/** A test path's result in words: what kind of mismatch it has, not only that it has one. */
export function describeResult(path) {
  if (path.result === 'passed') return '✅ works'
  if (path.result === 'not-tested') return '⚪ not tested'
  const looks = (path.mismatches ?? []).filter((m) => m.kind === 'differs-from-design').length
  const broken = (path.mismatches ?? []).length - looks || (looks ? 0 : 1)
  return [
    ...broken ? [`❌ ${plural(broken, 'thing doesn\'t work', 'things don\'t work')}`] : [],
    ...looks ? [`🎨 ${plural(looks, 'difference from the design', 'differences from the design')}`] : [],
  ].join(', ')
}

/** Each step of a test path with its time in the video and its result, and under it each mismatch spelled out. */
export function describeSteps(path, findGapNumber = () => undefined) {
  return (path.steps ?? []).flatMap((step) => {
    const mismatches = (path.mismatches ?? []).filter((m) => Number(m.step) === step.step)
    const at = typeof step.video_at === 'number' ? `\`${clock(step.video_at)}\` ` : ''
    // A step can pass on a screen that doesn't look like its design: its result is not the mismatch's.
    const result = step.result === 'not-tested' ? `not tested, because ${endless(step.not_tested_because) || 'no reason given'}`
      : step.result === 'passed' || (mismatches.length && mismatches.every((m) => m.kind === 'differs-from-design')) ? 'works' : 'doesn\'t work'
    const retried = step.retried && step.result !== 'not-tested' ? ', on the second try' : ''
    return [`${step.step}. ${at}${step.do}: ${result}${retried}`, ...mismatches.flatMap((m) => describeMismatch(m, findGapNumber(path.id, step.step, m)))]
  })
}
