import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Tier } from '../match/match.js'

export const CONFIG_FILE = 'reuse-lens.config.json'

export type FailOn = Tier | 'never'

/** An accepted duplicate. Ids are '<file>#<name>'; `*` matches within a path segment, `**` across. */
export interface AllowRule {
  /** The new or changed item. */
  item: string
  /** The existing item it may duplicate; any item when left out. */
  with?: string
  reason: string
}

export interface JudgeConfig {
  /** 'none' (the default) never sends anything; 'anthropic' asks Claude about likely findings. */
  provider: 'none' | 'anthropic'
  model?: string
  /** Most pairs judged in one run. Default 20. */
  maxPairs: number
}

export const DEFAULT_JUDGE: JudgeConfig = { provider: 'none', maxPairs: 20 }

export interface ReuseConfig {
  /** Lowest tier that fails guard. Default: definite. */
  failOn: FailOn
  /** Extra ignore patterns for the index (gitignore syntax). */
  exclude: string[]
  allow: AllowRule[]
  /** Baseline file, relative to the root. */
  baseline: string
  judge: JudgeConfig
}

export const DEFAULT_BASELINE = 'reuse-lens-baseline.json'

export const DEFAULT_CONFIG: ReuseConfig = {
  failOn: 'definite',
  exclude: [],
  allow: [],
  baseline: DEFAULT_BASELINE,
  judge: DEFAULT_JUDGE,
}

export class ConfigError extends Error {}

const KNOWN_KEYS = new Set(['$schema', 'failOn', 'exclude', 'allow', 'baseline', 'judge'])

/**
 * Reads reuse-lens.config.json from the root. The file is optional; when present
 * it is validated strictly, because a typo in an allow rule would otherwise
 * silently stop suppressing (or start suppressing) findings.
 */
export async function loadConfig(root: string): Promise<{ config: ReuseConfig; found: boolean }> {
  let text: string
  try {
    text = await readFile(join(root, CONFIG_FILE), 'utf8')
  } catch {
    return { config: DEFAULT_CONFIG, found: false }
  }
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch (error) {
    throw new ConfigError(`${CONFIG_FILE} is not valid JSON: ${(error as Error).message}`)
  }
  return { config: parseConfig(raw), found: true }
}

export function parseConfig(raw: unknown): ReuseConfig {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new ConfigError(`${CONFIG_FILE} must contain an object`)
  }
  const obj = raw as Record<string, unknown>
  for (const key of Object.keys(obj)) {
    if (!KNOWN_KEYS.has(key)) {
      throw new ConfigError(
        `${CONFIG_FILE}: unknown key "${key}" (expected failOn, exclude, allow, baseline, judge)`,
      )
    }
  }
  const config: ReuseConfig = { ...DEFAULT_CONFIG, allow: [], exclude: [] }

  if (obj.failOn !== undefined) {
    if (obj.failOn !== 'definite' && obj.failOn !== 'likely' && obj.failOn !== 'never') {
      throw new ConfigError(`${CONFIG_FILE}: failOn must be "definite", "likely" or "never"`)
    }
    config.failOn = obj.failOn
  }
  if (obj.exclude !== undefined) {
    if (!Array.isArray(obj.exclude) || obj.exclude.some((p) => typeof p !== 'string')) {
      throw new ConfigError(`${CONFIG_FILE}: exclude must be a list of patterns`)
    }
    config.exclude = obj.exclude as string[]
  }
  if (obj.baseline !== undefined) {
    if (typeof obj.baseline !== 'string' || obj.baseline === '') {
      throw new ConfigError(`${CONFIG_FILE}: baseline must be a file path`)
    }
    config.baseline = obj.baseline
  }
  if (obj.judge !== undefined) {
    const j = obj.judge as Record<string, unknown>
    if (typeof j !== 'object' || j === null || Array.isArray(j)) {
      throw new ConfigError(`${CONFIG_FILE}: judge must be an object`)
    }
    for (const key of Object.keys(j)) {
      if (!['provider', 'model', 'maxPairs'].includes(key)) {
        throw new ConfigError(
          `${CONFIG_FILE}: unknown judge key "${key}" (expected provider, model, maxPairs)`,
        )
      }
    }
    if (j.provider !== undefined && j.provider !== 'none' && j.provider !== 'anthropic') {
      throw new ConfigError(`${CONFIG_FILE}: judge.provider must be "none" or "anthropic"`)
    }
    if (j.model !== undefined && (typeof j.model !== 'string' || j.model === '')) {
      throw new ConfigError(`${CONFIG_FILE}: judge.model must be a model id`)
    }
    if (j.maxPairs !== undefined && (!Number.isInteger(j.maxPairs) || (j.maxPairs as number) < 0)) {
      throw new ConfigError(`${CONFIG_FILE}: judge.maxPairs must be a whole number`)
    }
    config.judge = {
      provider: (j.provider as JudgeConfig['provider'] | undefined) ?? 'none',
      maxPairs: (j.maxPairs as number | undefined) ?? DEFAULT_JUDGE.maxPairs,
      ...(j.model !== undefined ? { model: j.model as string } : {}),
    }
  }
  if (obj.allow !== undefined) {
    if (!Array.isArray(obj.allow)) throw new ConfigError(`${CONFIG_FILE}: allow must be a list`)
    obj.allow.forEach((rule: unknown, i: number) => {
      const where = `${CONFIG_FILE}: allow[${i}]`
      if (typeof rule !== 'object' || rule === null)
        throw new ConfigError(`${where} must be an object`)
      const r = rule as Record<string, unknown>
      if (typeof r.item !== 'string' || r.item === '') {
        throw new ConfigError(`${where} needs "item", e.g. "src/hooks/useDelay.ts#useDelay"`)
      }
      if (r.with !== undefined && (typeof r.with !== 'string' || r.with === '')) {
        throw new ConfigError(`${where}: "with" must be an item id or pattern`)
      }
      if (typeof r.reason !== 'string' || r.reason.trim() === '') {
        throw new ConfigError(`${where} needs a "reason"`)
      }
      config.allow.push({
        item: r.item,
        ...(r.with !== undefined ? { with: r.with as string } : {}),
        reason: r.reason.trim(),
      })
    })
  }
  return config
}

/** Turns an id pattern into a RegExp: `**` spans directories, `*` stays within one segment. */
export function idPattern(pattern: string): RegExp {
  let source = ''
  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i]!
    if (ch === '*' && pattern[i + 1] === '*') {
      source += '.*'
      i += 1
    } else if (ch === '*') {
      source += '[^/#]*'
    } else {
      source += ch.replace(/[.+?^${}()|[\]\\]/g, '\\$&')
    }
  }
  return new RegExp(`^${source}$`)
}

/** The rule that allows `item` to duplicate `other`, if any. */
export function findAllowRule(
  rules: readonly AllowRule[],
  item: string,
  other: string,
): AllowRule | undefined {
  return rules.find(
    (rule) =>
      matchesId(rule.item, item) && (rule.with === undefined || matchesId(rule.with, other)),
  )
}

function matchesId(pattern: string, id: string): boolean {
  // A pattern without '#' names files: it covers every item in them.
  const target = pattern.includes('#') ? id : id.slice(0, id.indexOf('#'))
  return pattern.includes('*') ? idPattern(pattern).test(target) : pattern === target
}
