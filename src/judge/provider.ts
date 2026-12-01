import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

/**
 * The provider contract. Lifted from repo-atlas (packages/llm/src/types.ts),
 * with an optional JSON schema for structured output.
 *
 * `id` must identify provider AND model (e.g. 'anthropic:claude-opus-5-5'):
 * it is part of cache keys, and two models must never share cache entries.
 */
export interface LLMProvider {
  readonly id: string
  generate(request: GenerateRequest): Promise<string>
}

export interface GenerateRequest {
  system?: string
  prompt: string
  maxTokens?: number
  /** JSON schema the response must follow. */
  schema?: Record<string, unknown>
}

/**
 * Disk cache keyed by (provider id, full request). Lifted from repo-atlas
 * (packages/llm/src/cache.ts). The same pair asked twice costs nothing, and
 * entries are plain JSON, so anyone can read exactly what was sent and what
 * came back.
 */
export function withCache(provider: LLMProvider, dir: string): LLMProvider {
  return {
    id: provider.id,
    async generate(request) {
      const file = join(dir, `${cacheKey(provider.id, request)}.json`)
      try {
        const cached = JSON.parse(await readFile(file, 'utf8')) as { response: string }
        return cached.response
      } catch {
        // miss or unreadable entry: ask again
      }
      const response = await provider.generate(request)
      await mkdir(dir, { recursive: true })
      await writeFile(
        file,
        `${JSON.stringify({ provider: provider.id, request, response }, null, 2)}\n`,
      )
      return response
    },
  }
}

export function cacheKey(providerId: string, request: GenerateRequest): string {
  return createHash('sha256')
    .update(JSON.stringify({ providerId, request }))
    .digest('hex')
    .slice(0, 32)
}
