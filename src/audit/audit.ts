import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { ItemKind } from '../extract/items.js'
import { type AllowRule, findAllowRule } from '../guard/config.js'
import { findIgnore } from '../guard/ignore.js'
import type { RepoIndex } from '../index/build.js'
import { type InventoryEntry, buildInventory } from '../inventory/inventory.js'
import type { JudgeOutcome } from '../judge/run.js'
import { EndpointIndex } from '../match/endpoints.js'
import { type Match, MatchIndex, type Tier, byStrength } from '../match/match.js'

export const AUDIT_FORMAT = 1

/** Likely duplicates need judgement, so they count at this weight in lines saved and the score. */
export const LIKELY_WEIGHT = 0.5

export interface ClusterMember {
  item: InventoryEntry
  /** Lines it spans: what consolidating it would remove. */
  lines: number
  /** Its match with the cluster's keeper. */
  match: Match
  /** The judge's answer, when it ran on this member (likely members of listed clusters only). */
  judge?: JudgeOutcome
}

/** Items that rebuild one another, around the one to keep. */
export interface Cluster {
  kind: ItemKind
  /** The member to keep: the most used, then exported, then the shallowest path. */
  keeper: InventoryEntry
  /** Every other member, strongest match first; each matches the keeper directly. */
  members: ClusterMember[]
  linesSaved: { definite: number; likely: number }
  /** Ranking value: definite lines plus likely lines at LIKELY_WEIGHT. */
  value: number
}

/** Raw calls to an endpoint that an existing client already wraps. */
export interface EndpointGroup {
  client: InventoryEntry
  endpoint: string
  callers: { item: InventoryEntry; match: Match }[]
}

export interface Audit {
  format: number
  /** 0 to 100: share of item lines that is not duplicated, likely duplicates at half weight. */
  score: number
  totals: {
    items: number
    /** Lines in all components, hooks, utilities and types. */
    lines: number
    duplicateLines: { definite: number; likely: number }
    /** Weighted duplicate lines as a share of all lines, 0 to 1. */
    duplicatedShare: number
    matches: { definite: number; likely: number }
    /** Pairs left out because a config rule or an ignore comment accepts them. */
    allowed: number
  }
  clusters: Cluster[]
  endpoints: EndpointGroup[]
}

export interface AuditOptions {
  allow?: readonly AllowRule[]
  kind?: ItemKind
}

/**
 * The whole repo's duplication, clustered and ranked.
 *
 * Clusters are stars: each member matches the keeper directly, so a chain
 * of loose resemblances (A like B, B like C) never joins A and C. Keepers
 * are taken most-used first. Definite matches are clustered first, so a
 * definite cluster is never split by a likely one; likely members join
 * afterwards.
 */
export async function buildAudit(index: RepoIndex, options: AuditOptions = {}): Promise<Audit> {
  const inventory = buildInventory(index)
  const items = inventory.items.filter((i) => options.kind === undefined || i.kind === options.kind)
  const byId = new Map(items.map((i) => [i.id, i]))
  const matchOptions = { vendoredDirs: index.vendoredDirs }

  const rawStructural = new MatchIndex(items, matchOptions).all()
  const rawEndpoints = new EndpointIndex(items).all()
  const accepted = await acceptance(index.root, options.allow ?? [], byId, [
    ...rawStructural,
    ...rawEndpoints,
  ])
  let allowed = 0
  const keep = (m: Match): boolean => {
    if (accepted(m)) {
      allowed += 1
      return false
    }
    return true
  }
  const structural = rawStructural.filter(keep)
  const endpointMatches = rawEndpoints.filter(keep)

  const clusters = clusterMatches(structural, byId)
  const endpoints = groupEndpoints(endpointMatches, byId)

  const lines = items.reduce((sum, i) => sum + span(i), 0)
  const duplicateLines = { definite: 0, likely: 0 }
  for (const c of clusters) {
    duplicateLines.definite += c.linesSaved.definite
    duplicateLines.likely += c.linesSaved.likely
  }
  const weighted = duplicateLines.definite + LIKELY_WEIGHT * duplicateLines.likely
  const share = lines === 0 ? 0 : Math.min(1, weighted / lines)
  const all = [...structural, ...endpointMatches]

  return {
    format: AUDIT_FORMAT,
    score: share === 0 ? 100 : Math.min(99, Math.floor(100 * (1 - share))),
    totals: {
      items: items.length,
      lines,
      duplicateLines,
      duplicatedShare: Math.round(share * 10000) / 10000,
      matches: {
        definite: all.filter((m) => m.tier === 'definite').length,
        likely: all.filter((m) => m.tier === 'likely').length,
      },
      allowed,
    },
    clusters,
    endpoints,
  }
}

export function span(item: InventoryEntry): number {
  return item.endLine - item.line + 1
}

/** Best keeper first: most used, exported, shallowest path, then id. */
function keeperOrder(a: InventoryEntry, b: InventoryEntry): number {
  return (
    b.usedBy - a.usedBy ||
    Number(b.exported) - Number(a.exported) ||
    a.file.split('/').length - b.file.split('/').length ||
    (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  )
}

export function clusterMatches(
  matches: readonly Match[],
  byId: ReadonlyMap<string, InventoryEntry>,
): Cluster[] {
  const adjacency = new Map<string, Match[]>()
  for (const m of matches) {
    for (const id of [m.a, m.b]) {
      const list = adjacency.get(id)
      if (list === undefined) adjacency.set(id, [m])
      else list.push(m)
    }
  }
  const order = [...adjacency.keys()].map((id) => byId.get(id)!).sort(keeperOrder)
  const assigned = new Map<string, string>() // member id -> keeper id
  const stars = new Map<string, ClusterMember[]>()

  for (const tier of ['definite', 'likely'] as const) {
    for (const keeper of order) {
      const role = assigned.get(keeper.id)
      // A member of someone else's cluster cannot keep its own.
      if (role !== undefined && role !== keeper.id) continue
      const joining: ClusterMember[] = []
      for (const m of [...adjacency.get(keeper.id)!].sort(byStrength)) {
        if (tier === 'definite' && m.tier !== 'definite') continue
        const otherId = m.a === keeper.id ? m.b : m.a
        if (assigned.has(otherId)) continue
        // Keepers are visited best first, so an unassigned neighbour never outranks this one.
        const other = byId.get(otherId)!
        assigned.set(otherId, keeper.id)
        joining.push({ item: other, lines: span(other), match: m })
      }
      if (joining.length === 0) continue
      assigned.set(keeper.id, keeper.id)
      const list = stars.get(keeper.id)
      if (list === undefined) stars.set(keeper.id, joining)
      else list.push(...joining)
    }
  }

  const clusters: Cluster[] = []
  for (const [keeperId, members] of stars) {
    const keeper = byId.get(keeperId)!
    members.sort((x, y) => byStrength(x.match, y.match))
    const linesSaved = { definite: 0, likely: 0 }
    for (const m of members) linesSaved[m.match.tier] += m.lines
    clusters.push({
      kind: keeper.kind,
      keeper,
      members,
      linesSaved,
      value: linesSaved.definite + LIKELY_WEIGHT * linesSaved.likely,
    })
  }
  return clusters.sort(
    (x, y) =>
      y.value - x.value ||
      y.members.length - x.members.length ||
      (x.keeper.id < y.keeper.id ? -1 : 1),
  )
}

function groupEndpoints(
  matches: readonly Match[],
  byId: ReadonlyMap<string, InventoryEntry>,
): EndpointGroup[] {
  const groups = new Map<string, EndpointGroup>()
  for (const m of matches) {
    if (m.existing === undefined || m.endpoint === undefined) continue
    const client = byId.get(m.existing)
    const callerId = m.a === m.existing ? m.b : m.a
    const caller = byId.get(callerId)
    if (client === undefined || caller === undefined) continue
    const key = `${client.id}\0${m.endpoint}`
    let group = groups.get(key)
    if (group === undefined) {
      group = { client, endpoint: m.endpoint, callers: [] }
      groups.set(key, group)
    }
    group.callers.push({ item: caller, match: m })
  }
  const list = [...groups.values()]
  for (const g of list) g.callers.sort((x, y) => byStrength(x.match, y.match))
  const definite = (g: EndpointGroup) => g.callers.filter((c) => c.match.tier === 'definite').length
  return list.sort(
    (x, y) =>
      definite(y) - definite(x) ||
      y.callers.length - x.callers.length ||
      (x.client.id < y.client.id ? -1 : 1),
  )
}

/**
 * Pairs the repo has accepted: a config allow rule, or an ignore comment on
 * either item. The baseline is not applied: an audit shows everything.
 */
async function acceptance(
  root: string,
  rules: readonly AllowRule[],
  byId: ReadonlyMap<string, InventoryEntry>,
  matches: readonly Match[],
): Promise<(m: Match) => boolean> {
  const ignoredIds = new Set<string>()
  const fileLines = new Map<string, string[]>()
  const involved = new Set(matches.flatMap((m) => [m.a, m.b]))
  // Only files with an item in some match can matter.
  const files = new Set(
    [...involved].map((id) => byId.get(id)?.file).filter((f) => f !== undefined),
  )
  for (const file of files) {
    let text: string
    try {
      text = await readFile(join(root, file), 'utf8')
    } catch {
      continue
    }
    if (!text.includes('reuse-ignore')) continue
    fileLines.set(file, text.split(/\r?\n/))
  }
  for (const id of involved) {
    const item = byId.get(id)
    const lines = item === undefined ? undefined : fileLines.get(item.file)
    if (item === undefined || lines === undefined) continue
    const directive = findIgnore(lines, item.line)
    if (directive !== undefined && 'reason' in directive) ignoredIds.add(id)
  }
  return (m: Match) =>
    ignoredIds.has(m.a) ||
    ignoredIds.has(m.b) ||
    findAllowRule(rules, m.a, m.b) !== undefined ||
    findAllowRule(rules, m.b, m.a) !== undefined
}

export type { Tier }
