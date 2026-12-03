/**
 * The Claude calls the Resource Agent makes (besides web search, in tools/search.ts).
 * Behind a small interface so the graph can be tested with fakes.
 */
import Anthropic from '@anthropic-ai/sdk'
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod'
import { z } from 'zod'
import { agentsConfig } from '../../config.ts'
import { EXTRACT_SYSTEM, NOTES_SYSTEM, extractUserPrompt, notesUserPrompt, type ExtractMaterial, type NoteMaterial } from './prompts.ts'

export interface ExtractedPlace {
  name: string
  website: string | null
  sourceUrls: string[]
}

export interface TokenUsage {
  inputTokens: number
  outputTokens: number
}

export interface ResourceModels {
  extract(material: ExtractMaterial): Promise<{ places: ExtractedPlace[]; usage: TokenUsage }>
  /** Notes keyed by place id. Places may be missing from the answer. */
  notes(places: NoteMaterial[]): Promise<{ notes: Record<string, string>; usage: TokenUsage }>
}

const tokens = (usage: { input_tokens: number; output_tokens: number }): TokenUsage => ({ inputTokens: usage.input_tokens, outputTokens: usage.output_tokens })

const ExtractOutput = z.object({
  places: z.array(z.object({ name: z.string(), website: z.string().nullable(), sourceUrls: z.array(z.string()) })),
})
const NotesOutput = z.object({ notes: z.array(z.object({ id: z.string(), note: z.string() })) })

export function claudeResourceModels(options: { client?: Anthropic; model?: string } = {}): ResourceModels {
  let client = options.client ?? null
  const getClient = () => {
    if (client) return client
    if (!agentsConfig.claudeApiKey) throw new Error('CLAUDE_API_KEY is not set')
    client = new Anthropic({ apiKey: agentsConfig.claudeApiKey })
    return client
  }
  const model = options.model ?? agentsConfig.modelFast

  return {
    async extract(material) {
      const response = await getClient().messages.parse({
        model,
        max_tokens: 4000,
        // Low effort: each step must finish within ~8 s (plan §3.2).
        output_config: { effort: 'low', format: zodOutputFormat(ExtractOutput) },
        system: EXTRACT_SYSTEM,
        messages: [{ role: 'user', content: extractUserPrompt(material) }],
      })
      if (!response.parsed_output) throw new Error(`Extraction had no output (stop reason: ${response.stop_reason})`)
      return { places: response.parsed_output.places, usage: tokens(response.usage) }
    },

    async notes(places) {
      if (!places.length) return { notes: {}, usage: { inputTokens: 0, outputTokens: 0 } }
      const response = await getClient().messages.parse({
        model,
        max_tokens: 4000,
        output_config: { effort: 'low', format: zodOutputFormat(NotesOutput) },
        system: NOTES_SYSTEM,
        messages: [{ role: 'user', content: notesUserPrompt(places) }],
      })
      if (!response.parsed_output) throw new Error(`Notes had no output (stop reason: ${response.stop_reason})`)
      return { notes: Object.fromEntries(response.parsed_output.notes.map((n) => [n.id, n.note])), usage: tokens(response.usage) }
    },
  }
}
