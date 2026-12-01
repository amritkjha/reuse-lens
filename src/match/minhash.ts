/** Number of hash functions in a signature. Similarity resolves to steps of 1/128. */
export const SIGNATURE_SIZE = 128
/**
 * LSH banding: 42 bands of 3 rows. Two items share at least one bucket with
 * probability 1 - (1 - J^3)^42: 0.996 at J = 0.5, 0.94 at 0.4, 0.04 at 0.1.
 * Likely matches can sit near J = 0.5 once containment is counted, so recall
 * there matters more than a few extra comparisons.
 */
export const ROWS = 3
export const BANDS = Math.floor(SIGNATURE_SIZE / ROWS)

/** Fixed seeds: signatures must be identical across runs and machines. */
const SEEDS: number[] = (() => {
  const seeds: number[] = []
  let state = 0x9e3779b9
  for (let i = 0; i < SIGNATURE_SIZE; i += 1) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    seeds.push(state)
  }
  return seeds
})()

/** FNV-1a, 32-bit. */
export function fnv1a(text: string): number {
  let hash = 0x811c9dc5
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return hash >>> 0
}

/** MurmurHash3 finaliser: a cheap, well-mixed 32-bit permutation. */
function mix(value: number): number {
  let h = value >>> 0
  h ^= h >>> 16
  h = Math.imul(h, 0x85ebca6b)
  h ^= h >>> 13
  h = Math.imul(h, 0xc2b2ae35)
  h ^= h >>> 16
  return h >>> 0
}

/** Hashes of every window of `k` consecutive tokens; one hash for shorter streams. */
export function shingles(tokens: readonly string[], k: number): Set<number> {
  const set = new Set<number>()
  if (tokens.length === 0) return set
  if (tokens.length < k) {
    set.add(fnv1a(tokens.join('\u0001')))
    return set
  }
  for (let i = 0; i + k <= tokens.length; i += 1) {
    set.add(fnv1a(tokens.slice(i, i + k).join('\u0001')))
  }
  return set
}

export function minhash(set: ReadonlySet<number>): number[] {
  const signature = new Array<number>(SIGNATURE_SIZE).fill(0xffffffff)
  for (const value of set) {
    for (let i = 0; i < SIGNATURE_SIZE; i += 1) {
      const h = mix(value ^ SEEDS[i]!)
      if (h < signature[i]!) signature[i] = h
    }
  }
  return signature
}

/** Estimated Jaccard similarity of the two underlying shingle sets. */
export function similarity(a: readonly number[], b: readonly number[]): number {
  let equal = 0
  for (let i = 0; i < SIGNATURE_SIZE; i += 1) if (a[i] === b[i]) equal += 1
  return equal / SIGNATURE_SIZE
}

/** Band keys for LSH bucketing. */
export function bandKeys(signature: readonly number[]): string[] {
  const keys: string[] = []
  for (let band = 0; band < BANDS; band += 1) {
    keys.push(`${band}:${signature.slice(band * ROWS, band * ROWS + ROWS).join(',')}`)
  }
  return keys
}
