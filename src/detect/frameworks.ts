import type { PackageManifest } from './manifests.js'

export type FrameworkName = 'React' | 'Next.js' | 'Vite'

export interface Framework {
  name: FrameworkName
  version?: string
  /** package.json that declares it. */
  manifest: string
}

const FRAMEWORK_PACKAGES: Record<string, FrameworkName> = {
  next: 'Next.js',
  react: 'React',
  vite: 'Vite',
}

/**
 * Manifest-level detection, no parsing. Lifted in reduced form from
 * repo-atlas (pipeline/detect.ts): only the frameworks this tool targets, and
 * peer dependencies count, so component libraries are recognised too.
 */
export function detectFrameworks(manifests: readonly PackageManifest[]): Framework[] {
  const found = new Map<FrameworkName, Framework>()
  for (const manifest of manifests) {
    for (const [pkg, name] of Object.entries(FRAMEWORK_PACKAGES)) {
      if (found.has(name)) continue
      const spec =
        manifest.dependencies[pkg] ??
        manifest.devDependencies[pkg] ??
        manifest.peerDependencies[pkg]
      if (spec === undefined) continue
      const version = spec.match(/\d+[^\s]*/)?.[0]
      found.set(name, {
        name,
        ...(version !== undefined ? { version } : {}),
        manifest: manifest.path,
      })
    }
  }
  return [...found.values()].sort((a, b) => a.name.localeCompare(b.name))
}

/** True when the repo declares React directly or through Next.js. */
export function isReactProject(frameworks: readonly Framework[]): boolean {
  return frameworks.some((f) => f.name === 'React' || f.name === 'Next.js')
}
