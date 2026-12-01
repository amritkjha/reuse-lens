import type { InventoryEntry } from '../inventory/inventory.js'
import { EndpointIndex } from './endpoints.js'
import { type Match, MatchIndex, type MatchOptions, byStrength } from './match.js'

/**
 * Every match in the repo: structural pairs and endpoint pairs, one per pair
 * of items (the stronger, structural on a tie), strongest first.
 */
export function allMatches(
  entries: readonly InventoryEntry[],
  options: MatchOptions = {},
): Match[] {
  const pairs = new Map<string, Match>()
  const structural = new MatchIndex(entries, options).all()
  for (const match of [...structural, ...new EndpointIndex(entries).all()]) {
    const key = `${match.a}\0${match.b}`
    const previous = pairs.get(key)
    if (previous === undefined || byStrength(match, previous) < 0) pairs.set(key, match)
  }
  return [...pairs.values()].sort(byStrength)
}
