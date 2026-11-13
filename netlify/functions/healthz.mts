import type { Config } from '@netlify/functions'
import { agentsConfig } from '../../agents/config.ts'

export default async () =>
  Response.json({
    ok: true,
    service: 'anuri-agents',
    time: new Date().toISOString(),
    // Report only whether settings exist, never their values.
    configured: {
      openai: Boolean(agentsConfig.openaiApiKey),
      osmContact: Boolean(agentsConfig.osmContactEmail),
      langsmith: agentsConfig.langsmithTracing,
    },
  })

export const config: Config = {
  path: '/api/healthz',
  method: 'GET',
}
