// The one test seam: the real `project-flow` CLI run as a subprocess against a temp git repo,
// with HOME pointed at a temp folder so the run home is isolated.
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync, readFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { NAMES } from '../src/names.ts'

const CLI = join(dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'project-flow.js')

export interface CliResult { code: number | null, stdout: string, stderr: string }

export class TestRepo {
  readonly dir: string
  readonly home: string

  constructor() {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'pf-test-')))
    this.dir = join(root, 'repo')
    this.home = join(root, 'home')
    mkdirSync(this.dir)
    mkdirSync(this.home)
    this.git('init', '-q', '-b', 'main')
    this.git('config', 'user.name', 'Test')
    this.git('config', 'user.email', 'test@example.com')
    this.write('README.md', '# test repo\n')
    this.git('add', '-A')
    this.git('commit', '-q', '-m', 'initial')
  }

  get name(): string { return basename(this.dir) }

  write(path: string, content: string): void {
    const full = join(this.dir, path)
    mkdirSync(dirname(full), { recursive: true })
    writeFileSync(full, content)
  }

  read(path: string): string { return readFileSync(join(this.dir, path), 'utf8') }

  exists(path: string): boolean { return existsSync(join(this.dir, path)) }

  writeFlow(name: string, yaml: string): void {
    this.write(join(NAMES.flowsDir, `${name}.yaml`), yaml)
  }

  git(...args: string[]): string {
    const r = spawnSync('git', args, { cwd: this.dir, encoding: 'utf8', env: { ...process.env, HOME: this.home } })
    if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr}`)
    return r.stdout.trim()
  }

  cli(...args: string[]): CliResult {
    const r = spawnSync(CLI, args, {
      cwd: this.dir,
      encoding: 'utf8',
      env: { ...process.env, HOME: this.home },
      timeout: 60_000,
    })
    return { code: r.status, stdout: r.stdout, stderr: r.stderr }
  }

  runHome(runId: string): string {
    return join(this.home, NAMES.runHome, this.name, runId)
  }

  runFile(runId: string, path: string): string {
    return readFileSync(join(this.runHome(runId), path), 'utf8')
  }

  runFileExists(runId: string, path: string): boolean {
    return existsSync(join(this.runHome(runId), path))
  }
}
