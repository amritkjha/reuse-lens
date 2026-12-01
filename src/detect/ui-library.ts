import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

/**
 * Directories holding a vendored UI library, read from shadcn's
 * components.json (`aliases.ui`, e.g. "@/components/ui"). The alias prefix is
 * mapped to a real directory by checking where indexed files actually live.
 */
/** A directory with at least this many files wrapping Radix primitives, and mostly such files. */
const MIN_RADIX_FILES = 5
const MIN_RADIX_SHARE = 0.5

/**
 * Directories that look like a shadcn-style library even without a
 * components.json: most files in them import a `@radix-ui/*` package, the
 * primitives shadcn wraps. Matching inside one is skipped for the same
 * reason: the library repeats itself by design.
 */
export function radixUiDirs(
  imports: Iterable<readonly [file: string, specifiers: readonly string[]]>,
): string[] {
  const total = new Map<string, number>()
  const radix = new Map<string, number>()
  for (const [file, specifiers] of imports) {
    const dir = file.includes('/') ? file.slice(0, file.lastIndexOf('/')) : ''
    total.set(dir, (total.get(dir) ?? 0) + 1)
    if (specifiers.some((s) => s.startsWith('@radix-ui/')))
      radix.set(dir, (radix.get(dir) ?? 0) + 1)
  }
  return [...radix]
    .filter(
      ([dir, count]) => count >= MIN_RADIX_FILES && count / total.get(dir)! >= MIN_RADIX_SHARE,
    )
    .map(([dir]) => dir)
    .sort()
}

export async function vendoredUiDirs(root: string, files: Iterable<string>): Promise<string[]> {
  let aliases: { ui?: unknown } | undefined
  try {
    const raw = JSON.parse(await readFile(join(root, 'components.json'), 'utf8')) as {
      aliases?: { ui?: unknown }
    }
    aliases = raw.aliases
  } catch {
    return []
  }
  if (typeof aliases?.ui !== 'string') return []
  const rest = aliases.ui
    .replace(/^[@~#]\//, '')
    .replace(/^\.\//, '')
    .replace(/\/$/, '')
  const candidates = [rest, `src/${rest}`, `app/${rest}`]
  const paths = [...files]
  return candidates.filter((dir) => paths.some((p) => p.startsWith(`${dir}/`))).slice(0, 1)
}
