// The lock of a run's map: whoever changes the map on GitHub holds it from reading the map until its change
// is there, and whoever reads the tickets holds it while it reads. GitHub replaces an issue's body as a
// whole, so of two sessions that change it at once, one would overwrite the other.
//
// It is a kernel lock (flock) on `map.lock` in the run home. Nothing has to clean up after a holder that was
// killed: the lock is gone once the last process with the file open is. The holder's `gh` has it open too, so
// a change still on its way to GitHub when its script is killed keeps the lock until it has arrived.
import { execFileSync, spawnSync } from 'node:child_process'
import { openSync } from 'node:fs'
import { join } from 'node:path'

/** Less than the two minutes a session's command may take. */
const WAIT_SECONDS = 100

/** Waits for the lock of the run's map, held until this process ends. Returns a `gh` that keeps it too, given its arguments and what it reads from stdin. */
export function lockMap(runHome) {
  const file = openSync(join(runHome, 'map.lock'), 'a')
  const locked = spawnSync('/usr/bin/lockf', ['-s', '-t', String(WAIT_SECONDS), '3'], { stdio: ['ignore', 'ignore', 'pipe', file], encoding: 'utf8' })
  if (locked.status !== 0) {
    console.error(`the map was not locked: ${locked.error?.message ?? (locked.stderr.trim() || `another session has worked on it for ${WAIT_SECONDS} seconds. Try again`)}`)
    process.exit(1)
  }
  return (args, input) => {
    const out = execFileSync('gh', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, input: input ?? '', stdio: ['pipe', 'pipe', 'inherit', file] })
    return out.trim() ? JSON.parse(out) : null
  }
}
