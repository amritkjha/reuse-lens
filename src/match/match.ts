import type { ItemKind, TypeItem } from '../extract/items.js'
import type { InventoryEntry } from '../inventory/inventory.js'
import { bandKeys, similarity } from './minhash.js'

export type Tier = 'definite' | 'likely'

/** What was compared: two items of one kind, or a raw call against an endpoint's client. */
export type MatchKind = ItemKind | 'endpoint'

/**
 * renamed:  identical code once local names are made positional
 * text:     identical apart from visible text (JSX text, placeholder, alt…)
 * literals: identical apart from data literals (URLs, keys, numbers, SVG paths)
 * similar:  high structural overlap
 * fields:   types with the same field names but different field types
 * subset:   one type's fields all appear in the other
 * endpoint: a call to an endpoint that an existing hook or function already wraps
 */
export type MatchReason =
  | 'renamed'
  | 'text'
  | 'literals'
  | 'similar'
  | 'fields'
  | 'subset'
  | 'endpoint'

export interface Match {
  /** Item ids; `a` sorts before `b`. */
  a: string
  b: string
  kind: MatchKind
  tier: Tier
  /** 0 to 1, two decimals. */
  score: number
  reason: MatchReason
  /** Short, human-readable reasons, strongest first. */
  evidence: string[]
  /** Endpoint matches: the endpoint, as 'GET /api/plans'. */
  endpoint?: string
  /** Endpoint matches: the id of the existing client that wraps it. */
  existing?: string
}

/**
 * Thresholds, in normalised tokens. Chosen on the hand-made pairs in
 * test/match-pairs.test.ts and checked on real repos; see PLAN.md, stage 3.
 *
 * The principle behind the tiers: "definite" blocks a commit, so it is only
 * used when the new code adds nothing — renamed, or only its visible text
 * differs. Anything that changes behaviour is at most "likely".
 */
export const THRESHOLDS = {
  /** Below this, identical code is too small to report at all (`(a) => a.id`). */
  minExactSize: 10,
  /**
   * Identical code below this size is reported as likely, not definite: it
   * behaves the same, but a one-liner is not worth blocking a commit over.
   */
  minDefiniteExactSize: 20,
  /** Differing only in visible text is a definite rebuild from this size up. */
  minDefiniteTextSize: 40,
  /**
   * Differing only in data literals (URLs, keys, regexes, format strings)
   * means different behaviour: a variant of a pattern, never a definite
   * rebuild. Reported as likely from this size up, not at all below it.
   */
  minLiteralSize: 40,
  /** Below this, structural similarity is too noisy to report. */
  minSimilarSize: 30,
  /** Smaller item at least this fraction of the larger one. */
  sizeRatio: 0.5,
  /** Average of similarity and containment needed for a likely match. */
  likely: 0.6,
} as const

/** Elements an icon component is made of. Same-shaped icons are different icons. */
const SVG_ELEMENTS = new Set([
  'svg',
  'path',
  'circle',
  'ellipse',
  'rect',
  'line',
  'polyline',
  'polygon',
  'g',
  'defs',
  'linearGradient',
  'radialGradient',
  'stop',
  'clipPath',
  'mask',
  'use',
  'symbol',
  'title',
  'text',
  'tspan',
])

/**
 * Framework wiring and entry points: per-file glue that is never reused, so
 * two copies of it are not a rebuild worth reporting.
 */
const WIRING_NAMES = new Set([
  'mapStateToProps',
  'mapDispatchToProps',
  'mapState',
  'mapDispatch',
  'GET',
  'POST',
  'PUT',
  'PATCH',
  'DELETE',
  'HEAD',
  'OPTIONS',
  'getServerSideProps',
  'getStaticProps',
  'getStaticPaths',
  'generateMetadata',
  'generateStaticParams',
  'middleware',
  // Remix and React Router route modules
  'loader',
  'action',
  'clientLoader',
  'clientAction',
  'meta',
  'links',
  'headers',
  'shouldRevalidate',
])

/** Thresholds for types, in fields (or members, for unions and enums). */
export const TYPE_THRESHOLDS = {
  /** Smaller types are too generic to compare: `{ id; name }` is everywhere. */
  minFields: 3,
  /**
   * Identical shapes are definite from this many fields up, likely below.
   * Four-field shapes ({ x, y, width, height }, four corners) recur across
   * unrelated code too often to block on.
   */
  minDefiniteFields: 5,
  /** A subset or superset is reported when the smaller has at least this share of the larger's fields. */
  subsetRatio: 0.5,
  /** Share of fields in common (Jaccard) for a likely match between otherwise different shapes. */
  similar: 0.7,
} as const

/**
 * Props and state object types repeat with their components: two cards with
 * the same props are one finding (about the components), not two. A union
 * named PlanState is a value set, not component state, and still counts.
 */
const COMPANION_TYPE = /(props|state)$/i

/** Redux connect glue in all its spellings: mapStateToProps, makeMapStateToProps, mapDispatch… */
const WIRING_PATTERN = /^(make)?[mM]ap(State|Dispatch)(ToProps)?$/

export function isWiring(name: string): boolean {
  return WIRING_NAMES.has(name) || WIRING_PATTERN.test(name)
}

/** Whether an item takes part in matching at all. */
export function isMatchable(entry: InventoryEntry): boolean {
  // Route handlers and framework hooks are wiring, whatever they contain.
  if (isWiring(entry.name)) return false
  if (entry.kind === 'type') {
    return (
      entry.fields.length >= TYPE_THRESHOLDS.minFields &&
      !(entry.shape === 'object' && (COMPANION_TYPE.test(entry.name) || entry.usedAsProps === true))
    )
  }
  return entry.fp.size >= THRESHOLDS.minExactSize
}

const SVG_LOWER = new Set([...SVG_ELEMENTS].map((e) => e.toLowerCase()))

/**
 * Every element is an SVG element: `svg` and `path`, or react-pdf and
 * react-native-svg's `Svg` and `Path`. Capitalised names count only with an
 * `Svg` root, so a component rendering only `<Text>` is not an icon.
 */
export function isIcon(entry: InventoryEntry): boolean {
  if (entry.kind !== 'component' || entry.elements.length === 0) return false
  if (entry.elements.every((e) => SVG_ELEMENTS.has(e))) return true
  return (
    entry.elements.includes('Svg') && entry.elements.every((e) => SVG_LOWER.has(e.toLowerCase()))
  )
}

/** Below this size, a component that spreads its props over one or two elements is a styled wrapper. */
const MAX_WRAPPER_SIZE = 80

/**
 * A thin wrapper that styles one element and passes its props through, as
 * in shadcn's primitives (`<h2 className={cn('…', className)} {...props} />`).
 * Like an icon, it is defined by its element and classes: same-shaped
 * wrappers around different elements are different components.
 */
export function isStyledWrapper(entry: InventoryEntry): boolean {
  return (
    entry.kind === 'component' &&
    entry.restProps &&
    entry.elements.length <= 2 &&
    entry.fp.size < MAX_WRAPPER_SIZE
  )
}

export interface MatchOptions {
  /**
   * Directories of vendored UI libraries (such as shadcn's components/ui).
   * Pairs with both sides inside one are skipped: the library repeats itself
   * by design. Pairs between the library and app code still count.
   */
  vendoredDirs?: readonly string[]
}

/** Buckets larger than this pair only with their first member, keeping lookup linear. */
const BUCKET_PAIR_LIMIT = 40

/**
 * Compares two items. Returns undefined when they are not a match. Pure and
 * deterministic: the result depends only on the two fingerprints and items.
 */
export function compare(
  a: InventoryEntry,
  b: InventoryEntry,
  options: MatchOptions = {},
): Match | undefined {
  if (a.id === b.id || a.kind !== b.kind) return undefined
  if (!isMatchable(a) || !isMatchable(b)) return undefined
  if (options.vendoredDirs?.some((dir) => within(a.file, dir) && within(b.file, dir))) {
    return undefined
  }
  // Button.d.ts beside Button.tsx declares that module; it is not a copy of it.
  if (isOwnDeclaration(a.file, b.file)) return undefined
  if (a.kind === 'type' && b.kind === 'type') return compareTypes(a, b)
  const [first, second] = a.id < b.id ? [a, b] : [b, a]
  const small = Math.min(a.fp.size, b.fp.size)
  const large = Math.max(a.fp.size, b.fp.size)
  if (small < THRESHOLDS.minExactSize) return undefined

  const base = { a: first.id, b: second.id, kind: a.kind }

  // Copies in two files that call same-named helpers of their own file may
  // behave differently: the helpers are not compared. At most likely.
  const ownHelpers = a.file !== b.file ? (a.fp.moduleRefs ?? []) : []
  const helperNote = `both call ${list(ownHelpers)}, declared in each file, which may differ`

  if (a.fp.exact === b.fp.exact) {
    const definite = small >= THRESHOLDS.minDefiniteExactSize && ownHelpers.length === 0
    return {
      ...base,
      tier: definite ? 'definite' : 'likely',
      score: 1,
      reason: 'renamed',
      evidence: [
        small < THRESHOLDS.minDefiniteExactSize
          ? `identical code apart from local names, but small (${small} tokens)`
          : 'identical code apart from local names',
        ...(ownHelpers.length > 0 ? [helperNote] : []),
        ...detail(a, b),
      ],
    }
  }
  // Below this point the two differ in more than names. An icon is defined by
  // its paths, so it only matches an exact copy of itself, never a lookalike.
  if (isIcon(a) || isIcon(b)) return undefined

  if (a.fp.copy === b.fp.copy) {
    return {
      ...base,
      tier:
        small >= THRESHOLDS.minDefiniteTextSize && ownHelpers.length === 0 ? 'definite' : 'likely',
      score: 0.98,
      reason: 'text',
      evidence: [
        'identical code apart from the visible text',
        ...(ownHelpers.length > 0 ? [helperNote] : []),
        ...detail(a, b),
      ],
    }
  }
  // A styled wrapper differing in more than its visible text is another wrapper.
  if (isStyledWrapper(a) && isStyledWrapper(b)) return undefined
  if (a.fp.loose === b.fp.loose) {
    if (small < THRESHOLDS.minLiteralSize) return undefined
    return {
      ...base,
      tier: 'likely',
      score: 0.97,
      reason: 'literals',
      evidence: ['identical structure; only literal values differ', ...detail(a, b)],
    }
  }
  if (small < THRESHOLDS.minSimilarSize || small / large < THRESHOLDS.sizeRatio) return undefined

  const jaccard = similarity(a.fp.signature, b.fp.signature)
  const contained = containment(jaccard, a.fp.shingles, b.fp.shingles)
  const score = (jaccard + contained) / 2
  if (score < THRESHOLDS.likely) return undefined
  return {
    ...base,
    tier: 'likely',
    score: Math.round(score * 100) / 100,
    reason: 'similar',
    evidence: [
      `${Math.round(contained * 100)}% of the smaller one's structure appears in the other`,
      ...detail(a, b),
    ],
  }
}

type TypeEntry = InventoryEntry & TypeItem

/**
 * Types are compared by their fields, exactly: sets are small, so there is
 * no need to estimate. Unions and enums only match an identical member set;
 * `'sm' | 'md' | 'lg'` inside `'xs' | 'sm' | 'md' | 'lg'` is not a rebuild.
 */
function compareTypes(a: TypeEntry, b: TypeEntry): Match | undefined {
  if (a.shape !== b.shape) return undefined
  const [first, second] = a.id < b.id ? [a, b] : [b, a]
  const base = { a: first.id, b: second.id, kind: 'type' as const }
  const word = a.shape === 'union' ? 'members' : 'fields'
  const token = (f: TypeItem['fields'][number]) =>
    a.shape === 'union' ? f.name : `${f.name}:${f.type}`
  const setA = new Set(a.fields.map(token))
  const setB = new Set(b.fields.map(token))
  const small = Math.min(setA.size, setB.size)
  const large = Math.max(setA.size, setB.size)
  if (small < TYPE_THRESHOLDS.minFields) return undefined
  const shared = [...setA].filter((t) => setB.has(t))
  const names = (t: string) => t.split(':')[0]!

  if (shared.length === setA.size && setA.size === setB.size) {
    // Same own fields, but inherited ones or optional markers differ: a
    // different contract, so at most likely.
    const extendsDiffer = !sameSet(a.extends, b.extends)
    if (extendsDiffer || a.fp.exact !== b.fp.exact) {
      const optionalA = new Set(a.fields.filter((f) => f.optional).map((f) => f.name))
      const optionalB = new Set(b.fields.filter((f) => f.optional).map((f) => f.name))
      const flipped = [...namesOf(a)].filter((n) => optionalA.has(n) !== optionalB.has(n)).sort()
      return {
        ...base,
        tier: 'likely',
        score: 0.95,
        reason: 'fields',
        evidence: [
          extendsDiffer
            ? `same own fields, but they extend different types (${list(a.extends) || 'nothing'}; ${list(b.extends) || 'nothing'})`
            : `same fields and types; optional markers differ for ${list(flipped)}`,
        ],
      }
    }
    return {
      ...base,
      tier: small >= TYPE_THRESHOLDS.minDefiniteFields ? 'definite' : 'likely',
      score: 1,
      reason: 'renamed',
      evidence: [
        a.shape === 'union'
          ? `same members: ${list(shared.sort(), 6)}`
          : `same fields with the same types: ${list(shared.map(names).sort(), 6)}`,
      ],
    }
  }
  if (a.shape === 'union') return undefined

  if (sameSet([...namesOf(a)], [...namesOf(b)])) {
    const differing = a.fields
      .filter((f) => !setB.has(token(f)))
      .map((f) => f.name)
      .sort()
    // A number range and a date range share names, not meaning.
    if (differing.length > a.fields.length / 2) return undefined
    return {
      ...base,
      tier: 'likely',
      score: 0.9,
      reason: 'fields',
      evidence: [`same field names; types differ for ${list(differing)}`],
    }
  }
  if (shared.length === small && small / large >= TYPE_THRESHOLDS.subsetRatio) {
    const [smaller, larger] = setA.size < setB.size ? [a, b] : [b, a]
    const smallSet = smaller === a ? setA : setB
    const extra = larger.fields.filter((f) => !smallSet.has(token(f))).map((f) => f.name)
    return {
      ...base,
      tier: 'likely',
      score: Math.round((small / large) * 100) / 100,
      reason: 'subset',
      evidence: [`every field of ${smaller.name} is in ${larger.name}, which adds ${list(extra)}`],
    }
  }
  const jaccard = shared.length / (setA.size + setB.size - shared.length)
  if (small >= TYPE_THRESHOLDS.minDefiniteFields && jaccard >= TYPE_THRESHOLDS.similar) {
    return {
      ...base,
      tier: 'likely',
      score: Math.round(jaccard * 100) / 100,
      reason: 'similar',
      evidence: [
        `${shared.length} of ${large} fields in common: ${list(shared.map(names).sort())}`,
      ],
    }
  }
  return undefined
}

function namesOf(entry: TypeEntry): Set<string> {
  return new Set(entry.fields.map((f) => f.name))
}

/**
 * Share of the smaller shingle set found in the larger, derived from the
 * Jaccard estimate: |A ∩ B| = J / (1 + J) × (|A| + |B|). Unlike Jaccard, it
 * does not punish one side for having extra lines, such as an added guard.
 */
export function containment(jaccard: number, sizeA: number, sizeB: number): number {
  const smaller = Math.min(sizeA, sizeB)
  if (smaller === 0) return 0
  return Math.min(1, ((jaccard / (1 + jaccard)) * (sizeA + sizeB)) / smaller)
}

/** Supporting evidence from props, parameters, hooks and rendered elements. */
function detail(a: InventoryEntry, b: InventoryEntry): string[] {
  const evidence: string[] = []
  if (a.kind === 'component' && b.kind === 'component') {
    if (a.fp.skeleton !== undefined && a.fp.skeleton !== '' && a.fp.skeleton === b.fp.skeleton) {
      evidence.push(`same element tree: ${a.fp.skeleton}`)
    } else {
      const shared = intersect(
        a.elements.filter((e) => /^[A-Z]/.test(e)),
        b.elements.filter((e) => /^[A-Z]/.test(e)),
      )
      if (shared.length > 0) evidence.push(`both render ${list(shared)}`)
    }
    const propsA = a.props.map((p) => p.name)
    const propsB = b.props.map((p) => p.name)
    if (propsA.length > 0 && sameSet(propsA, propsB)) evidence.push(`same props: ${list(propsA)}`)
    else if (propsA.length > 0 && propsA.length === propsB.length) {
      evidence.push(`same number of props (${propsA.length})`)
    }
  } else if (a.kind !== 'component' && b.kind !== 'component') {
    if (a.kind === 'type' || b.kind === 'type') return evidence
    if (a.params.length === b.params.length && a.params.length > 0) {
      evidence.push(`same number of parameters (${a.params.length})`)
    }
  }
  if (a.kind === 'type' || b.kind === 'type') return evidence
  const hooks = intersect(a.hooks, b.hooks).filter((h) => !BUILTIN_HOOKS.has(h))
  if (hooks.length > 0) evidence.push(`both call ${list(hooks)}`)
  const names = intersect(a.fp.vocab, b.fp.vocab)
    .filter((v) => /^[A-Za-z_]/.test(v) && !BUILTIN_HOOKS.has(v) && !/^[a-z]+$/.test(v))
    .filter((v) => !hooks.includes(v))
  if (names.length > 0 && a.kind !== 'component') evidence.push(`both use ${list(names)}`)
  return evidence
}

const BUILTIN_HOOKS = new Set(['useState', 'useEffect', 'useMemo', 'useCallback', 'useRef'])

function isOwnDeclaration(a: string, b: string): boolean {
  const stem = (f: string) => f.replace(/\.d\.ts$/, '').replace(/\.[cm]?[jt]sx?$/, '')
  return a.endsWith('.d.ts') !== b.endsWith('.d.ts') && stem(a) === stem(b)
}

function within(file: string, dir: string): boolean {
  return dir === '' || file.startsWith(`${dir}/`)
}

function intersect(a: readonly string[], b: readonly string[]): string[] {
  const set = new Set(b)
  return [...new Set(a)].filter((x) => set.has(x)).sort()
}

function sameSet(a: readonly string[], b: readonly string[]): boolean {
  const sa = new Set(a)
  const sb = new Set(b)
  return sa.size === sb.size && [...sa].every((x) => sb.has(x))
}

export function list(items: readonly string[], max = 4): string {
  return items.length <= max
    ? items.join(', ')
    : `${items.slice(0, max).join(', ')} and ${items.length - max} more`
}

/**
 * Finds candidate pairs through shared buckets (exact hash, loose hash, LSH
 * bands) so no pair is compared unless it already shares something.
 */
export class MatchIndex {
  readonly #entries: InventoryEntry[]
  readonly #buckets = new Map<string, InventoryEntry[]>()
  readonly #options: MatchOptions

  constructor(entries: readonly InventoryEntry[], options: MatchOptions = {}) {
    this.#options = options
    this.#entries = entries
      .filter(isMatchable)
      .sort((x, y) => (x.id < y.id ? -1 : x.id > y.id ? 1 : 0))
    for (const entry of this.#entries) {
      for (const key of bucketKeys(entry)) {
        let bucket = this.#buckets.get(key)
        if (bucket === undefined) {
          bucket = []
          this.#buckets.set(key, bucket)
        }
        bucket.push(entry)
      }
    }
  }

  get size(): number {
    return this.#entries.length
  }

  /** Matches for one item, which need not be in the index. Strongest first. */
  matchesFor(entry: InventoryEntry): Match[] {
    const seen = new Set<string>([entry.id])
    const matches: Match[] = []
    for (const key of bucketKeys(entry)) {
      for (const other of this.#buckets.get(key) ?? []) {
        if (seen.has(other.id)) continue
        seen.add(other.id)
        const match = compare(entry, other, this.#options)
        if (match !== undefined) matches.push(match)
      }
    }
    return matches.sort(byStrength)
  }

  /** Every matching pair in the index, strongest first. */
  all(): Match[] {
    const pairs = new Set<string>()
    const matches: Match[] = []
    const consider = (x: InventoryEntry, y: InventoryEntry) => {
      const key = x.id < y.id ? `${x.id}\0${y.id}` : `${y.id}\0${x.id}`
      if (pairs.has(key)) return
      pairs.add(key)
      const match = compare(x, y, this.#options)
      if (match !== undefined) matches.push(match)
    }
    for (const bucket of this.#buckets.values()) {
      if (bucket.length < 2) continue
      if (bucket.length <= BUCKET_PAIR_LIMIT) {
        for (let i = 0; i < bucket.length; i += 1) {
          for (let j = i + 1; j < bucket.length; j += 1) consider(bucket[i]!, bucket[j]!)
        }
      } else {
        for (let j = 1; j < bucket.length; j += 1) consider(bucket[0]!, bucket[j]!)
      }
    }
    return matches.sort(byStrength)
  }
}

function bucketKeys(entry: InventoryEntry): string[] {
  const { kind, fp } = entry
  return [
    `${kind}:e:${fp.exact}`,
    `${kind}:l:${fp.loose}`,
    ...bandKeys(fp.signature).map((k) => `${kind}:b:${k}`),
  ]
}

const TIER_RANK: Record<Tier, number> = { definite: 0, likely: 1 }

export function byStrength(x: Match, y: Match): number {
  return (
    TIER_RANK[x.tier] - TIER_RANK[y.tier] ||
    y.score - x.score ||
    (x.a < y.a ? -1 : x.a > y.a ? 1 : 0) ||
    (x.b < y.b ? -1 : x.b > y.b ? 1 : 0)
  )
}
