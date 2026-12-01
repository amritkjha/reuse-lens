import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { extractFacts } from '../extract/facts.js'
import type { RepoIndex } from '../index/build.js'
import { type InventoryEntry, buildInventory } from '../inventory/inventory.js'
import { type JudgeOutcome, type PairToJudge, isVerdict, pairKey } from '../judge/run.js'
import { EndpointIndex } from '../match/endpoints.js'
import { type Match, MatchIndex, type Tier, byStrength, isMatchable, list } from '../match/match.js'
import { mapLimit } from '../util/concurrency.js'
import type { BaselineIndex } from './baseline.js'
import { type AllowRule, type FailOn, findAllowRule } from './config.js'
import { type ChangeSource, changedFiles, showFile } from './git.js'
import { findIgnore } from './ignore.js'

export type GuardTarget =
  | { kind: 'files'; files: string[] }
  | { kind: 'all' }
  | { kind: 'changes'; source: ChangeSource }

/** new: not in the base version; changed: its code differs from the base; listed: named or --all. */
export type ItemStatus = 'new' | 'changed' | 'listed'

export interface Allowance {
  by: 'comment' | 'config' | 'baseline'
  reason: string
}

export interface FindingMatch {
  match: Match
  other: InventoryEntry
  allowed?: Allowance
}

export interface Finding {
  item: InventoryEntry
  status: ItemStatus
  /** Strongest tier among matches that are not allowed; of all matches when every one is. */
  tier: Tier
  blocking: boolean
  /** Strongest first. */
  matches: FindingMatch[]
  /** Set when every match is allowed. */
  allowed?: Allowance
  suggestion: string
  /** The judge's answer for the top match, when the judge ran on it. */
  judge?: JudgeOutcome
  /** The judge found the two only look alike; shown with --verbose, counted apart. */
  dismissed?: boolean
}

export interface GuardRun {
  index: RepoIndex
  target: GuardTarget
  failOn: FailOn
  allow?: readonly AllowRule[]
  baseline?: BaselineIndex
}

export interface GuardResult {
  /** Files looked at, after filtering to indexed source files. */
  files: string[]
  /** Items checked: new or changed ones in a diff, every item otherwise. */
  checked: number
  /** Of the checked items, how many are new and how many changed (diffs only). */
  statuses: Record<ItemStatus, number>
  findings: Finding[]
  /** Problems worth showing that do not stop the run, such as an ignore comment with no reason. */
  warnings: string[]
  failOn: FailOn
  /** Commit the diff was taken against, when there was one. */
  baseCommit?: string
  blocking: number
  warned: number
  allowed: number
  /** Likely findings the judge found to be only lookalikes. */
  dismissed: number
}

/** Parallel `git show` processes when reading base versions. */
const GIT_CONCURRENCY = 16

const TIER_RANK: Record<Tier, number> = { definite: 0, likely: 1 }

export function isBlocking(tier: Tier, failOn: FailOn): boolean {
  return failOn !== 'never' && TIER_RANK[tier] <= TIER_RANK[failOn]
}

export async function runGuard(run: GuardRun): Promise<GuardResult> {
  const { index } = run
  const root = index.root
  const inventory = buildInventory(index)
  const matchIndex = new MatchIndex(inventory.items, { vendoredDirs: index.vendoredDirs })
  const endpointIndex = new EndpointIndex(inventory.items)
  const warnings: string[] = []

  // 1. Which items to check, and why.
  const selection = await select(run.target, root, index, inventory.items, warnings)

  // 2. Every pair touching a checked item, once, under the side that is more
  // likely the newcomer: the one the reader should change.
  const status = new Map(selection.items.map((s) => [s.item.id, s.status]))
  const byId = new Map(inventory.items.map((i) => [i.id, i]))
  const pairs = new Map<string, Match>()
  for (const { item } of selection.items) {
    // Structural matches first: on a tie they win, being the more specific finding.
    for (const match of [...matchIndex.matchesFor(item), ...endpointIndex.matchesFor(item)]) {
      const key = `${match.a}\0${match.b}`
      const previous = pairs.get(key)
      if (previous === undefined || byStrength(match, previous) < 0) pairs.set(key, match)
    }
  }
  const grouped = new Map<string, FindingMatch[]>()
  for (const match of pairs.values()) {
    const a = byId.get(match.a)
    const b = byId.get(match.b)
    if (a === undefined || b === undefined) continue
    // An endpoint match belongs to the caller, never to the existing client.
    const subjectIsA =
      match.existing !== undefined
        ? match.existing === b.id
        : newcomer(a, b, status, run.baseline) === a
    const [subject, other] = subjectIsA ? [a, b] : [b, a]
    if (!status.has(subject.id)) continue
    const list = grouped.get(subject.id)
    if (list === undefined) grouped.set(subject.id, [{ match, other }])
    else list.push({ match, other })
  }

  const lines = new Map<string, string[]>()
  const findings: Finding[] = []
  for (const { item, status: itemStatus } of selection.items) {
    const matches = grouped.get(item.id)
    if (matches === undefined) continue

    // 3. Suppression: an ignore comment covers the item, config and baseline cover pairs.
    let fileLines = lines.get(item.file)
    if (fileLines === undefined) {
      fileLines = await readLines(join(root, item.file))
      lines.set(item.file, fileLines)
    }
    const directive = findIgnore(fileLines, item.line)
    if (directive !== undefined && 'missingReason' in directive) {
      warnings.push(
        `${item.file}:${item.line}: reuse-ignore above ${item.name} has no reason, so it is not applied`,
      )
    }
    for (const m of matches) {
      const allowed = allowance(m, item, run, directive)
      if (allowed !== undefined) m.allowed = allowed
    }
    // Open matches first, strongest first within each group; on a tie, the
    // better thing to reuse: exported, then most used.
    matches.sort(
      (x, y) =>
        Number(x.allowed !== undefined) - Number(y.allowed !== undefined) ||
        TIER_RANK[x.match.tier] - TIER_RANK[y.match.tier] ||
        y.match.score - x.match.score ||
        Number(y.other.exported) - Number(x.other.exported) ||
        y.other.usedBy - x.other.usedBy ||
        byStrength(x.match, y.match),
    )
    const top = matches[0]!
    const allowed = top.allowed
    findings.push({
      item,
      status: itemStatus,
      tier: top.match.tier,
      blocking: allowed === undefined && isBlocking(top.match.tier, run.failOn),
      matches,
      ...(allowed !== undefined ? { allowed } : {}),
      suggestion: suggest(item, top),
    })
  }

  // Blocking first, then warnings, then allowed; by position within each group.
  const group = (f: Finding) => (f.allowed !== undefined ? 2 : f.blocking ? 0 : 1)
  findings.sort(
    (x, y) =>
      group(x) - group(y) || x.item.file.localeCompare(y.item.file) || x.item.line - y.item.line,
  )
  const active = findings.filter((f) => f.allowed === undefined)
  return {
    files: selection.files,
    checked: selection.items.length,
    statuses: {
      new: selection.items.filter((s) => s.status === 'new').length,
      changed: selection.items.filter((s) => s.status === 'changed').length,
      listed: selection.items.filter((s) => s.status === 'listed').length,
    },
    findings,
    warnings,
    failOn: run.failOn,
    ...(selection.baseCommit !== undefined ? { baseCommit: selection.baseCommit } : {}),
    blocking: active.filter((f) => f.blocking).length,
    warned: active.filter((f) => !f.blocking).length,
    allowed: findings.length - active.length,
    dismissed: 0,
  }
}

/** Likely findings the judge should look at: open, top match likely. */
export function judgeablePairs(result: GuardResult): PairToJudge[] {
  return result.findings
    .filter((f) => f.allowed === undefined && f.matches[0]?.match.tier === 'likely')
    .map((f) => ({ item: f.item, existing: f.matches[0]!.other }))
}

/**
 * Applies the judge's verdicts. It can only dismiss a likely finding
 * ("different") or annotate it; it never creates a finding or makes one block.
 */
export function applyVerdicts(
  result: GuardResult,
  verdicts: ReadonlyMap<string, JudgeOutcome>,
): GuardResult {
  for (const finding of result.findings) {
    const top = finding.matches[0]
    if (top === undefined || finding.allowed !== undefined || top.match.tier !== 'likely') continue
    const outcome = verdicts.get(pairKey(finding.item, top.other))
    if (outcome === undefined) continue
    finding.judge = outcome
    if (isVerdict(outcome) && outcome.verdict === 'different') {
      finding.dismissed = true
      finding.blocking = false
    }
  }
  const active = result.findings.filter((f) => f.allowed === undefined && f.dismissed !== true)
  return {
    ...result,
    blocking: active.filter((f) => f.blocking).length,
    warned: active.filter((f) => !f.blocking).length,
    dismissed: result.findings.filter((f) => f.dismissed === true).length,
  }
}

interface Selection {
  files: string[]
  items: { item: InventoryEntry; status: ItemStatus }[]
  baseCommit?: string
}

async function select(
  target: GuardTarget,
  root: string,
  index: RepoIndex,
  items: readonly InventoryEntry[],
  warnings: string[],
): Promise<Selection> {
  const byFile = new Map<string, InventoryEntry[]>()
  for (const item of items) {
    if (!isMatchable(item) && (item.kind === 'type' || item.calls.length === 0)) continue
    const list = byFile.get(item.file)
    if (list === undefined) byFile.set(item.file, [item])
    else list.push(item)
  }

  if (target.kind === 'all') {
    return {
      files: [...byFile.keys()].sort(),
      items: [...byFile.values()].flat().map((item) => ({ item, status: 'listed' as const })),
    }
  }

  if (target.kind === 'files') {
    const files: string[] = []
    const selected: Selection['items'] = []
    for (const file of target.files) {
      if (!index.files.has(file)) {
        warnings.push(`${file}: not checked (not an indexed source file, or ignored)`)
        continue
      }
      files.push(file)
      for (const item of byFile.get(file) ?? []) selected.push({ item, status: 'listed' })
    }
    return { files, items: selected }
  }

  const changes = await changedFiles(root, target.source)
  const relevant = changes.files.filter(
    // Not source, ignored, a test or story, or nothing to check in it.
    (change) => index.files.has(change.path),
  )
  const baseCommit = changes.baseCommit
  const before = await mapLimit(relevant, GIT_CONCURRENCY, async (change) =>
    change.basePath !== undefined && baseCommit !== undefined && byFile.has(change.path)
      ? showFile(root, baseCommit, change.basePath)
      : undefined,
  )
  const files: string[] = []
  const selected: Selection['items'] = []
  relevant.forEach((change, i) => {
    files.push(change.path)
    const current = byFile.get(change.path) ?? []
    const content = before[i]
    if (content === undefined) {
      for (const item of current) selected.push({ item, status: 'new' })
      return
    }
    const previous = new Map<string, string>()
    for (const item of safeItems(change.basePath!, content)) previous.set(item.name, item.fp.exact)
    for (const item of current) {
      const was = previous.get(item.name)
      if (was === undefined) selected.push({ item, status: 'new' })
      else if (was !== item.fp.exact) selected.push({ item, status: 'changed' })
    }
  })
  return {
    files,
    items: selected,
    ...(changes.baseCommit !== undefined ? { baseCommit: changes.baseCommit } : {}),
  }
}

const STATUS_RANK: Record<ItemStatus, number> = { new: 0, changed: 1, listed: 2 }

/**
 * Which side of a pair to report it under. A side that was not checked is
 * existing code. Otherwise prefer, in order: new over changed over merely
 * listed, a side the baseline has never seen, the less used side, and
 * finally the later id, so the answer is stable.
 */
function newcomer(
  a: InventoryEntry,
  b: InventoryEntry,
  status: ReadonlyMap<string, ItemStatus>,
  baseline: BaselineIndex | undefined,
): InventoryEntry {
  const sa = status.get(a.id)
  const sb = status.get(b.id)
  if (sb === undefined) return a
  if (sa === undefined) return b
  const known = (x: InventoryEntry) => Number(baseline?.knows(x.id) === true)
  const order =
    STATUS_RANK[sa] - STATUS_RANK[sb] ||
    known(a) - known(b) ||
    a.usedBy - b.usedBy ||
    (a.id > b.id ? -1 : 1)
  return order <= 0 ? a : b
}

function safeItems(path: string, content: string) {
  try {
    return extractFacts(path, content).items
  } catch {
    return [] // an unparseable base version: treat every current item as new
  }
}

function allowance(
  m: FindingMatch,
  item: InventoryEntry,
  run: GuardRun,
  directive: ReturnType<typeof findIgnore>,
): Allowance | undefined {
  if (directive !== undefined && 'reason' in directive) {
    return { by: 'comment', reason: directive.reason }
  }
  const rules = run.allow ?? []
  const rule =
    findAllowRule(rules, item.id, m.other.id) ?? findAllowRule(rules, m.other.id, item.id)
  if (rule !== undefined) return { by: 'config', reason: rule.reason }
  if (run.baseline?.covers(m.match.a, m.match.b, m.match.tier) === true) {
    return { by: 'baseline', reason: 'known before guard was adopted' }
  }
  return undefined
}

/**
 * What to do instead, worded without AI: the existing item and the API it
 * already has, so the reader (often an agent) can switch without opening it.
 */
export function suggest(item: InventoryEntry, m: { match: Match; other: InventoryEntry }): string {
  const { other, match } = m
  const exportFirst = other.exported ? '' : `export ${other.name} from ${other.file}, then `

  if (other.kind === 'type') {
    if (match.reason === 'subset' && item.kind === 'type') {
      const fromOther = new Set(other.fields.map((f) => f.name))
      if (item.fields.length < other.fields.length) {
        const picked = item.fields.map((f) => `'${f.name}'`)
        return `${exportFirst}use Pick<${other.name}, ${list(picked, 5).replace(/, /g, ' | ')}>`
      }
      const extra = item.fields.filter((f) => !fromOther.has(f.name))
      const body = extra
        .slice(0, 3)
        .map((f) => `${f.name}${f.optional ? '?' : ''}: ${f.type}`)
        .join('; ')
      return `${exportFirst}use ${other.name} & { ${body}${extra.length > 3 ? '; …' : ''} }`
    }
    return `${exportFirst}use ${other.name}`
  }

  const call =
    other.kind === 'component'
      ? `<${other.name} />`
      : `${other.name}(${other.params.map((p) => p.name).join(', ')})`
  if (match.reason === 'endpoint') return `${exportFirst}use ${call} instead of calling it directly`
  const takes =
    other.kind === 'component' && other.props.length > 0
      ? `, which takes ${list(
          other.props.map((p) => p.name),
          6,
        )}${other.restProps ? ' and more' : ''}`
      : ''
  return `${exportFirst}use ${call}${takes}`
}

async function readLines(path: string): Promise<string[]> {
  try {
    return (await readFile(path, 'utf8')).split(/\r?\n/)
  } catch {
    return []
  }
}
