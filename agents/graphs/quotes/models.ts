/**
 * The two Claude calls the Quote Agent makes. Kept behind a small interface so
 * the graph can be tested with fakes, without network calls or cost.
 */
import Anthropic from '@anthropic-ai/sdk'
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod'
import { z } from 'zod'
import { agentsConfig } from '../../config.ts'
import { loadSkill } from '../../skills/load-skill.ts'
import { draftSystemPrompt, draftUserPrompt, reviewSystemPrompt, reviewUserPrompt } from './prompts.ts'

/** The team-editable guide every quote is written and judged against. */
export const QUOTE_SKILL = 'daily-quote'

export interface DraftInput {
  theme: string
  /** Quotes from the last few days, to avoid repeats. */
  recent: string[]
  /** Reasons the previous draft was rejected, when this is a rewrite. */
  feedback: string[]
}

export interface ToneVerdict {
  pass: boolean
  reasons: string[]
}

export interface QuoteModels {
  draft(input: DraftInput): Promise<string>
  review(input: { text: string; theme: string }): Promise<ToneVerdict>
}

const DraftOutput = z.object({ quote: z.string() })
const ReviewOutput = z.object({ pass: z.boolean(), reasons: z.array(z.string()) })

export interface ClaudeQuoteModelOptions {
  client?: Anthropic
  draftModel?: string
  reviewModel?: string
}

/** QuoteModels backed by the Claude API (Opus drafts, Sonnet reviews by default). */
export function claudeQuoteModels(options: ClaudeQuoteModelOptions = {}): QuoteModels {
  let client = options.client ?? null
  const getClient = () => {
    if (client) return client
    if (!agentsConfig.claudeApiKey) throw new Error('CLAUDE_API_KEY is not set')
    client = new Anthropic({ apiKey: agentsConfig.claudeApiKey })
    return client
  }

  return {
    async draft(input) {
      const response = await getClient().messages.parse({
        model: options.draftModel ?? agentsConfig.modelQuote,
        max_tokens: 4000,
        // Low effort keeps a cache miss well inside the 30 s function limit.
        output_config: { effort: 'low', format: zodOutputFormat(DraftOutput) },
        system: draftSystemPrompt(loadSkill(QUOTE_SKILL).body),
        messages: [{ role: 'user', content: draftUserPrompt(input) }],
      })
      if (!response.parsed_output) throw new Error(`Quote draft had no output (stop reason: ${response.stop_reason})`)
      return response.parsed_output.quote
    },

    async review(input) {
      const response = await getClient().messages.parse({
        model: options.reviewModel ?? agentsConfig.modelFast,
        max_tokens: 4000,
        output_config: { effort: 'low', format: zodOutputFormat(ReviewOutput) },
        system: reviewSystemPrompt(loadSkill(QUOTE_SKILL).body),
        messages: [{ role: 'user', content: reviewUserPrompt(input) }],
      })
      if (!response.parsed_output) throw new Error(`Tone review had no output (stop reason: ${response.stop_reason})`)
      return response.parsed_output
    },
  }
}
