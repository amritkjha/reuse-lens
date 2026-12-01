import { join } from 'node:path'
import type { JudgeConfig } from '../guard/config.js'
import type { InventoryEntry } from '../inventory/inventory.js'
import { DEFAULT_MODEL, anthropicProvider } from './anthropic.js'
import { type Verdict, askJudge, buildRequest } from './judge.js'
import { type LLMProvider, withCache } from './provider.js'

export interface JudgeFlags {
  /** --judge / --no-judge; undefined follows the config. */
  judge?: boolean
  judgeDryRun?: boolean
}

export type JudgeOutcome = Verdict | { skipped: string } | { error: string }

export interface PairToJudge {
  item: InventoryEntry
  existing: InventoryEntry
}

/**
 * Runs the judge over likely pairs. Off unless the config or --judge turns
 * it on; --judge-dry-run prints every request instead of sending it.
 */
export class JudgeRun {
  readonly mode: 'dry-run' | 'live'
  readonly model: string
  readonly maxPairs: number
  readonly #provider: LLMProvider | undefined
  readonly #log: (line: string) => void

  private constructor(
    mode: 'dry-run' | 'live',
    model: string,
    maxPairs: number,
    provider: LLMProvider | undefined,
    log: (line: string) => void,
  ) {
    this.mode = mode
    this.model = model
    this.maxPairs = maxPairs
    this.#provider = provider
    this.#log = log
  }

  /** Undefined when the judge is off. `provider` is for tests. */
  static async create(
    config: JudgeConfig,
    flags: JudgeFlags,
    cacheDir: string,
    options: { provider?: LLMProvider; log?: (line: string) => void } = {},
  ): Promise<JudgeRun | undefined> {
    const enabled = flags.judgeDryRun === true || (flags.judge ?? config.provider !== 'none')
    if (!enabled) return undefined
    const model = config.model ?? DEFAULT_MODEL
    const log = options.log ?? ((line) => console.error(line))
    if (flags.judgeDryRun === true)
      return new JudgeRun('dry-run', model, config.maxPairs, undefined, log)
    const provider = options.provider ?? (await anthropicProvider({ model }))
    return new JudgeRun(
      'live',
      model,
      config.maxPairs,
      withCache(provider, join(cacheDir, 'judge')),
      log,
    )
  }

  /** Verdicts keyed by `${item.id}|${existing.id}`, for at most maxPairs pairs, in order. */
  async judge(root: string, pairs: readonly PairToJudge[]): Promise<Map<string, JudgeOutcome>> {
    const out = new Map<string, JudgeOutcome>()
    const chosen = pairs.slice(0, this.maxPairs)
    if (this.mode === 'dry-run') {
      this.#log(
        `reuse judge dry run: ${chosen.length} of ${pairs.length} likely pairs would be sent to ${this.model}. Nothing was sent.`,
      )
    }
    let printedSystem = false
    for (const { item, existing } of chosen) {
      const key = pairKey(item, existing)
      const request = await buildRequest(root, item, existing)
      if ('skipped' in request) {
        out.set(key, request)
        continue
      }
      if (this.mode === 'dry-run') {
        if (!printedSystem) {
          this.#log(`\n--- system prompt (sent with every request) ---\n${request.system}`)
          printedSystem = true
        }
        this.#log(`\n--- request: ${item.id} against ${existing.id} ---\n${request.prompt}`)
        continue
      }
      try {
        out.set(key, await askJudge(this.#provider!, request))
      } catch (error) {
        out.set(key, { error: (error as Error).message })
      }
    }
    if (pairs.length > chosen.length && this.mode === 'live') {
      this.#log(
        `reuse judge: judged the first ${chosen.length} of ${pairs.length} likely pairs (judge.maxPairs)`,
      )
    }
    return out
  }
}

export function pairKey(item: InventoryEntry, existing: InventoryEntry): string {
  return `${item.id}|${existing.id}`
}

export function isVerdict(outcome: JudgeOutcome | undefined): outcome is Verdict {
  return outcome !== undefined && 'verdict' in outcome
}
