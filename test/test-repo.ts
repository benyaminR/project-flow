// The one test seam: the real `project-flow` CLI run as a subprocess against a temp git repo,
// with HOME pointed at a temp folder so the run home is isolated.
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync, readFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { NAMES } from '../src/names.ts'
import type { RecordedSession, FakeScript } from './fake-claude.ts'

const CLI = join(dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'project-flow.js')
const FAKE_CLAUDE = join(dirname(fileURLToPath(import.meta.url)), 'fake-claude.ts')
const HELPER = join(dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'project-flow-helper.js')

export interface CliResult { code: number | null, stdout: string, stderr: string }

/** A CLI process still running, for tests that signal or stop it. */
export interface LiveCli { child: ChildProcess, done: Promise<CliResult>, stdout: () => string }

/** Polls until `check` returns true; waits on the condition, never on a fixed time. */
export async function waitFor(what: string, check: () => boolean, timeoutMs = 30_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`)
    await new Promise((r) => setTimeout(r, 50))
  }
}

/** Whether a process (or, with a negative pid, a process group) is alive. */
export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/** The helper as the app runs it: one JSON message per line each way, over its stdin and stdout. */
export interface LiveHelper {
  child: ChildProcess
  /** Sends one message, as the app would. */
  send(message: unknown): void
  /** Every message the helper sent so far, in order. */
  messages(): Record<string, unknown>[]
  /** The newest message so far that `check` accepts; waits for one that does. */
  waitForMessage(what: string, check: (m: Record<string, unknown>) => boolean): Promise<Record<string, unknown>>
  /** Resolves with the exit code once the helper has ended. */
  exited: Promise<number | null>
  stderr(): string
}

export class TestRepo {
  readonly dir: string
  readonly home: string
  /** Where the fake `claude` reads its script and records its sessions. */
  readonly claudeDir: string

  /** `home` shares another test repo's HOME, and so its run homes. */
  constructor({ home }: { home?: string } = {}) {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'pf-test-')))
    this.dir = join(root, 'repo')
    this.home = home ?? join(root, 'home')
    this.claudeDir = join(root, 'claude')
    mkdirSync(this.dir)
    mkdirSync(this.home, { recursive: true })
    mkdirSync(join(this.claudeDir, 'bin'), { recursive: true })
    const fake = join(this.claudeDir, 'bin', 'claude')
    writeFileSync(fake, `#!/bin/sh\nexec node --no-warnings=ExperimentalWarning '${FAKE_CLAUDE}' "$@"\n`)
    chmodSync(fake, 0o755)
    this.writeLoginShell(fake)
    this.git('init', '-q', '-b', 'main')
    this.git('config', 'user.name', 'Test')
    this.git('config', 'user.email', 'test@example.com')
    this.write('README.md', '# test repo\n')
    this.git('add', '-A')
    this.git('commit', '-q', '-m', 'initial')
  }

  get name(): string { return basename(this.dir) }

  /**
   * A stand-in for the developer's login shell, which the helper asks for its environment: it reads
   * `shellrc` as a login shell reads its rc files, then runs the command it was given. Its PATH has
   * only the tools in `tools` (node, git, the fake claude and a fake gh) and the system folders.
   */
  private writeLoginShell(fakeClaude: string): void {
    const tools = join(this.claudeDir, 'tools')
    mkdirSync(tools)
    symlinkSync(process.execPath, join(tools, 'node'))
    symlinkSync(spawnSync('/bin/sh', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim(), join(tools, 'git'))
    symlinkSync(fakeClaude, join(tools, 'claude'))
    this.writeFakeGh()
    symlinkSync(join(this.claudeDir, 'bin', 'gh'), join(tools, 'gh'))
    this.writeShellRc('')
    const shell = join(this.claudeDir, 'login-shell')
    writeFileSync(shell, `#!/bin/sh\n. '${join(this.claudeDir, 'shellrc')}'\nexec /bin/sh -c "$2"\n`)
    chmodSync(shell, 0o755)
  }

  /**
   * A fake `gh`, first on PATH for the CLI and in the login shell: it keeps one pull request's
   * description in `pr-body.md`, which `pr view --json body` prints and `pr edit --body-file -` replaces;
   * `pr view --json url` prints the pull request's address, `--version` says 2.108.0 or what `gh-version` holds,
   * and logs every call to `gh-calls.log`. Everything but `auth status` fails while GitHub is cut off.
   */
  private writeFakeGh(): void {
    const d = this.claudeDir
    const gh = join(d, 'bin', 'gh')
    writeFileSync(gh, `#!/bin/sh
echo "$*" >> '${join(d, 'gh-calls.log')}'
if [ "$1" = "--version" ]; then
  echo "gh version $(cat '${join(d, 'gh-version')}' 2>/dev/null || echo 2.108.0) (2026-12-16)"; echo 'https://github.com/cli/cli/releases/latest'; exit 0
fi
if [ "$1 $2" = "auth status" ]; then
  if [ -f '${join(d, 'gh-logged-out')}' ]; then echo 'You are not logged into any GitHub hosts.' >&2; exit 1; fi
  exit 0
fi
if [ -f '${join(d, 'gh-cut-off')}' ]; then echo 'error connecting to api.github.com' >&2; exit 1; fi
if [ "$1 $2" = "pr view" ]; then
  case "$*" in *"--json url"*) echo 'https://github.com/example/project/pull/7'; exit 0 ;; esac
  case "$*" in *"--json headRefName,state"*) printf '{"headRefName":"%s","state":"%s"}\n' "$(cat '${join(d, 'pr-head')}' 2>/dev/null || echo someone/else)" "$(cat '${join(d, 'pr-state')}' 2>/dev/null || echo OPEN)"; exit 0 ;; esac
  case "$*" in *"--json state"*) if [ -f '${join(d, 'pr-state')}' ]; then cat '${join(d, 'pr-state')}'; else echo OPEN; fi; exit 0 ;; esac
  if [ -f '${join(d, 'pr-body.md')}' ]; then cat '${join(d, 'pr-body.md')}'; echo; exit 0; fi
  echo "no pull requests found for branch $3" >&2; exit 1
fi
if [ "$1 $2" = "pr edit" ]; then cat > '${join(d, 'pr-body.md')}'; exit 0; fi
if [ "$1 $2" = "repo view" ]; then
  if [ -f '${join(d, 'merge-methods.json')}' ]; then cat '${join(d, 'merge-methods.json')}'; else echo '{"mergeCommitAllowed":true,"squashMergeAllowed":true,"rebaseMergeAllowed":true}'; fi
  exit 0
fi
if [ "$1 $2" = "pr merge" ] && [ -f '${join(d, 'gh-merge-refused')}' ]; then cat '${join(d, 'gh-merge-refused')}' >&2; exit 1; fi
exit 0
`)
    chmodSync(gh, 0o755)
  }

  /**
   * Fake `xcrun` and `agent-device`, first on PATH: each logs its calls, one line each, to
   * `xcrun-calls.log` and `agent-device-calls.log`, the second with its state folder first. The
   * simulator has iOS 26.5 and 27.3, and the newest runtime of all is a watchOS one. The first lane's
   * simulator is `FAKE-UDID`, lane 2's `FAKE-UDID-2`, and so on. `record start`
   * writes the video and the second it started, to `record-started`; a tap fails while `taps-lost` is there.
   * A fake video command, `project-flow-video`, logs its calls to `video-calls.log` and writes the copy as
   * `copy of <original>`; it fails while `video-fails` is there.
   */
  fakeSimulator(): void {
    const d = this.claudeDir
    const runtimes = {
      runtimes: [
        { identifier: 'com.apple.CoreSimulator.SimRuntime.iOS-26-5', platform: 'iOS', version: '26.5', isAvailable: true, supportedDeviceTypes: [{ identifier: 'com.apple.CoreSimulator.SimDeviceType.iPhone-16', productFamily: 'iPhone' }] },
        { identifier: 'com.apple.CoreSimulator.SimRuntime.watchOS-28-0', platform: 'watchOS', version: '28.0', isAvailable: true, supportedDeviceTypes: [{ identifier: 'com.apple.CoreSimulator.SimDeviceType.Apple-Watch-11', productFamily: 'Apple Watch' }] },
        { identifier: 'com.apple.CoreSimulator.SimRuntime.iOS-27-3', platform: 'iOS', version: '27.3', isAvailable: true, supportedDeviceTypes: [
          { identifier: 'com.apple.CoreSimulator.SimDeviceType.iPad-Pro-13', productFamily: 'iPad' },
          { identifier: 'com.apple.CoreSimulator.SimDeviceType.iPhone-17', productFamily: 'iPhone' },
        ] },
      ],
    }
    writeFileSync(join(d, 'runtimes.json'), JSON.stringify(runtimes))
    const xcrun = join(d, 'bin', 'xcrun')
    writeFileSync(xcrun, `#!/bin/sh
echo "$*" >> '${join(d, 'xcrun-calls.log')}'
case "$1 $2 $3" in
  "simctl list runtimes") cat '${join(d, 'runtimes.json')}' ;;
  "simctl create "*) case "$3" in *" lane 1") echo FAKE-UDID ;; *) echo "FAKE-UDID-\${3##* }" ;; esac ;;
esac
exit 0
`)
    chmodSync(xcrun, 0o755)
    const agentDevice = join(d, 'bin', 'agent-device')
    writeFileSync(agentDevice, `#!/bin/sh
echo "$AGENT_DEVICE_STATE_DIR $*" >> '${join(d, 'agent-device-calls.log')}'
case "$1 $2" in
  "record start") echo video > "$3"; date +%s > '${join(d, 'record-started')}' ;;
  "press "*) if [ -f '${join(d, 'taps-lost')}' ]; then echo 'no usable touchscreen HID service' >&2; exit 1; fi ;;
esac
exit 0
`)
    chmodSync(agentDevice, 0o755)
    const video = join(d, 'bin', 'project-flow-video')
    writeFileSync(video, `#!/bin/sh
echo "$*" >> '${join(d, 'video-calls.log')}'
if [ -f '${join(d, 'video-fails')}' ]; then echo 'Cannot decode' >&2; exit 1; fi
echo "copy of $1" > "$2"
exit 0
`)
    chmodSync(video, 0o755)
  }

  /** Every call to the fake video command so far, one line of arguments each. */
  videoCalls(): string[] {
    const path = join(this.claudeDir, 'video-calls.log')
    return existsSync(path) ? readFileSync(path, 'utf8').split('\n').filter(Boolean) : []
  }

  /** Every call to the fake `xcrun` or `agent-device` so far, one line each. */
  simulatorCalls(tool: 'xcrun' | 'agent-device'): string[] {
    const path = join(this.claudeDir, `${tool}-calls.log`)
    return existsSync(path) ? readFileSync(path, 'utf8').split('\n').filter(Boolean) : []
  }

  /** The run branch has a pull request on the fake GitHub, with this description. */
  openPr(body: string): void {
    writeFileSync(join(this.claudeDir, 'pr-body.md'), body)
  }

  /** The pull request's description as the fake GitHub holds it now. */
  prBody(): string {
    return readFileSync(join(this.claudeDir, 'pr-body.md'), 'utf8')
  }

  /** Every call to the fake `gh` so far, one line of arguments each. */
  ghCalls(): string[] {
    const path = join(this.claudeDir, 'gh-calls.log')
    return existsSync(path) ? readFileSync(path, 'utf8').split('\n').filter(Boolean) : []
  }

  /** The pull request's state on the fake GitHub, as `pr view --json state` says it: OPEN, MERGED or CLOSED. */
  setPrState(state: string): void {
    writeFileSync(join(this.claudeDir, 'pr-state'), `${state}\n`)
  }

  /** The branch the fake GitHub's pull request was opened from. */
  setPrHead(branch: string): void {
    writeFileSync(join(this.claudeDir, 'pr-head'), branch)
  }

  /** The merge methods the fake GitHub allows for the repo. */
  allowMergeMethods(methods: { mergeCommitAllowed: boolean, squashMergeAllowed: boolean, rebaseMergeAllowed: boolean }): void {
    writeFileSync(join(this.claudeDir, 'merge-methods.json'), JSON.stringify(methods))
  }

  /** `gh pr merge` fails with `error`, or works again with null. */
  refuseGhMerge(error: string | null): void {
    const path = join(this.claudeDir, 'gh-merge-refused')
    if (error === null) rmSync(path, { force: true })
    else writeFileSync(path, error)
  }

  /** A local bare repo as `origin`, with `main` pushed to it. Returns its path. */
  addRemote(): string {
    const remote = join(dirname(this.dir), 'remote.git')
    spawnSync('git', ['init', '-q', '--bare', '-b', 'main', remote])
    this.git('remote', 'add', 'origin', remote)
    this.git('push', '-q', 'origin', 'main')
    return remote
  }

  /** Commits `content` to `path` on the remote's `branch`, as someone else pushing would. */
  pushToRemote(branch: string, path: string, content: string): void {
    const clone = mkdtempSync(join(tmpdir(), 'pf-clone-'))
    const git = (...args: string[]): void => {
      const r = spawnSync('git', args, { cwd: clone, encoding: 'utf8', env: { ...process.env, HOME: this.home, GIT_AUTHOR_NAME: 'Other', GIT_AUTHOR_EMAIL: 'o@example.com', GIT_COMMITTER_NAME: 'Other', GIT_COMMITTER_EMAIL: 'o@example.com' } })
      if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr}`)
    }
    git('clone', '-q', '-b', branch, join(dirname(this.dir), 'remote.git'), '.')
    mkdirSync(dirname(join(clone, path)), { recursive: true })
    writeFileSync(join(clone, path), content)
    git('add', '-A')
    git('commit', '-q', '-m', `${path} on ${branch}`)
    git('push', '-q', 'origin', branch)
    rmSync(clone, { recursive: true, force: true })
  }

  /** Runs git in the remote. */
  remoteGit(...args: string[]): string {
    const r = spawnSync('git', args, { cwd: join(dirname(this.dir), 'remote.git'), encoding: 'utf8' })
    if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr}`)
    return r.stdout.trim()
  }

  /** GitHub can't be reached, or can again. */
  cutOffGitHub(isCutOff: boolean): void {
    const path = join(this.claudeDir, 'gh-cut-off')
    if (isCutOff) writeFileSync(path, '')
    else rmSync(path, { force: true })
  }

  /** The login shell's rc file: `extra` runs after it set PATH, as the developer's own lines would. */
  writeShellRc(extra: string): void {
    writeFileSync(join(this.claudeDir, 'shellrc'), `export PATH='${join(this.claudeDir, 'tools')}:/usr/bin:/bin'\n${extra}\n`)
  }

  /** Takes a tool out of the login shell's PATH, as if it were not installed. */
  removeShellTool(name: string): void {
    rmSync(join(this.claudeDir, 'tools', name))
  }

  /** `gh --version` says this version. */
  setGhVersion(version: string): void {
    writeFileSync(join(this.claudeDir, 'gh-version'), version)
  }

  /** `gh auth status` in the login shell says that nobody is logged in. */
  logOutOfGh(): void {
    writeFileSync(join(this.claudeDir, 'gh-logged-out'), '')
  }

  write(path: string, content: string): void {
    const full = join(this.dir, path)
    mkdirSync(dirname(full), { recursive: true })
    writeFileSync(full, content)
  }

  read(path: string): string { return readFileSync(join(this.dir, path), 'utf8') }

  exists(path: string): boolean { return existsSync(join(this.dir, path)) }

  /** Scripts the fake `claude` for the sessions this test's runs start. */
  scriptClaude(script: FakeScript): void {
    writeFileSync(join(this.claudeDir, 'script.json'), JSON.stringify(script))
  }

  /** Every session the fake `claude` was asked to run, in order. */
  claudeSessions(): RecordedSession[] {
    const path = join(this.claudeDir, 'calls.jsonl')
    if (!existsSync(path)) return []
    return readFileSync(path, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line) as RecordedSession)
  }

  writeFlow(name: string, yaml: string): void {
    this.write(join(NAMES.flowsFolder, `${name}.yaml`), yaml)
  }

  git(...args: string[]): string {
    const r = spawnSync('git', args, { cwd: this.dir, encoding: 'utf8', env: { ...process.env, HOME: this.home } })
    if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr}`)
    return r.stdout.trim()
  }

  cli(...args: string[]): CliResult {
    return this.cliWithEnv({}, ...args)
  }

  /** Runs the CLI with extra environment, such as a time zone. */
  cliWithEnv(env: NodeJS.ProcessEnv, ...args: string[]): CliResult {
    const r = spawnSync(CLI, args, { cwd: this.dir, encoding: 'utf8', env: { ...this.cliEnv(), ...env }, timeout: 60_000 })
    return { code: r.status, stdout: r.stdout, stderr: r.stderr }
  }

  /** The CLI's env: an isolated HOME, and the fake `claude` first on PATH. */
  private cliEnv(): NodeJS.ProcessEnv {
    return {
      ...process.env,
      HOME: this.home,
      PATH: `${join(this.claudeDir, 'bin')}:${process.env.PATH}`,
      FAKE_CLAUDE_DIR: this.claudeDir,
    }
  }

  /** Runs the CLI with a pseudo-terminal as its stdout (through `script`), as a developer's terminal would. */
  cliOnTty(env: NodeJS.ProcessEnv, ...args: string[]): CliResult {
    const argv = process.platform === 'darwin'
      ? ['-q', '/dev/null', CLI, ...args]
      : ['-qec', [CLI, ...args].map((a) => `'${a}'`).join(' '), '/dev/null']
    const r = spawnSync('script', argv, {
      cwd: this.dir,
      encoding: 'utf8',
      env: { ...this.cliEnv(), ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 60_000,
    })
    return { code: r.status, stdout: r.stdout.replace(/\r\n/g, '\n'), stderr: r.stderr }
  }

  /** Spawns the CLI without waiting for it, so a test can signal it mid-run. */
  spawnCli(...args: string[]): LiveCli {
    const child = spawn(CLI, args, { cwd: this.dir, env: this.cliEnv() })
    let stdout = ''
    let stderr = ''
    child.stdout!.setEncoding('utf8').on('data', (d: string) => { stdout += d })
    child.stderr!.setEncoding('utf8').on('data', (d: string) => { stderr += d })
    const done = new Promise<CliResult>((resolve) => child.on('close', (code) => resolve({ code, stdout, stderr })))
    return { child, done, stdout: () => stdout }
  }

  /** Starts the helper with this repo's HOME and PATH, as the app would, and extra environment such as a time zone. */
  spawnHelper(env: NodeJS.ProcessEnv = {}): LiveHelper {
    const child = spawn(process.execPath, ['--no-warnings', HELPER], { cwd: this.home, env: { ...this.cliEnv(), SHELL: join(this.claudeDir, 'login-shell'), ...env } })
    const received: Record<string, unknown>[] = []
    let buffered = ''
    let stderr = ''
    child.stdout!.setEncoding('utf8').on('data', (d: string) => {
      buffered += d
      const lines = buffered.split('\n')
      buffered = lines.pop()!
      for (const line of lines) if (line) received.push(JSON.parse(line) as Record<string, unknown>)
    })
    child.stderr!.setEncoding('utf8').on('data', (d: string) => { stderr += d })
    const exited = new Promise<number | null>((resolve) => child.on('close', (code) => resolve(code)))
    return {
      child,
      send: (message) => { child.stdin!.write(JSON.stringify(message) + '\n') },
      messages: () => received,
      async waitForMessage(what, check) {
        try {
          await waitFor(what, () => received.some(check))
        } catch (err) {
          // A helper left alive would keep the test process from ending.
          child.kill('SIGKILL')
          throw err
        }
        return received.findLast(check)!
      },
      exited,
      stderr: () => stderr,
    }
  }

  /**
   * The run home of this repo's run: the one under the home folder whose state names this repo, or,
   * before it exists, where it will be: under the repo's name and a hash of its git folder.
   */
  runHome(runId: string): string {
    const root = join(this.home, NAMES.homeFolder)
    for (const folder of existsSync(root) ? readdirSync(root) : []) {
      const statePath = join(root, folder, runId, 'state.json')
      if (existsSync(statePath) && JSON.parse(readFileSync(statePath, 'utf8')).repo === this.dir) return join(root, folder, runId)
    }
    return join(root, `${this.name}-${createHash('sha256').update(join(this.dir, '.git')).digest('hex').slice(0, 8)}`, runId)
  }

  runFile(runId: string, path: string): string {
    return readFileSync(join(this.runHome(runId), path), 'utf8')
  }

  runFileExists(runId: string, path: string): boolean {
    return existsSync(join(this.runHome(runId), path))
  }
}
