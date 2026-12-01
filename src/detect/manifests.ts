import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Diagnostic } from '../types.js'

export interface PackageManifest {
  /** Repo-relative path of the package.json. */
  path: string
  /** Its directory; '' for the root. */
  dir: string
  name?: string
  dependencies: Record<string, string>
  devDependencies: Record<string, string>
  peerDependencies: Record<string, string>
  /** Entry points named by source, module, main, types and exports['.'], in that order. */
  entries: string[]
}

interface RawManifest {
  name?: string
  dependencies?: Record<string, string>
  devDependencies?: Record<string, string>
  peerDependencies?: Record<string, string>
  source?: string
  module?: string
  main?: string
  types?: string
  typings?: string
  exports?: unknown
}

export async function readManifests(
  root: string,
  configFiles: readonly string[],
  diagnostics: Diagnostic[],
): Promise<PackageManifest[]> {
  const manifests: PackageManifest[] = []
  for (const path of configFiles.filter((p) => /(^|\/)package\.json$/.test(p))) {
    let raw: RawManifest
    try {
      raw = JSON.parse(await readFile(join(root, path), 'utf8')) as RawManifest
    } catch {
      diagnostics.push({ level: 'warn', message: 'invalid package.json', file: path })
      continue
    }
    manifests.push({
      path,
      dir: path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '',
      ...(raw.name !== undefined ? { name: raw.name } : {}),
      dependencies: raw.dependencies ?? {},
      devDependencies: raw.devDependencies ?? {},
      peerDependencies: raw.peerDependencies ?? {},
      entries: entryPoints(raw),
    })
  }
  return manifests
}

function entryPoints(raw: RawManifest): string[] {
  const entries = [raw.source, raw.module, raw.main, raw.types ?? raw.typings]
  const root = rootExport(raw.exports)
  if (typeof root === 'string') entries.push(root)
  else if (root !== null && typeof root === 'object') {
    for (const key of ['source', 'import', 'default', 'types', 'require']) {
      const value = (root as Record<string, unknown>)[key]
      if (typeof value === 'string') entries.push(value)
    }
  }
  return [...new Set(entries.filter((e): e is string => typeof e === 'string'))]
}

function rootExport(exportsField: unknown): unknown {
  if (typeof exportsField === 'string') return exportsField
  if (exportsField === null || typeof exportsField !== 'object') return undefined
  const record = exportsField as Record<string, unknown>
  // Either a subpath map ({ ".": ..., "./x": ... }) or conditions for "." directly.
  return Object.keys(record).some((k) => k.startsWith('.')) ? record['.'] : record
}
