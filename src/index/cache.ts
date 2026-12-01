import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { EXTRACTOR_VERSION, type FileFacts } from '../extract/facts.js'
import type { Diagnostic } from '../types.js'

const CACHE_FORMAT = 1
const CACHE_FILE = 'cache.json'

interface CacheFile {
  format: number
  extractor: number
  entries: Record<string, FileFacts>
}

/**
 * Per-file facts keyed by content hash. Only entries used in the current run
 * are written back, so the cache never outgrows the repo.
 */
export class FactCache {
  readonly #dir: string
  readonly #previous: Map<string, FileFacts>
  readonly #current = new Map<string, FileFacts>()

  private constructor(dir: string, previous: Map<string, FileFacts>) {
    this.#dir = dir
    this.#previous = previous
  }

  /** An empty cache that is never read from disk. Saving still works. */
  static empty(dir: string): FactCache {
    return new FactCache(dir, new Map())
  }

  static async load(dir: string, diagnostics: Diagnostic[]): Promise<FactCache> {
    let text: string
    try {
      text = await readFile(join(dir, CACHE_FILE), 'utf8')
    } catch {
      return FactCache.empty(dir) // first run
    }
    try {
      const parsed = JSON.parse(text) as Partial<CacheFile>
      if (parsed.format !== CACHE_FORMAT || parsed.extractor !== EXTRACTOR_VERSION) {
        return FactCache.empty(dir) // written by another version: rebuild silently
      }
      return new FactCache(dir, new Map(Object.entries(parsed.entries ?? {})))
    } catch {
      diagnostics.push({
        level: 'warn',
        message: 'cache file is corrupt; rebuilding',
        file: CACHE_FILE,
      })
      return FactCache.empty(dir)
    }
  }

  get(hash: string): FileFacts | undefined {
    const facts = this.#current.get(hash) ?? this.#previous.get(hash)
    if (facts !== undefined) this.#current.set(hash, facts)
    return facts
  }

  set(hash: string, facts: FileFacts): void {
    this.#current.set(hash, facts)
  }

  async save(): Promise<void> {
    await ensureReuseDir(this.#dir)
    const entries = Object.fromEntries(
      [...this.#current.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
    )
    const file: CacheFile = { format: CACHE_FORMAT, extractor: EXTRACTOR_VERSION, entries }
    const target = join(this.#dir, CACHE_FILE)
    const temp = `${target}.${process.pid}.tmp`
    await writeFile(temp, JSON.stringify(file))
    await rename(temp, target) // atomic on the same filesystem: readers never see half a file
  }
}

/**
 * Creates the reuse directory with a `.gitignore` of `*`, which keeps it out
 * of version control without touching the repo's own .gitignore.
 */
export async function ensureReuseDir(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, '.gitignore'), '*\n')
}
