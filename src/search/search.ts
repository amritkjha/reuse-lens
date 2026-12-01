import type { ItemKind } from '../extract/items.js'
import type { Inventory, InventoryEntry } from '../inventory/inventory.js'

export interface SearchOptions {
  kind?: ItemKind
  /** Include non-exported items. */
  includePrivate?: boolean
  limit?: number
}

export interface SearchResult {
  entry: InventoryEntry
  score: number
  /** Share of the query matched, weighted by how rare each word is in the repo; 0 to 1. */
  coverage: number
}

const STOPWORDS = new Set(
  'a an the is are was there any some existing exist exists already for to of in on at by with that this which what where how do does can i we me my our need want find look looking show'.split(
    ' ',
  ),
)

const KIND_WORDS: Record<string, ItemKind> = {
  component: 'component',
  components: 'component',
  hook: 'hook',
  hooks: 'hook',
  util: 'utility',
  utils: 'utility',
  utility: 'utility',
  utilities: 'utility',
  helper: 'utility',
  helpers: 'utility',
  function: 'utility',
  functions: 'utility',
  type: 'type',
  types: 'type',
  interface: 'type',
  interfaces: 'type',
  enum: 'type',
}

/** Small, explicit synonym groups. Kept short on purpose: every entry is a guess. */
const SYNONYMS: string[][] = [
  ['modal', 'dialog', 'popup'],
  ['button', 'btn'],
  ['image', 'img'],
  ['message', 'msg'],
  ['navigation', 'nav', 'navbar'],
  ['dropdown', 'select'],
  ['toast', 'notification', 'snackbar'],
  ['spinner', 'loader', 'loading'],
  ['remove', 'delete'],
]
const SYNONYM_OF = new Map<string, string[]>()
for (const group of SYNONYMS) for (const word of group) SYNONYM_OF.set(word, group)

const WEIGHTS = { nameExact: 4, namePrefix: 3, path: 1.5, field: 1, doc: 1, precision: 2 }

/** 'formatDate' -> ['format', 'date']; 'parseURLParams' -> ['parse', 'url', 'params']. */
export function words(text: string): string[] {
  return text
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w !== '')
}

/**
 * Light stemming so 'formatter', 'formatting' and 'format' meet, and
 * 'debounced' meets 'debounce'. Deliberately crude; it only has to make
 * near-identical words equal.
 */
export function stem(word: string): string {
  let w = word.replace(/(ings|ing|ers|er|ed|es|s)$/, '')
  if (w.length < 3) w = word
  w = w.replace(/([b-df-hj-np-tv-z])\1$/, '$1') // formatt -> format
  return w.length > 3 ? w.replace(/e$/, '') : w
}

function matches(queryWord: string, word: string): 'exact' | 'prefix' | undefined {
  if (queryWord === word) return 'exact'
  if (SYNONYM_OF.get(queryWord)?.includes(word)) return 'exact'
  const q = stem(queryWord)
  const w = stem(word)
  if (q === w) return 'exact'
  // A typed abbreviation reaches the longer word ('auth' -> 'authentication')...
  if (queryWord.length >= 3 && word.startsWith(queryWord)) return 'prefix'
  // ...but a short word in a name must not swallow a longer query word ('form' vs 'format').
  const [shorter, longer] = q.length <= w.length ? [q, w] : [w, q]
  if (shorter.length >= 5 && longer.startsWith(shorter)) return 'prefix'
  return undefined
}

function bestMatch(queryWord: string, candidates: string[]): 'exact' | 'prefix' | undefined {
  let best: 'exact' | 'prefix' | undefined
  for (const word of candidates) {
    const m = matches(queryWord, word)
    if (m === 'exact') return 'exact'
    if (m === 'prefix') best = 'prefix'
  }
  return best
}

/**
 * Keyword search over names, paths, props, parameters and docs. Ranked by how
 * much of the query matches (rare words count more), then by match strength,
 * then by usage. Words like "hook" or "component" filter by kind instead of
 * matching text. An empty query lists items by usage.
 */
export function search(
  inventory: Inventory,
  query: string,
  options: SearchOptions = {},
): SearchResult[] {
  const queryWords: string[] = []
  let kind = options.kind
  for (const word of words(query)) {
    if (STOPWORDS.has(word)) continue
    const kindWord = KIND_WORDS[word]
    if (kindWord !== undefined) {
      kind ??= kindWord
      continue
    }
    queryWords.push(word)
  }

  const candidates = inventory.items.filter(
    (e) =>
      (options.includePrivate === true || e.exported) && (kind === undefined || e.kind === kind),
  )

  if (queryWords.length === 0) {
    return candidates
      .map((entry) => ({ entry, score: 0, coverage: 1 }))
      .sort((a, b) => b.entry.usedBy - a.entry.usedBy || a.entry.name.localeCompare(b.entry.name))
      .slice(0, options.limit ?? 10)
  }

  const documents = candidates.map((entry) => ({
    entry,
    name: words(entry.name),
    path: words(entry.file.replace(/\.[^.]+$/, '')),
    field: words(fieldText(entry)),
    doc: entry.doc !== undefined ? words(entry.doc) : [],
  }))

  // Rarer words carry more weight, so "copy to clipboard" is about the clipboard,
  // not about the many *Copy text helpers. A word found nowhere weighs the most.
  const weight = new Map<string, number>()
  for (const q of queryWords) {
    const df = documents.filter((d) =>
      [d.name, d.path, d.field, d.doc].some((list) => bestMatch(q, list) !== undefined),
    ).length
    weight.set(q, Math.log(1 + documents.length / (1 + df)))
  }
  const totalWeight = queryWords.reduce((sum, q) => sum + (weight.get(q) ?? 0), 0) || 1

  const results: SearchResult[] = []
  for (const d of documents) {
    let score = 0
    let matchedWeight = 0
    for (const q of queryWords) {
      const inName = bestMatch(q, d.name)
      const points =
        inName === 'exact'
          ? WEIGHTS.nameExact
          : inName === 'prefix'
            ? WEIGHTS.namePrefix
            : bestMatch(q, d.path) !== undefined
              ? WEIGHTS.path
              : bestMatch(q, d.field) !== undefined
                ? WEIGHTS.field
                : bestMatch(q, d.doc) !== undefined
                  ? WEIGHTS.doc
                  : 0
      const w = weight.get(q) ?? 0
      if (points > 0) matchedWeight += w
      score += points * w
    }
    const coverage = matchedWeight / totalWeight
    // Precision: a name made only of query words ('Card' for "card") beats one
    // that merely contains them ('PricingCard').
    const nameHits = d.name.filter((w) => queryWords.some((q) => matches(q, w) !== undefined))
    score += (WEIGHTS.precision * nameHits.length) / Math.max(d.name.length, 1)
    if (coverage >= 0.5) results.push({ entry: d.entry, score, coverage })
  }

  results.sort(
    (a, b) =>
      b.coverage - a.coverage ||
      b.score - a.score ||
      Number(b.entry.exported) - Number(a.entry.exported) ||
      b.entry.usedBy - a.entry.usedBy ||
      a.entry.name.localeCompare(b.entry.name) ||
      a.entry.file.localeCompare(b.entry.file),
  )
  return results.slice(0, options.limit ?? 10)
}

function fieldText(entry: InventoryEntry): string {
  if (entry.kind === 'type') {
    return entry.fields.map((f) => `${f.name.replace(/'/g, '')} ${f.type}`).join(' ')
  }
  // Endpoints count as fields: "plans api" finds the hook that calls /api/plans.
  const urls = entry.calls.map((c) => c.url.replace(/[/:]/g, ' ')).join(' ')
  if (entry.kind === 'component') {
    return [...entry.props.map((p) => p.name), entry.propsType ?? '', ...entry.elements, urls].join(
      ' ',
    )
  }
  return [...entry.params.map((p) => `${p.name} ${p.type ?? ''}`), entry.returns ?? '', urls].join(
    ' ',
  )
}
