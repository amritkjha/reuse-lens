import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const run = promisify(execFile)

/** Enough for `git show` of any source file the index accepts (1 MB) with room to spare. */
const MAX_BUFFER = 16 * 1024 * 1024

export class GitError extends Error {}

/**
 * Runs git in `cwd`. Paths in and out are relative to `cwd`, not to the top
 * of the work tree, so a project inside a larger repository works as is.
 */
async function git(cwd: string, args: string[]): Promise<string> {
  try {
    const { stdout } = await run('git', args, { cwd, maxBuffer: MAX_BUFFER, encoding: 'utf8' })
    return stdout
  } catch (error) {
    const e = error as NodeJS.ErrnoException & { stderr?: string }
    if (e.code === 'ENOENT') throw new GitError('git is not installed or not on PATH')
    const detail = (e.stderr ?? e.message).trim().split('\n')[0] ?? ''
    throw new GitError(`git ${args[0]} failed: ${detail}`)
  }
}

async function succeeds(cwd: string, args: string[]): Promise<boolean> {
  try {
    await git(cwd, args)
    return true
  } catch {
    return false
  }
}

export async function isGitRepo(cwd: string): Promise<boolean> {
  return succeeds(cwd, ['rev-parse', '--is-inside-work-tree'])
}

export async function hasCommit(cwd: string, ref = 'HEAD'): Promise<boolean> {
  return succeeds(cwd, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`])
}

export async function mergeBase(cwd: string, ref: string): Promise<string> {
  if (!(await hasCommit(cwd, ref))) throw new GitError(`unknown git ref: ${ref}`)
  return (await git(cwd, ['merge-base', ref, 'HEAD'])).trim()
}

/** A file changed since the base, with the path it had there (differs after a rename). */
export interface ChangedFile {
  path: string
  /** Path at the base; undefined when the file is new. */
  basePath?: string
}

/**
 * Parses `git diff --name-status -z` output: a status field, then one path,
 * or two (old, new) for renames and copies.
 */
export function parseNameStatus(output: string): ChangedFile[] {
  const fields = output.split('\0').filter((f) => f !== '')
  const files: ChangedFile[] = []
  for (let i = 0; i < fields.length; ) {
    const status = fields[i]!
    i += 1
    if (status.startsWith('R') || status.startsWith('C')) {
      const from = fields[i]!
      const to = fields[i + 1]!
      i += 2
      files.push(status.startsWith('R') ? { path: to, basePath: from } : { path: to })
    } else {
      const path = fields[i]!
      i += 1
      if (status === 'D') continue
      files.push(status === 'A' ? { path } : { path, basePath: path })
    }
  }
  return files
}

export type ChangeSource =
  | { kind: 'working' } // uncommitted changes, staged or not, plus untracked files
  | { kind: 'staged' }
  | { kind: 'base'; ref: string } // everything since the merge base with ref, committed or not

export interface ChangeSet {
  /** The commit files are compared against; undefined when there is none (no commits yet). */
  baseCommit?: string
  files: ChangedFile[]
}

/** Files added, modified or renamed for the given source, relative to `cwd`. */
export async function changedFiles(cwd: string, source: ChangeSource): Promise<ChangeSet> {
  const base =
    source.kind === 'base'
      ? await mergeBase(cwd, source.ref)
      : (await hasCommit(cwd))
        ? 'HEAD'
        : undefined
  const diffArgs = ['diff', '--name-status', '-z', '-M', '--relative', '--diff-filter=ACMR']

  let files: ChangedFile[]
  if (base === undefined) {
    // No commits yet: everything staged (or, for working changes, everything present) is new.
    const listed =
      source.kind === 'staged'
        ? await git(cwd, ['diff', '--cached', '--name-only', '-z', '--relative'])
        : await git(cwd, ['ls-files', '-z', '--cached', '--others', '--exclude-standard'])
    files = listed
      .split('\0')
      .filter((f) => f !== '')
      .map((path) => ({ path }))
  } else {
    const args = source.kind === 'staged' ? [...diffArgs, '--cached', base] : [...diffArgs, base]
    files = parseNameStatus(await git(cwd, args))
    if (source.kind !== 'staged') {
      const untracked = await git(cwd, ['ls-files', '-z', '--others', '--exclude-standard'])
      for (const path of untracked.split('\0')) if (path !== '') files.push({ path })
    }
  }
  const unique = new Map(files.map((f) => [f.path, f]))
  return {
    ...(base !== undefined ? { baseCommit: base } : {}),
    files: [...unique.values()].sort((a, b) => a.path.localeCompare(b.path)),
  }
}

/** Content of `path` (relative to `cwd`) at `commit`, or undefined if it did not exist. */
export async function showFile(
  cwd: string,
  commit: string,
  path: string,
): Promise<string | undefined> {
  try {
    return await git(cwd, ['show', `${commit}:./${path}`])
  } catch {
    return undefined
  }
}
