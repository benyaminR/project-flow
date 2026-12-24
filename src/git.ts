// Workspace (git): the run worktree, the run branch and orchestrator commits.
// The user's working copy is never touched.
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'

export function runGit(cwd: string, ...args: string[]): string {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8' })
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr.trim()}`)
  return r.stdout.trim()
}

export function readRepoRoot(cwd: string): string {
  return runGit(cwd, 'rev-parse', '--show-toplevel')
}

/** The repo's name, the same from its main checkout and from any linked worktree. */
export function readRepoName(repo: string): string {
  const commonDir = readCommonDir(repo)
  return basename(commonDir) === '.git' ? basename(dirname(commonDir)) : basename(commonDir, '.git')
}

/**
 * The repo's key: its name and a hash of its full path, the same from its main checkout and from
 * any linked worktree, so two repos with the same folder name in different places stay apart.
 */
export function readRepoKey(repo: string): string {
  return `${readRepoName(repo)}-${createHash('sha256').update(readCommonDir(repo)).digest('hex').slice(0, 8)}`
}

function readCommonDir(repo: string): string {
  return runGit(repo, 'rev-parse', '--path-format=absolute', '--git-common-dir')
}

export function addRunWorktree(repo: string, worktree: string, branch: string, base: string): void {
  runGit(repo, 'worktree', 'add', '-q', '-b', branch, worktree, base)
}

/** An item's worktree on its own item branch, started from `startSha`. */
export function addItemWorktree(repo: string, worktree: string, branch: string, startSha: string): void {
  runGit(repo, 'worktree', 'add', '-q', '-b', branch, worktree, startSha)
}

/** Removes the worktree and item branch of an item that is done. */
export function removeItemWorktreeAndBranch(repo: string, worktree: string, branch: string): void {
  runGit(repo, 'worktree', 'remove', '--force', worktree)
  runGit(repo, 'branch', '-D', '-q', branch)
}

/** Commits everything the node left behind, if anything. Returns the new sha, or null. */
export function commitIfChanged(worktree: string, message: string): string | null {
  // A merge in progress is the merge node's to conclude or abort, never a node's commit.
  if (isMergeInProgress(worktree)) return null
  runGit(worktree, 'add', '-A')
  if (runGit(worktree, 'status', '--porcelain') === '') return null
  runGit(worktree, 'commit', '-q', '-m', message)
  return runGit(worktree, 'rev-parse', 'HEAD')
}

function hasRef(repo: string, ref: string): boolean {
  return spawnSync('git', ['rev-parse', '--verify', '-q', `${ref}^{commit}`], { cwd: repo }).status === 0
}

export function hasBranch(repo: string, branch: string): boolean {
  return hasRef(repo, `refs/heads/${branch}`)
}

/** The repo's default branch: origin's HEAD if known, else `main` or `master`, else HEAD. */
export function readDefaultBranch(repo: string): string {
  const r = spawnSync('git', ['symbolic-ref', '-q', '--short', 'refs/remotes/origin/HEAD'], { cwd: repo, encoding: 'utf8' })
  if (r.status === 0 && r.stdout.trim()) return r.stdout.trim().replace(/^origin\//, '')
  for (const name of ['main', 'master']) if (hasRef(repo, `refs/heads/${name}`)) return name
  return 'HEAD'
}

/** The branch checked out in `repo`, also before its first commit, or null when none is. */
export function readCurrentBranch(repo: string): string | null {
  const r = spawnSync('git', ['symbolic-ref', '-q', '--short', 'HEAD'], { cwd: repo, encoding: 'utf8' })
  return r.status === 0 ? r.stdout.trim() : null
}

function isMergeInProgress(worktree: string): boolean {
  return spawnSync('git', ['rev-parse', '-q', '--verify', 'MERGE_HEAD'], { cwd: worktree }).status === 0
}

/**
 * Merges `branch` into the branch checked out in `worktree`. On a conflict the merge is left in
 * progress, for its on_failure handlers to resolve, and the conflicting files are returned.
 */
export function mergeBranch(worktree: string, branch: string, message: string): { ok: true, sha: string } | { ok: false, conflicts: string[], output: string } {
  const r = spawnSync('git', ['merge', '--no-ff', '-m', message, branch], { cwd: worktree, encoding: 'utf8' })
  if (r.status === 0) return { ok: true, sha: runGit(worktree, 'rev-parse', 'HEAD') }
  const output = `${r.stdout}${r.stderr}`.trim()
  if (!isMergeInProgress(worktree)) throw new Error(`git merge ${branch}: ${output}`)
  return { ok: false, conflicts: runGit(worktree, 'diff', '--name-only', '--diff-filter=U').split('\n').filter(Boolean), output }
}

const CONFLICT_MARKER = /^(<{7}|>{7})( |$)|^={7}$/m

/**
 * Concludes a merge left in progress if none of `files` still holds a conflict marker: commits it
 * and returns the merge commit. Otherwise aborts it, leaving the branch as it was, and returns why.
 * A merge something else already ended is undone too: the branch goes back to `preSha`.
 */
export function concludeMerge(worktree: string, files: string[], message: string, preSha: string): { ok: true, sha: string } | { ok: false, reason: string } {
  if (!isMergeInProgress(worktree)) {
    runGit(worktree, 'reset', '-q', '--hard', preSha)
    return { ok: false, reason: 'the merge is no longer in progress' }
  }
  const marked = files.filter((f) => existsSync(join(worktree, f)) && CONFLICT_MARKER.test(readFileSync(join(worktree, f), 'utf8')))
  if (marked.length) {
    runGit(worktree, 'merge', '--abort')
    return { ok: false, reason: `conflict markers left in ${marked.join(', ')}` }
  }
  runGit(worktree, 'add', '-A')
  runGit(worktree, 'commit', '-q', '--no-edit', '-m', message)
  return { ok: true, sha: runGit(worktree, 'rev-parse', 'HEAD') }
}

/** Undoes a merge caught halfway (`git merge --abort`), so the branch is left clean. Returns whether there was one. */
export function abortMergeInProgress(worktree: string): boolean {
  if (!isMergeInProgress(worktree)) return false
  runGit(worktree, 'merge', '--abort')
  return true
}

/**
 * Every file changed in `worktree` since `sha`: committed, uncommitted and untracked. A moved
 * file counts at both its old and its new path.
 */
export function readChangedFiles(worktree: string, sha: string): string[] {
  const tracked = runGit(worktree, 'diff', '--name-only', '--no-renames', sha)
  const untracked = runGit(worktree, 'ls-files', '--others', '--exclude-standard')
  return [...new Set([...tracked.split('\n'), ...untracked.split('\n')].filter(Boolean))]
}
