import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import ts from 'typescript'
import type { Diagnostic } from '../types.js'
import { dirOf, joinRel } from './paths.js'

export interface TsconfigInfo {
  path: string
  /** Directory of the config, repo-relative ('' for root). */
  dir: string
  paths?: Record<string, string[]>
  /** Directory that `paths` targets are resolved from. */
  pathsBase?: string
  /** Directory bare specifiers resolve from, when baseUrl is set. */
  baseUrlDir?: string
}

interface RawConfig {
  extends?: string | string[]
  compilerOptions?: { baseUrl?: string; paths?: Record<string, string[]> }
}

interface Anchored<T> {
  value: T
  /** Directory of the config file that set it. */
  dir: string
}

interface Merged {
  baseUrl?: Anchored<string>
  paths?: Anchored<Record<string, string[]>>
}

const MAX_EXTENDS_DEPTH = 10

export function isCompilerConfig(path: string): boolean {
  return /(^|\/)(tsconfig|jsconfig)[^/]*\.json$/.test(path)
}

/**
 * Reads every tsconfig and jsconfig in the repo, following relative `extends`
 * chains so aliases declared in a shared base config still resolve.
 *
 * Lifted from repo-atlas (pipeline/detect.ts, readTsconfig). Added: jsconfig,
 * `extends` chains, and anchoring `paths` to the config that declares them, as
 * the TypeScript compiler does when baseUrl is absent.
 */
export async function readTsconfigs(
  root: string,
  configFiles: readonly string[],
  diagnostics: Diagnostic[],
): Promise<TsconfigInfo[]> {
  const raw = new Map<string, RawConfig | null>()
  const load = async (path: string): Promise<RawConfig | null> => {
    if (raw.has(path)) return raw.get(path) ?? null
    let parsed: RawConfig | null = null
    try {
      const text = await readFile(join(root, path), 'utf8')
      const { config, error } = ts.parseConfigFileTextToJson(path, text)
      if (error === undefined && config !== undefined) parsed = config as RawConfig
      else diagnostics.push({ level: 'warn', message: 'cannot parse tsconfig', file: path })
    } catch {
      // missing extended file: treated as empty
    }
    raw.set(path, parsed)
    return parsed
  }

  const merge = async (path: string, depth: number): Promise<Merged> => {
    const config = await load(path)
    if (config === null || depth > MAX_EXTENDS_DEPTH) return {}
    const dir = dirOf(path)
    const merged: Merged = {}
    const parents = config.extends === undefined ? [] : [config.extends].flat()
    for (const parent of parents) {
      // Only relative extends are followed; package configs live in node_modules.
      if (!parent.startsWith('.')) continue
      const target = joinRel(dir, parent.endsWith('.json') ? parent : `${parent}.json`)
      if (target === undefined) continue
      Object.assign(merged, await merge(target, depth + 1))
    }
    const options = config.compilerOptions
    if (options?.baseUrl !== undefined) merged.baseUrl = { value: options.baseUrl, dir }
    if (options?.paths !== undefined) merged.paths = { value: options.paths, dir }
    return merged
  }

  const infos: TsconfigInfo[] = []
  for (const path of configFiles.filter(isCompilerConfig)) {
    if ((await load(path)) === null) continue
    const merged = await merge(path, 0)
    const baseUrlDir =
      merged.baseUrl === undefined ? undefined : joinRel(merged.baseUrl.dir, merged.baseUrl.value)
    const pathsBase = baseUrlDir ?? merged.paths?.dir
    infos.push({
      path,
      dir: dirOf(path),
      ...(merged.paths !== undefined ? { paths: merged.paths.value } : {}),
      ...(merged.paths !== undefined && pathsBase !== undefined ? { pathsBase } : {}),
      ...(baseUrlDir !== undefined ? { baseUrlDir } : {}),
    })
  }
  return infos
}
