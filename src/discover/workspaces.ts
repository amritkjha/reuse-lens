import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { parse as parseYaml } from 'yaml'
import type { Diagnostic } from '../types.js'

export interface WorkspaceInfo {
  /** Repo-relative path; '' for the repository root itself. */
  path: string
  name: string
  packageName?: string
}

/**
 * Detects pnpm, yarn and npm workspace packages. A monorepo is a first-class
 * case: every file is scoped to the workspace that contains it.
 *
 * Lifted from repo-atlas (pipeline/discover.ts); takes a set of discovered
 * paths instead of the full file index.
 */
export async function detectWorkspaces(
  root: string,
  files: ReadonlySet<string>,
  diagnostics: Diagnostic[],
): Promise<WorkspaceInfo[]> {
  const patterns: string[] = []

  if (files.has('pnpm-workspace.yaml')) {
    try {
      const parsed = parseYaml(await readFile(join(root, 'pnpm-workspace.yaml'), 'utf8')) as {
        packages?: string[]
      }
      patterns.push(...(parsed?.packages ?? []))
    } catch (error) {
      diagnostics.push({
        level: 'warn',
        message: `cannot parse pnpm-workspace.yaml: ${String(error)}`,
        file: 'pnpm-workspace.yaml',
      })
    }
  }

  if (files.has('package.json')) {
    try {
      const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8')) as {
        workspaces?: string[] | { packages?: string[] }
      }
      const ws = pkg.workspaces
      if (Array.isArray(ws)) patterns.push(...ws)
      else if (ws?.packages !== undefined) patterns.push(...ws.packages)
    } catch {
      diagnostics.push({ level: 'warn', message: 'invalid package.json', file: 'package.json' })
    }
  }

  const workspaces: WorkspaceInfo[] = [{ path: '', name: 'root' }]
  const candidateDirs = new Set<string>()
  for (const pattern of patterns) {
    if (pattern.startsWith('!')) continue
    // Workspace globs in practice are 'dir/*' or exact paths; '**' is rare and
    // approximated by one level here.
    const base = pattern.replace(/\/\*\*?$/, '')
    if (base === pattern) {
      candidateDirs.add(pattern.replace(/^\.\//, ''))
    } else {
      for (const file of files) {
        if (!file.startsWith(`${base}/`)) continue
        const rest = file.slice(base.length + 1)
        const dir = rest.slice(0, rest.indexOf('/'))
        if (dir !== '') candidateDirs.add(`${base}/${dir}`)
      }
    }
  }

  for (const dir of [...candidateDirs].sort()) {
    const manifestPath = `${dir}/package.json`
    if (!files.has(manifestPath)) continue
    let packageName: string | undefined
    try {
      const pkg = JSON.parse(await readFile(join(root, manifestPath), 'utf8')) as { name?: string }
      packageName = pkg.name
    } catch {
      diagnostics.push({ level: 'warn', message: 'invalid package.json', file: manifestPath })
    }
    workspaces.push({
      path: dir,
      name: dir.slice(dir.lastIndexOf('/') + 1),
      ...(packageName !== undefined ? { packageName } : {}),
    })
  }
  return workspaces
}

/** The innermost workspace containing `path`; '' when only the root does. */
export function workspaceFor(path: string, workspaces: readonly WorkspaceInfo[]): string {
  let best = ''
  for (const ws of workspaces) {
    if (ws.path !== '' && path.startsWith(`${ws.path}/`) && ws.path.length > best.length) {
      best = ws.path
    }
  }
  return best
}
