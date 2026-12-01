import { dirOf, joinRel } from './paths.js'
import type { TsconfigInfo } from './tsconfig.js'

export type Resolution =
  | { kind: 'file'; path: string }
  | { kind: 'package'; name: string }
  | { kind: 'asset' }
  | { kind: 'unresolved' }

export interface WorkspacePackage {
  name: string
  dir: string
  entries: readonly string[]
}

export interface ResolverInput {
  files: ReadonlySet<string>
  tsconfigs: readonly TsconfigInfo[]
  workspacePackages: readonly WorkspacePackage[]
}

export type Resolver = (fromFile: string, specifier: string) => Resolution

const RESOLVE_EXTENSIONS = ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs', '.d.ts']

const ASSET =
  /\.(css|scss|sass|less|styl|svg|png|jpe?g|gif|webp|avif|ico|bmp|json|md|mdx|txt|html|woff2?|ttf|otf|eot|mp4|webm|mov|mp3|wav|ogg|graphql|gql|ya?ml|wasm|glsl|csv|tsv|xml|pdf|xlsx?|docx?|zip|lottie|glb|gltf)$/i

/**
 * Try `candidate` as a file, with extension and /index probing.
 * Lifted from repo-atlas (pipeline/linker.ts); adds .d.ts probing.
 */
export function probeFile(files: ReadonlySet<string>, candidate: string): string | undefined {
  if (candidate === '') return undefined
  if (files.has(candidate)) return candidate
  for (const ext of RESOLVE_EXTENSIONS) {
    if (files.has(candidate + ext)) return candidate + ext
  }
  for (const ext of RESOLVE_EXTENSIONS) {
    if (files.has(`${candidate}/index${ext}`)) return `${candidate}/index${ext}`
  }
  // TS allows importing './x.js' for a source file named './x.ts'.
  const withoutJsExt = candidate.replace(/\.(m|c)?jsx?$/, '')
  if (withoutJsExt !== candidate) return probeFile(files, withoutJsExt)
  return undefined
}

/** '@scope/name/sub' -> '@scope/name'; 'name/sub' -> 'name'. */
export function packageNameOf(specifier: string): string {
  const parts = specifier.split('/')
  return specifier.startsWith('@') ? parts.slice(0, 2).join('/') : (parts[0] ?? specifier)
}

/**
 * Resolves an import specifier to a repo file, a package, an asset, or
 * "unresolved". Order: assets, relative paths, tsconfig aliases, workspace
 * packages, then everything else is a package.
 *
 * An import that matches an alias pattern but finds no file is unresolved, not
 * a package; the unresolved count is a quality signal and must stay honest.
 */
export function createResolver(input: ResolverInput): Resolver {
  const { files } = input
  const tsconfigs = [...input.tsconfigs].sort((a, b) => b.dir.length - a.dir.length)
  const packages = new Map(input.workspacePackages.map((p) => [p.name, p]))

  const resolveAlias = (fromFile: string, specifier: string): Resolution | undefined => {
    let matched = false
    for (const tsconfig of tsconfigs) {
      if (tsconfig.dir !== '' && !fromFile.startsWith(`${tsconfig.dir}/`)) continue
      if (tsconfig.paths !== undefined && tsconfig.pathsBase !== undefined) {
        for (const [pattern, targets] of sortedPatterns(tsconfig.paths)) {
          const captured = matchPattern(pattern, specifier)
          if (captured === undefined) continue
          matched = true
          for (const target of targets) {
            const candidate = joinRel(tsconfig.pathsBase, target.replace('*', captured))
            const resolved = candidate === undefined ? undefined : probeFile(files, candidate)
            if (resolved !== undefined) return { kind: 'file', path: resolved }
          }
        }
      }
      if (tsconfig.baseUrlDir !== undefined) {
        const candidate = joinRel(tsconfig.baseUrlDir, specifier)
        const resolved = candidate === undefined ? undefined : probeFile(files, candidate)
        if (resolved !== undefined) return { kind: 'file', path: resolved }
      }
    }
    return matched ? { kind: 'unresolved' } : undefined
  }

  const resolveWorkspacePackage = (specifier: string): Resolution | undefined => {
    const pkg = packages.get(packageNameOf(specifier))
    if (pkg === undefined) return undefined
    const subpath = specifier.slice(pkg.name.length).replace(/^\//, '')
    const candidates =
      subpath === '' ? [...pkg.entries, 'src/index', 'index'] : [subpath, `src/${subpath}`]
    for (const candidate of candidates) {
      const rel = joinRel(pkg.dir, candidate.replace(/\.d\.ts$/, ''))
      if (rel === undefined) continue
      // Entries usually point at build output; map dist/ back to src/.
      const prefix = pkg.dir === '' ? '' : `${pkg.dir}/`
      const fromSource = rel.startsWith(`${prefix}dist/`)
        ? `${prefix}src/${rel.slice(prefix.length + 'dist/'.length)}`
        : undefined
      const resolved =
        probeFile(files, rel) ??
        (fromSource !== undefined ? probeFile(files, fromSource) : undefined)
      if (resolved !== undefined) return { kind: 'file', path: resolved }
    }
    return { kind: 'unresolved' }
  }

  return (fromFile, specifier) => {
    if (specifier.includes('?') || ASSET.test(specifier)) return { kind: 'asset' }

    if (
      specifier === '.' ||
      specifier === '..' ||
      specifier.startsWith('./') ||
      specifier.startsWith('../')
    ) {
      const candidate = joinRel(dirOf(fromFile), specifier)
      const resolved = candidate === undefined ? undefined : probeFile(files, candidate)
      return resolved !== undefined ? { kind: 'file', path: resolved } : { kind: 'unresolved' }
    }

    return (
      resolveAlias(fromFile, specifier) ??
      resolveWorkspacePackage(specifier) ?? { kind: 'package', name: packageNameOf(specifier) }
    )
  }
}

/** Longest prefix first, as the TypeScript compiler picks among matching patterns. */
function sortedPatterns(paths: Record<string, string[]>): [string, string[]][] {
  const prefixLength = (p: string) => (p.includes('*') ? p.indexOf('*') : p.length)
  return Object.entries(paths).sort(([a], [b]) => prefixLength(b) - prefixLength(a))
}

/** Returns the text captured by '*', '' for an exact match, undefined for no match. */
function matchPattern(pattern: string, specifier: string): string | undefined {
  const star = pattern.indexOf('*')
  if (star === -1) return specifier === pattern ? '' : undefined
  const prefix = pattern.slice(0, star)
  const suffix = pattern.slice(star + 1)
  if (specifier.length < prefix.length + suffix.length) return undefined
  if (!specifier.startsWith(prefix) || !specifier.endsWith(suffix)) return undefined
  return specifier.slice(prefix.length, specifier.length - suffix.length)
}
