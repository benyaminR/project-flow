// The tester's lanes: which lane walks which test path, and what keeps one lane apart from the others.
import { createServer } from 'node:net'
import { NAMES } from './names.ts'

/** What a lane's `backend`, `ready` and `seed` commands get, different in every lane, so that no two share anything. */
export const LANE_ENV = { port: `${NAMES.envPrefix}LANE_PORT`, database: `${NAMES.envPrefix}LANE_DATABASE`, folder: `${NAMES.envPrefix}LANE_FOLDER` }

/** Below the ports macOS hands out itself, and away from those that development servers like. */
const FIRST_LANE_PORT = 43_100

/** `count` free ports on this Mac. */
export async function pickLanePorts(count: number): Promise<number[]> {
  const ports: number[] = []
  for (let port = FIRST_LANE_PORT; ports.length < count; port++) {
    // A server on one address leaves the port free on the other.
    if (await isPortFree(port, '127.0.0.1') && await isPortFree(port, '::')) ports.push(port)
  }
  return ports
}

function isPortFree(port: number, host: string): Promise<boolean> {
  return new Promise((resolve) => {
    const server = createServer()
    server.once('error', (err: NodeJS.ErrnoException) => resolve(err.code !== 'EADDRINUSE' && err.code !== 'EACCES'))
    server.listen(port, host, () => server.close(() => resolve(true)))
  })
}

/**
 * The test paths, by their index, waiting for a lane. A free lane takes the next one; one that a lane
 * could not even begin goes back, for a lane that has not tried it. A path is given up, through
 * `onGivenUp`, only when no lane is left to take it, or when the app itself does not open. Of the `sharing`
 * paths, which all need the one thing the lanes share, only one is walked at a time.
 */
export class PathQueue {
  private waiting: number[]
  private readonly walking = new Set<number>()
  /** The lanes that work, or are still starting. */
  private readonly lanes: Set<number>
  /** Why the first of the lanes that are gone is gone. */
  private lost: { lane: number, reason: string } | undefined
  /** The lanes that could not begin a path, and why the last of them couldn't. */
  private readonly tried = new Map<number, { lanes: Set<number>, reason: string }>()
  private hasPassed = false
  private notOpened: string | undefined
  private wake: (() => void)[] = []
  private readonly sharing: Set<number>
  private readonly onGivenUp: (path: number, reason: string) => void

  constructor(paths: number[], lanes: number[], onGivenUp: (path: number, reason: string) => void, sharing: number[] = []) {
    this.waiting = [...paths]
    this.lanes = new Set(lanes)
    this.onGivenUp = onGivenUp
    this.sharing = new Set(sharing)
  }

  /** Whether no path is waiting or being walked. */
  get isDone(): boolean { return !this.waiting.length && !this.walking.size }

  isWalking(path: number): boolean { return this.walking.has(path) }

  /** The next path for `lane`; undefined when there is none left, or on `stop`. It waits while another lane may still hand one back. */
  async take(lane: number, stop: AbortSignal): Promise<number | undefined> {
    while (!stop.aborted && !this.isDone) {
      // Once a lane saw no app and no step has passed yet, the paths being walked show whether the app opens at all.
      const isShared = [...this.walking].some((path) => this.sharing.has(path))
      const next = this.isAppInDoubt ? undefined : this.waiting.find((path) => !this.tried.get(path)?.lanes.has(lane) && !(isShared && this.sharing.has(path)))
      if (next !== undefined) {
        this.waiting = this.waiting.filter((path) => path !== next)
        this.walking.add(next)
        return next
      }
      await new Promise<void>((resolve) => {
        this.wake.push(resolve)
        stop.addEventListener('abort', () => resolve(), { once: true })
      })
    }
    return undefined
  }

  /** `lane` could not begin `path`: it is another lane's now. */
  handBack(path: number, lane: number, reason: string): void {
    this.walking.delete(path)
    this.tried.set(path, { lanes: new Set([...this.tried.get(path)?.lanes ?? [], lane]), reason })
    this.waiting = [...this.waiting, path].sort((a, b) => a - b)
    this.update()
  }

  /** `path` was walked: whether a step of it passed, and what was seen instead of the app if it didn't open. */
  finish(path: number, { hasPassed, notOpened }: { hasPassed: boolean, notOpened?: string }): void {
    this.walking.delete(path)
    this.hasPassed ||= hasPassed
    this.notOpened ??= notOpened
    this.update()
  }

  /** `lane` never became ready; it takes no path. */
  dropLane(lane: number, reason: string): void {
    this.lanes.delete(lane)
    if (this.lost === undefined || lane < this.lost.lane) this.lost = { lane, reason }
    this.update()
  }

  private get isAppInDoubt(): boolean { return this.notOpened !== undefined && !this.hasPassed }

  /** Gives up the paths that no lane can take any more, and wakes the lanes that wait. */
  private update(): void {
    // An app that doesn't open fails every test path the same way: the rest are not walked. Once a step
    // has passed the app does open, so what that session saw is about its own path.
    const giveUpReason = (path: number): string | undefined => {
      if (this.isAppInDoubt && !this.walking.size) return `the app does not open: ${this.notOpened}`
      const tried = this.tried.get(path)
      return [...this.lanes].every((lane) => tried?.lanes.has(lane)) ? tried?.reason ?? this.lost?.reason : undefined
    }
    const givenUp = this.waiting.flatMap((path) => {
      const reason = giveUpReason(path)
      return reason === undefined ? [] : [{ path, reason }]
    })
    this.waiting = this.waiting.filter((path) => !givenUp.some((g) => g.path === path))
    for (const { path, reason } of givenUp) this.onGivenUp(path, reason)
    const waking = this.wake
    this.wake = []
    for (const resolve of waking) resolve()
  }
}
