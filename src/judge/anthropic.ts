import type {
  BetaMessage,
  MessageCreateParamsNonStreaming,
} from '@anthropic-ai/sdk/resources/beta/messages/messages'
import type { LLMProvider } from './provider.js'

/**
 * The model the judge uses unless reuse-lens.config.json names another. The
 * questions are small classifications, so it runs at low effort.
 */
export const DEFAULT_MODEL = 'claude-opus-5-5'

export class JudgeError extends Error {}

/** The slice of the SDK client the provider uses; tests pass a fake. */
export interface MessagesClient {
  beta: { messages: { create(body: MessageCreateParamsNonStreaming): Promise<BetaMessage> } }
}

export interface AnthropicOptions {
  model?: string
  /** Defaults to the SDK client, which finds credentials as the SDK does (ANTHROPIC_API_KEY, or an `ant auth login` profile). */
  client?: MessagesClient
}

/**
 * Anthropic provider on the official SDK. The SDK is imported only here and
 * only when the judge is switched on, so the default install never loads it
 * and never touches the network. The SDK retries 429, 529 and 5xx itself.
 *
 * Refusals: the request opts into server-side fallback, so a declined
 * request is re-run on a fallback model; a refusal that survives is an error.
 */
export async function anthropicProvider(options: AnthropicOptions = {}): Promise<LLMProvider> {
  const model = options.model ?? DEFAULT_MODEL
  const client =
    options.client ?? (new (await import('@anthropic-ai/sdk')).default() as MessagesClient)
  return {
    id: `anthropic:${model}`,
    async generate(request) {
      const response = await client.beta.messages.create({
        model,
        max_tokens: request.maxTokens ?? 2048,
        betas: ['server-side-fallback-2026-07-01'],
        fallbacks: 'default',
        output_config: {
          effort: 'low',
          ...(request.schema !== undefined
            ? { format: { type: 'json_schema', schema: request.schema } }
            : {}),
        },
        ...(request.system !== undefined ? { system: request.system } : {}),
        messages: [{ role: 'user', content: request.prompt }],
      })
      if (response.stop_reason === 'refusal') throw new JudgeError('the model declined to answer')
      if (response.stop_reason === 'max_tokens') throw new JudgeError('the answer was cut off')
      const text = response.content
        .map((block) => (block.type === 'text' ? block.text : ''))
        .join('')
      if (text === '') throw new JudgeError('empty answer')
      return text
    },
  }
}
