import { cp, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { parseConfig } from '../src/guard/config.js'
import { applyVerdicts, judgeablePairs, runGuard } from '../src/guard/guard.js'
import { buildIndex } from '../src/index/build.js'
import {
  DEFAULT_MODEL,
  JudgeError,
  type MessagesClient,
  anthropicProvider,
} from '../src/judge/anthropic.js'
import { MAX_SNIPPET_CHARS, VERDICT_SCHEMA, parseVerdict } from '../src/judge/judge.js'
import { type LLMProvider, withCache } from '../src/judge/provider.js'
import { JudgeRun, pairKey } from '../src/judge/run.js'
import { fixture, tempDir } from './helpers.js'

/** A provider that answers from a function and records every request. */
function fakeProvider(answer: (prompt: string) => object): LLMProvider & { prompts: string[] } {
  const prompts: string[] = []
  return {
    id: 'fake:model',
    prompts,
    async generate(request) {
      prompts.push(request.prompt)
      return JSON.stringify(answer(request.prompt))
    },
  }
}

let dir: string
let cache: { dir: string; cleanup: () => Promise<void> }

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'reuse-judge-'))
  await cp(fixture('vite-react-app'), dir, { recursive: true })
  cache = await tempDir()
})

afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
  await cache.cleanup()
})

async function guardAll() {
  return runGuard({
    index: await buildIndex(dir, { useCache: false }),
    target: { kind: 'all' },
    failOn: 'definite',
  })
}

describe('the judge in guard', () => {
  it('sees only likely findings, and only the two snippets and the question', async () => {
    const result = await guardAll()
    const pairs = judgeablePairs(result)
    expect(pairs.map((p) => `${p.item.name} ~ ${p.existing.name}`)).toEqual([
      'PlanCard ~ PricingCard',
    ])

    const provider = fakeProvider(() => ({
      verdict: 'same',
      reason: 'same card',
      suggestion: '<PricingCard />',
    }))
    const run = (await JudgeRun.create(
      parseConfig({ judge: { provider: 'anthropic' } }).judge,
      {},
      cache.dir,
      { provider },
    ))!
    await run.judge(dir, pairs)
    const [prompt] = provider.prompts
    expect(prompt).toContain('export function PricingCard(')
    expect(prompt).toContain('export function PlanCard(')
    expect(prompt).toContain('Could PlanCard reuse PricingCard')
    // Nothing else from the repo: not the hook, not other files' code.
    expect(prompt).not.toContain('useDebounce')
    expect(prompt).not.toContain('formatDate')
  })

  it('annotates a likely finding with the verdict and a suggestion', async () => {
    const result = await guardAll()
    const provider = fakeProvider(() => ({
      verdict: 'same',
      reason: 'PlanCard is PricingCard with renamed props.',
      suggestion: '<PricingCard title={planName} price={amount} variant="compact" />',
    }))
    const run = (await JudgeRun.create(parseConfig({}).judge, { judge: true }, cache.dir, {
      provider,
    }))!
    const judged = applyVerdicts(result, await run.judge(dir, judgeablePairs(result)))
    const card = judged.findings.find((f) => f.item.name === 'PlanCard')!
    expect(card.judge).toMatchObject({ verdict: 'same', by: 'fake:model' })
    expect(card.blocking).toBe(false) // the judge never makes a finding block
    expect(judged.warned).toBe(1)
    expect(judged.blocking).toBe(3) // the definite findings, untouched
  })

  it('dismisses a likely finding the judge calls different, and leaves definite ones alone', async () => {
    const result = await guardAll()
    const provider = fakeProvider(() => ({
      verdict: 'different',
      reason: 'unrelated',
      suggestion: '',
    }))
    const run = (await JudgeRun.create(parseConfig({}).judge, { judge: true }, cache.dir, {
      provider,
    }))!
    const judged = applyVerdicts(result, await run.judge(dir, judgeablePairs(result)))
    expect(judged.dismissed).toBe(1)
    expect(judged.warned).toBe(0)
    expect(judged.blocking).toBe(3)
    expect(judged.findings.find((f) => f.item.name === 'useDelay')?.judge).toBeUndefined()
  })

  it('is off unless the config or --judge turns it on, and --no-judge wins', async () => {
    const on = parseConfig({ judge: { provider: 'anthropic' } }).judge
    const off = parseConfig({}).judge
    const provider = fakeProvider(() => ({}))
    expect(await JudgeRun.create(off, {}, cache.dir, { provider })).toBeUndefined()
    expect(await JudgeRun.create(on, { judge: false }, cache.dir, { provider })).toBeUndefined()
    expect(await JudgeRun.create(off, { judge: true }, cache.dir, { provider })).toBeDefined()
  })

  it('dry run prints the exact requests and sends nothing', async () => {
    const result = await guardAll()
    const lines: string[] = []
    const provider = fakeProvider(() => {
      throw new Error('must not be called')
    })
    const run = (await JudgeRun.create(parseConfig({}).judge, { judgeDryRun: true }, cache.dir, {
      provider,
      log: (l) => lines.push(l),
    }))!
    const verdicts = await run.judge(dir, judgeablePairs(result))
    expect(verdicts.size).toBe(0)
    expect(provider.prompts).toEqual([])
    const text = lines.join('\n')
    expect(text).toContain(
      `1 of 1 likely pairs would be sent to ${DEFAULT_MODEL}. Nothing was sent.`,
    )
    expect(text).toContain('--- system prompt (sent with every request) ---')
    expect(text).toContain('Could PlanCard reuse PricingCard')
  })

  it('keeps to maxPairs, skips oversized items, and records failures without stopping', async () => {
    const result = await guardAll()
    const pair = judgeablePairs(result)[0]!
    const huge = { ...pair.item, span: { start: 0, end: MAX_SNIPPET_CHARS + 1 } }
    await writeFile(join(dir, pair.item.file), 'x'.repeat(MAX_SNIPPET_CHARS + 10))
    const failing: LLMProvider = { id: 'fake:x', generate: async () => 'not json' }
    const run = (await JudgeRun.create(
      parseConfig({ judge: { maxPairs: 2 } }).judge,
      { judge: true },
      cache.dir,
      {
        provider: failing,
        log: () => {},
      },
    ))!
    const other = {
      item: result.findings[0]!.item,
      existing: result.findings[0]!.matches[0]!.other,
    }
    const verdicts = await run.judge(dir, [{ item: huge, existing: pair.existing }, other, other])
    expect(verdicts.get(pairKey(huge, pair.existing))).toEqual({
      skipped: 'larger than 12,000 characters',
    })
    expect(verdicts.get(pairKey(other.item, other.existing))).toMatchObject({
      error: expect.stringContaining('not JSON'),
    })
  })
})

describe('provider pieces', () => {
  it('caches answers on disk, keyed by provider and request', async () => {
    let calls = 0
    const provider = withCache(
      { id: 'fake:m', generate: async () => `{"n":${++calls}}` },
      cache.dir,
    )
    expect(await provider.generate({ prompt: 'a' })).toBe('{"n":1}')
    expect(await provider.generate({ prompt: 'a' })).toBe('{"n":1}')
    expect(await provider.generate({ prompt: 'b' })).toBe('{"n":2}')
    const files = await readdir(cache.dir)
    expect(files).toHaveLength(2)
    const entry = JSON.parse(await readFile(join(cache.dir, files[0]!), 'utf8'))
    expect(Object.keys(entry)).toEqual(['provider', 'request', 'response'])
  })

  it('parses verdicts strictly', () => {
    expect(parseVerdict('{"verdict":"variant","reason":" r ","suggestion":"use X"}', 'p')).toEqual({
      verdict: 'variant',
      reason: 'r',
      suggestion: 'use X',
      by: 'p',
    })
    expect(
      parseVerdict('{"verdict":"different","reason":"r","suggestion":"ignored"}', 'p').suggestion,
    ).toBeUndefined()
    expect(() => parseVerdict('{"verdict":"maybe"}', 'p')).toThrow(/no valid verdict/)
    expect(() => parseVerdict('nope', 'p')).toThrow(/not JSON/)
  })

  it('sends a structured, low-effort request with refusal fallback, and handles refusals', async () => {
    const bodies: unknown[] = []
    let stop = 'end_turn'
    const client: MessagesClient = {
      beta: {
        messages: {
          create: async (body) => {
            bodies.push(body)
            return {
              stop_reason: stop,
              content: [{ type: 'text', text: '{"verdict":"same"}' }],
            } as never
          },
        },
      },
    }
    const provider = await anthropicProvider({ client })
    expect(provider.id).toBe(`anthropic:${DEFAULT_MODEL}`)
    expect(
      await provider.generate({ system: 's', prompt: 'p', schema: VERDICT_SCHEMA as never }),
    ).toBe('{"verdict":"same"}')
    expect(bodies[0]).toEqual({
      model: DEFAULT_MODEL,
      max_tokens: 2048,
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      output_config: { effort: 'low', format: { type: 'json_schema', schema: VERDICT_SCHEMA } },
      system: 's',
      messages: [{ role: 'user', content: 'p' }],
    })
    stop = 'refusal'
    await expect(provider.generate({ prompt: 'p' })).rejects.toThrow(JudgeError)
  })

  it('validates the judge config', () => {
    expect(
      parseConfig({ judge: { provider: 'anthropic', model: 'claude-sonnet-5-5', maxPairs: 5 } })
        .judge,
    ).toEqual({
      provider: 'anthropic',
      model: 'claude-sonnet-5-5',
      maxPairs: 5,
    })
    expect(() => parseConfig({ judge: { provider: 'openai' } })).toThrow(/none" or "anthropic/)
    expect(() => parseConfig({ judge: { key: 'x' } })).toThrow(/unknown judge key/)
  })
})
