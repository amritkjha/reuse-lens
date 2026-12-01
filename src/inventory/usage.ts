import { isTestOrStory } from '../discover/classify.js'
import type { RepoIndex } from '../index/build.js'

const MAX_BARREL_DEPTH = 8

/**
 * Files that use export `exportName` of `file`: they import that name (or a
 * namespace) directly, or through any chain of barrel re-exports. Barrels
 * themselves do not count as users, nor do tests and stories.
 */
export function consumersOf(index: RepoIndex, file: string, exportName: string): Set<string> {
  const consumers = new Set<string>()
  const visited = new Set<string>()

  const visit = (target: string, name: string, depth: number): void => {
    const key = `${target}\0${name}`
    if (visited.has(key) || depth > MAX_BARREL_DEPTH) return
    visited.add(key)

    for (const importer of index.importedBy.get(target) ?? []) {
      const names = index.importNames.get(importer)?.get(target)
      if (names !== undefined && (names.includes(name) || names.includes('*'))) {
        consumers.add(importer)
      }
      for (const reexport of index.reexports.get(importer) ?? []) {
        if (reexport.target !== target) continue
        if ('star' in reexport) {
          // `export *` never re-exports the default export.
          if (name !== 'default') visit(importer, name, depth + 1)
        } else if (reexport.local === name) {
          visit(importer, reexport.exported, depth + 1)
        }
      }
    }
  }

  visit(file, exportName, 0)
  consumers.delete(file)
  for (const consumer of consumers) if (isTestOrStory(consumer)) consumers.delete(consumer)
  return consumers
}
