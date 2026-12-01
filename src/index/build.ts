import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { type Framework, detectFrameworks } from '../detect/frameworks.js'
import { readManifests } from '../detect/manifests.js'
import { radixUiDirs, vendoredUiDirs } from '../detect/ui-library.js'
import { discover } from '../discover/discover.js'
import { generatedReason } from '../discover/generated.js'
import { type WorkspaceInfo, workspaceFor } from '../discover/workspaces.js'
import { type FileFacts, extractFacts } from '../extract/facts.js'
import { type WorkspacePackage, createResolver } from '../resolve/resolver.js'
import { readTsconfigs } from '../resolve/tsconfig.js'
import type { Diagnostic } from '../types.js'
import { mapLimit } from '../util/concurrency.js'
import { FactCache } from './cache.js'

/** Larger source files are almost always generated or bundled; they are skipped. */
export const MAX_SOURCE_BYTES = 1_000_000

const READ_CONCURRENCY = 64

export interface IndexOptions {
  /** Extra ignore patterns (gitignore syntax). */
  exclude?: string[]
  /** Where the fact cache lives. Defaults to `<root>/.reuse-lens`. */
  cacheDir?: string
  /** Set false to ignore and not write the cache. */
  useCache?: boolean
}

export interface IndexedFile {
  path: string
  hash: string
  size: number
  workspace: string
  facts: FileFacts
}

export type ResolvedReexport =
  | { target: string; star: true }
  | { target: string; local: string; exported: string }

export interface ImportStats {
  total: number
  inRepo: number
  packages: number
  assets: number
  unresolved: number
}

export interface IndexStats {
  sourceFiles: number
  /** Files whose facts were extracted in this run. */
  parsed: number
  /** Files whose facts came from a previous run's cache. */
  fromCache: number
  /** Files whose content exactly matches another file already seen in this run. */
  identical: number
  /** Files not indexed: too large or unreadable. */
  skipped: number
  imports: ImportStats
}

export interface RepoIndex {
  root: string
  /** Indexed source files, sorted by path. */
  files: Map<string, IndexedFile>
  /** File -> repo files it imports, sorted. */
  imports: Map<string, string[]>
  /** File -> repo files that import or re-export from it, sorted. */
  importedBy: Map<string, string[]>
  /** Importer -> target file -> names it imports from that file ('default', '*', or named). */
  importNames: Map<string, Map<string, string[]>>
  /** Barrel file -> what it re-exports, resolved to target files. */
  reexports: Map<string, ResolvedReexport[]>
  workspaces: WorkspaceInfo[]
  frameworks: Framework[]
  /** Vendored UI library directories (shadcn's components/ui), from components.json. */
  vendoredDirs: string[]
  stats: IndexStats
  diagnostics: Diagnostic[]
}

/**
 * Builds the repo index: discover files, hash them, extract facts for files
 * whose hash is not cached, then resolve imports into an in-repo graph.
 * Deterministic: no clock, no network; output order is sorted.
 */
export async function buildIndex(rootPath: string, options: IndexOptions = {}): Promise<RepoIndex> {
  const root = resolve(rootPath)
  const useCache = options.useCache ?? true
  const cacheDir = options.cacheDir ?? join(root, '.reuse-lens')

  const discovered = await discover(root, options.exclude ?? [])
  const diagnostics = [...discovered.diagnostics]

  const manifests = await readManifests(root, discovered.configFiles, diagnostics)
  const frameworks = detectFrameworks(manifests)
  const tsconfigs = await readTsconfigs(root, discovered.configFiles, diagnostics)

  const cache = useCache ? await FactCache.load(cacheDir, diagnostics) : FactCache.empty(cacheDir)
  let parsed = 0
  let fromCache = 0
  let identical = 0
  const seen = new Set<string>()

  const results = await mapLimit(discovered.sourceFiles, READ_CONCURRENCY, async (path) => {
    let content: Buffer
    try {
      content = await readFile(join(root, path))
    } catch (error) {
      diagnostics.push({ level: 'warn', message: `cannot read file: ${String(error)}`, file: path })
      return undefined
    }
    if (content.length > MAX_SOURCE_BYTES) {
      diagnostics.push({
        level: 'info',
        message: 'skipped: larger than 1 MB, likely generated',
        file: path,
      })
      return undefined
    }
    const reason = generatedReason(path, content.toString('utf8'))
    if (reason !== undefined) {
      diagnostics.push({ level: 'info', message: `skipped: ${reason}`, file: path })
      return undefined
    }
    const hash = hashContent(path, content)
    // No await between lookup and set, so concurrent workers see a consistent `seen`.
    let facts = cache.get(hash)
    if (seen.has(hash)) {
      identical += 1
    } else if (facts === undefined) {
      facts = extractFacts(path, content.toString('utf8'))
      cache.set(hash, facts)
      parsed += 1
    } else {
      fromCache += 1
    }
    seen.add(hash)
    if (facts === undefined) throw new Error(`no facts for ${path}`) // unreachable
    const file: IndexedFile = {
      path,
      hash,
      size: content.length,
      workspace: workspaceFor(path, discovered.workspaces),
      facts,
    }
    return file
  })

  const files = new Map<string, IndexedFile>()
  for (const file of results) if (file !== undefined) files.set(file.path, file)

  if (useCache) {
    try {
      await cache.save()
    } catch (error) {
      diagnostics.push({ level: 'warn', message: `cannot write cache: ${String(error)}` })
    }
  }

  const workspacePackages: WorkspacePackage[] = []
  for (const ws of discovered.workspaces) {
    if (ws.path === '' || ws.packageName === undefined) continue
    const manifest = manifests.find((m) => m.dir === ws.path)
    workspacePackages.push({ name: ws.packageName, dir: ws.path, entries: manifest?.entries ?? [] })
  }
  const resolveImport = createResolver({
    files: new Set(files.keys()),
    tsconfigs,
    workspacePackages,
  })

  const stats: ImportStats = { total: 0, inRepo: 0, packages: 0, assets: 0, unresolved: 0 }
  const imports = new Map<string, string[]>()
  const importedBy = new Map<string, Set<string>>()
  const importNames = new Map<string, Map<string, string[]>>()
  const reexports = new Map<string, ResolvedReexport[]>()

  const resolveTo = (file: IndexedFile, specifier: string): string | undefined => {
    stats.total += 1
    const resolution = resolveImport(file.path, specifier)
    switch (resolution.kind) {
      case 'file':
        stats.inRepo += 1
        return resolution.path === file.path ? undefined : resolution.path
      case 'package':
        stats.packages += 1
        return undefined
      case 'asset':
        stats.assets += 1
        return undefined
      case 'unresolved':
        stats.unresolved += 1
        diagnostics.push({
          level: 'info',
          message: `unresolved import '${specifier}'`,
          file: file.path,
        })
        return undefined
    }
  }

  for (const file of files.values()) {
    const targets = new Set<string>()
    const names = new Map<string, Set<string>>()
    for (const fact of file.facts.imports) {
      const target = resolveTo(file, fact.specifier)
      if (target === undefined) continue
      targets.add(target)
      let set = names.get(target)
      if (set === undefined) {
        set = new Set()
        names.set(target, set)
      }
      for (const name of fact.names) set.add(name)
    }
    const fileReexports: ResolvedReexport[] = []
    for (const fact of file.facts.reexports) {
      const target = resolveTo(file, fact.specifier)
      if (target === undefined) continue
      targets.add(target)
      if (fact.star === true) fileReexports.push({ target, star: true })
      for (const name of fact.names ?? []) {
        fileReexports.push({ target, local: name.local, exported: name.exported })
      }
    }

    const sorted = [...targets].sort()
    imports.set(file.path, sorted)
    importNames.set(
      file.path,
      new Map(
        [...names].sort(([a], [b]) => a.localeCompare(b)).map(([t, n]) => [t, [...n].sort()]),
      ),
    )
    if (fileReexports.length > 0) reexports.set(file.path, fileReexports)
    for (const target of sorted) {
      let set = importedBy.get(target)
      if (set === undefined) {
        set = new Set()
        importedBy.set(target, set)
      }
      set.add(file.path)
    }
  }

  return {
    root,
    files,
    imports,
    importedBy: new Map([...importedBy].map(([k, v]) => [k, [...v].sort()])),
    importNames,
    reexports,
    workspaces: discovered.workspaces,
    frameworks,
    vendoredDirs: [
      ...new Set([
        ...(await vendoredUiDirs(root, files.keys())),
        ...radixUiDirs(
          [...files.values()].map(
            (f) => [f.path, f.facts.imports.map((i) => i.specifier)] as const,
          ),
        ),
      ]),
    ].sort(),
    stats: {
      sourceFiles: discovered.sourceFiles.length,
      parsed,
      fromCache,
      identical,
      skipped: discovered.sourceFiles.length - files.size,
      imports: stats,
    },
    diagnostics,
  }
}

/** The extension is part of the key: the same text parses differently as .ts and .tsx. */
function hashContent(path: string, content: Buffer): string {
  const ext = path.slice(path.lastIndexOf('.'))
  return createHash('sha256').update(ext).update('\0').update(content).digest('hex').slice(0, 20)
}
