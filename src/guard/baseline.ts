import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Match, Tier } from '../match/match.js'

export const BASELINE_FORMAT = 1

export interface BaselinePair {
  a: string
  b: string
  tier: Tier
}

export interface Baseline {
  format: number
  pairs: BaselinePair[]
}

/**
 * Known duplicates, recorded so they do not fail guard on the day it is
 * adopted. Keyed by the two item ids, not by fingerprints: editing either
 * item keeps it known. A pair that grows from likely to definite is reported
 * again, since it got worse.
 */
export class BaselineIndex {
  readonly #pairs = new Map<string, Tier>()
  readonly #items = new Set<string>()

  constructor(baseline?: Baseline) {
    for (const pair of baseline?.pairs ?? []) {
      this.#pairs.set(key(pair.a, pair.b), pair.tier)
      this.#items.add(pair.a)
      this.#items.add(pair.b)
    }
  }

  /** Whether the item appears in any known pair. */
  knows(id: string): boolean {
    return this.#items.has(id)
  }

  get size(): number {
    return this.#pairs.size
  }

  covers(a: string, b: string, tier: Tier): boolean {
    const known = this.#pairs.get(key(a, b))
    return known !== undefined && (known === 'definite' || tier === 'likely')
  }
}

function key(a: string, b: string): string {
  return a < b ? `${a}\0${b}` : `${b}\0${a}`
}

export class BaselineError extends Error {}

export async function readBaseline(root: string, file: string): Promise<Baseline | undefined> {
  let text: string
  try {
    text = await readFile(join(root, file), 'utf8')
  } catch {
    return undefined
  }
  let raw: Partial<Baseline>
  try {
    raw = JSON.parse(text) as Partial<Baseline>
  } catch (error) {
    throw new BaselineError(`${file} is not valid JSON: ${(error as Error).message}`)
  }
  if (raw.format !== BASELINE_FORMAT || !Array.isArray(raw.pairs)) {
    throw new BaselineError(
      `${file} is not a reuse baseline (format ${BASELINE_FORMAT}); recreate it with --update-baseline`,
    )
  }
  return { format: BASELINE_FORMAT, pairs: raw.pairs }
}

/** Deterministic: sorted, no timestamps, so regenerating an unchanged repo changes nothing. */
export function baselineFrom(matches: readonly Match[]): Baseline {
  const pairs = matches
    .map((m) => ({ a: m.a, b: m.b, tier: m.tier }))
    .sort((x, y) => (x.a < y.a ? -1 : x.a > y.a ? 1 : x.b < y.b ? -1 : x.b > y.b ? 1 : 0))
  return { format: BASELINE_FORMAT, pairs }
}

export async function writeBaseline(root: string, file: string, baseline: Baseline): Promise<void> {
  await writeFile(join(root, file), `${JSON.stringify(baseline, null, 2)}\n`)
}
