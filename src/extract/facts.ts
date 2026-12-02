import { parseSource } from '../parse/ast.js'
import { type ImportFact, type ReexportFact, extractModuleFacts } from './imports.js'
import { type Item, extractItems } from './items.js'

/**
 * Bump whenever the shape or content of FileFacts changes. Cached facts from
 * an older extractor are discarded rather than trusted.
 *
 * 1: imports as specifiers (stage 1)
 * 2: imports with names, re-exports, components, hooks and utilities (stage 2)
 * 3: capitalised functions that call hooks count as components
 * 4: fingerprints for matching (stage 3)
 * 5: 128-hash signatures, containment and vocabulary data
 * 6: separate hash for visible-text-only differences
 * 7: type items, and HTTP calls on components, hooks and utilities (stage 5)
 * 8: the base URL or client each HTTP call resolves against; URLs built from named constants
 * 9: types used as a component's props; static asset fetches left out; any wrapper call
 *    unwrapped, as in observer(function X() {}) (stage 6)
 * 10: references to same-file declarations in fingerprints (stage 8)
 * 11: `window.x`, `globalThis.x` and `self.x` fingerprint as `x`
 */
export const EXTRACTOR_VERSION = 11

/**
 * Everything the tool learns from one file. A pure function of the file's
 * extension and text, so it can be cached under the content hash. Path-based
 * decisions, such as ignoring test files, happen later, never here.
 */
export interface FileFacts {
  imports: ImportFact[]
  reexports: ReexportFact[]
  items: Item[]
}

export function extractFacts(file: string, content: string): FileFacts {
  const source = parseSource(file, content)
  const { imports, reexports } = extractModuleFacts(source, content)
  // Declaration files define no runtime code, but their types are reusable.
  const all = extractItems(source, file)
  const items = file.endsWith('.d.ts') ? all.filter((i) => i.kind === 'type') : all
  return { imports, reexports, items }
}
