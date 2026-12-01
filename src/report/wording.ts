import type { InventoryEntry } from '../inventory/inventory.js'
import { type Match, list } from '../match/match.js'

/** A match seen from one side: `other` is the existing item it is compared with. */
export interface Related {
  match: Match
  other: InventoryEntry
}

/**
 * The first line of a finding: what `subject` rebuilds, in words. `where`
 * formats the other item's location, placed right after its name.
 */
export function headline(
  m: Related,
  subject: InventoryEntry,
  where = (loc: string) => `(${loc})`,
): string {
  const location = where(`${m.other.file}:${m.other.line}`)
  const other = location === '' ? m.other.name : `${m.other.name} ${location}`
  const { match } = m
  if (match.reason === 'endpoint') {
    return match.evidence.some((e) => e.endsWith('is itself a client of it'))
      ? `also wraps ${match.endpoint}, like ${other}`
      : `calls ${match.endpoint}, which ${other} already wraps`
  }
  if (subject.kind === 'type' && m.other.kind === 'type') {
    const word = subject.shape === 'union' ? 'members' : 'fields'
    switch (match.reason) {
      case 'renamed':
        return match.tier === 'definite'
          ? `same ${subject.shape === 'union' ? 'members' : 'shape'} as ${other}`
          : `same ${word} as ${other}, but only ${subject.fields.length}`
      case 'fields':
        return `same field names as ${other}, with different types`
      case 'subset': {
        if (subject.fields.length < m.other.fields.length) {
          return `a subset of the fields of ${other}`
        }
        const known = new Set(m.other.fields.map((f) => f.name))
        const extra = subject.fields.filter((f) => !known.has(f.name)).map((f) => f.name)
        return `every field of ${other}, plus ${list(extra)}`
      }
      default:
        return `${Math.round(match.score * 100)}% of fields shared with ${other}`
    }
  }
  switch (match.reason) {
    case 'renamed':
      return match.tier === 'definite'
        ? `same behaviour as ${other}`
        : `same code as ${other}, but only a few lines`
    case 'text':
      return `same code as ${other} apart from the visible text`
    case 'literals':
      return `same structure as ${other}; only literal values differ`
    default:
      return `${Math.round(match.score * 100)}% match with ${other}`
  }
}

/** Evidence lines that add to the headline (some first lines only repeat it). */
export function extraEvidence(match: Match): string[] {
  if (match.kind === 'type' && match.reason !== 'subset') return match.evidence
  if (match.reason === 'similar') return match.evidence
  return match.evidence.slice(1)
}
