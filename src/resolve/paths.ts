import { posix } from 'node:path'

/**
 * Normalises a repo-relative path. Returns '' for the root and undefined for
 * anything that escapes the repository, so callers never probe outside it.
 */
export function normalizeRel(path: string): string | undefined {
  const normalized = posix.normalize(path)
  if (normalized === '.' || normalized === './') return ''
  if (normalized === '..' || normalized.startsWith('../') || posix.isAbsolute(normalized)) {
    return undefined
  }
  return normalized.replace(/\/$/, '')
}

export function dirOf(path: string): string {
  return path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : ''
}

export function joinRel(...parts: string[]): string | undefined {
  return normalizeRel(posix.join(...parts))
}
