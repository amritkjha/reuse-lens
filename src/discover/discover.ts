import type { Dirent } from 'node:fs'
import { readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import ignoreFactory, { type Ignore } from 'ignore'
import type { Diagnostic } from '../types.js'
import { type WorkspaceInfo, detectWorkspaces } from './workspaces.js'

/** Directories that are never source, regardless of .gitignore. */
const BUILT_IN_IGNORES = [
  '.git/',
  'node_modules/',
  'dist/',
  'build/',
  'out/',
  'coverage/',
  '.next/',
  '.turbo/',
  '.vercel/',
  '.cache/',
  'storybook-static/',
  '.reuse-lens/',
  '.DS_Store',
]

export const SOURCE_EXTENSIONS = ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs']

const CONFIG_FILE = /(^|\/)(package\.json|pnpm-workspace\.yaml|(tsconfig|jsconfig)[^/]*\.json)$/

/** JS and TS source, excluding minified bundles that slipped past ignore rules. */
export function isSourceFile(path: string): boolean {
  if (/\.min\.[cm]?js$/.test(path)) return false
  return SOURCE_EXTENSIONS.some((ext) => path.endsWith(ext))
}

/** Files read for detection and resolution: manifests and compiler configs. */
export function isConfigFile(path: string): boolean {
  return CONFIG_FILE.test(path)
}

export interface DiscoverResult {
  /** Repo-relative source paths, sorted. */
  sourceFiles: string[]
  /** Repo-relative manifest and tsconfig paths, sorted. */
  configFiles: string[]
  /** Repo root plus every detected workspace package. Root has path ''. */
  workspaces: WorkspaceInfo[]
  diagnostics: Diagnostic[]
}

interface IgnoreScope {
  base: string
  ig: Ignore
}

/**
 * Walks the repository and lists the files the tool cares about. Reads nothing
 * but directory entries and .gitignore files; hashing and parsing happen in
 * the index step, so a warm run never reads a file twice.
 *
 * Lifted from repo-atlas (pipeline/discover.ts): keeps the nested .gitignore
 * handling, drops per-file stat, hashing, language table and line counts.
 */
export async function discover(root: string, exclude: string[] = []): Promise<DiscoverResult> {
  const sourceFiles: string[] = []
  const configFiles: string[] = []
  const diagnostics: Diagnostic[] = []

  const rootScope: IgnoreScope = {
    base: '',
    ig: ignoreFactory().add(BUILT_IN_IGNORES).add(exclude),
  }
  await walk(
    root,
    '',
    [rootScope],
    (path) => {
      if (isSourceFile(path)) sourceFiles.push(path)
      else if (isConfigFile(path)) configFiles.push(path)
    },
    diagnostics,
  )

  sourceFiles.sort()
  configFiles.sort()
  const workspaces = await detectWorkspaces(
    root,
    new Set([...sourceFiles, ...configFiles]),
    diagnostics,
  )
  return { sourceFiles, configFiles, workspaces, diagnostics }
}

async function walk(
  root: string,
  rel: string,
  scopes: IgnoreScope[],
  onFile: (path: string) => void,
  diagnostics: Diagnostic[],
): Promise<void> {
  const abs = rel === '' ? root : join(root, rel)
  let entries: Dirent[]
  try {
    entries = await readdir(abs, { withFileTypes: true })
  } catch (error) {
    diagnostics.push({
      level: 'warn',
      message: `cannot read directory: ${String(error)}`,
      file: rel,
    })
    return
  }

  // Nested .gitignore files scope to their own directory.
  const nextScopes = [...scopes]
  if (entries.some((e) => e.isFile() && e.name === '.gitignore')) {
    try {
      const content = await readFile(join(abs, '.gitignore'), 'utf8')
      nextScopes.push({ base: rel === '' ? '' : `${rel}/`, ig: ignoreFactory().add(content) })
    } catch {
      // unreadable .gitignore: proceed without it
    }
  }

  const subdirs: string[] = []
  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue
    const entryRel = rel === '' ? entry.name : `${rel}/${entry.name}`
    if (isIgnored(entryRel, entry.isDirectory(), nextScopes)) continue
    if (entry.isDirectory()) subdirs.push(entryRel)
    else if (entry.isFile()) onFile(entryRel)
  }
  // Sibling directories are independent; walking them concurrently overlaps the I/O.
  await Promise.all(subdirs.map((dir) => walk(root, dir, nextScopes, onFile, diagnostics)))
}

function isIgnored(rel: string, isDir: boolean, scopes: IgnoreScope[]): boolean {
  for (const { base, ig } of scopes) {
    if (base !== '' && !rel.startsWith(base)) continue
    const scoped = rel.slice(base.length)
    if (ig.ignores(isDir ? `${scoped}/` : scoped)) return true
  }
  return false
}
