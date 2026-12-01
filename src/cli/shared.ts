import { join, resolve } from 'node:path'
import pc from 'picocolors'
import { isReactProject } from '../detect/frameworks.js'
import { type IndexOptions, type RepoIndex, buildIndex } from '../index/build.js'

export interface IndexFlags {
  exclude?: string[]
  cacheDir?: string
  /** Commander sets this to false for --no-cache. */
  cache?: boolean
}

export function indexOptions(flags: IndexFlags): IndexOptions {
  return {
    useCache: flags.cache !== false,
    ...(flags.exclude !== undefined ? { exclude: flags.exclude } : {}),
    ...(flags.cacheDir !== undefined ? { cacheDir: flags.cacheDir } : {}),
  }
}

export function reuseDir(root: string, flags: IndexFlags): string {
  return flags.cacheDir !== undefined ? resolve(flags.cacheDir) : join(resolve(root), '.reuse-lens')
}

/** Builds the index and prints the warnings every command should show. */
export async function loadIndex(path: string, flags: IndexFlags): Promise<RepoIndex> {
  const index = await buildIndex(path, indexOptions(flags))
  if (!isReactProject(index.frameworks)) {
    console.error(
      pc.yellow(
        'No React or Next.js dependency found in any package.json. reuse is built for React projects, so most findings will be empty.',
      ),
    )
  }
  for (const d of index.diagnostics) {
    if (d.level === 'info') continue
    console.error(pc.yellow(`warning: ${d.file !== undefined ? `${d.file}: ` : ''}${d.message}`))
  }
  return index
}

export const n = (value: number): string => value.toLocaleString('en-US')

export const plural = (count: number, one: string, many = `${one}s`): string =>
  `${n(count)} ${count === 1 ? one : many}`
