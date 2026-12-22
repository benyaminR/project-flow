// How a run of the guided flow plans, from what it started from and what the user chose: in plain
// grilling, or on a map. A spec issue is planned by the plan itself, and a map goes on where it is.
// Usage: FROM=<read_start's from> CHOICE=<choose_planning's output> GRILL=<grill's output> node planning.mjs <way>
// <way> is `grilling` (the grilling session runs), `map` (planning goes on a map), or `chart` (on a map
// the run charts itself). Prints true or false.
const way = process.argv[2]
if (!['grilling', 'map', 'chart'].includes(way)) {
  console.error('usage: FROM=<from> CHOICE=<answer> GRILL=<output> node planning.mjs grilling|map|chart')
  process.exit(2)
}

const from = process.env.FROM ?? ''
/** The button the user chose, as the ask node's output has it: [{ title, answer }]. */
function readChoice() {
  try {
    const [first] = JSON.parse(process.env.CHOICE ?? '')
    return first?.answer ?? null
  } catch {
    return null
  }
}

const isNew = from !== 'spec' && from !== 'map'
const isMapChosen = readChoice() === 'On a map'
// The grilling session that suggested a map, and was told yes, says so on its first line.
const isMapSuggested = (process.env.GRILL ?? '').trim().split('\n')[0].trim() === 'On a map'
const isOnMap = from === 'map' || (isNew && (isMapChosen || isMapSuggested))
const answers = { grilling: isNew && !isMapChosen, map: isOnMap, chart: isOnMap && from !== 'map' }
console.log(String(answers[way]))
