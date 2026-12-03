import type { Config } from '@netlify/functions'
import { agentsConfig } from '../../agents/config.ts'
import { skillAvailable } from '../../agents/skills/load-skill.ts'

export default async () =>
  Response.json({
    ok: true,
    service: 'anuri-agents',
    time: new Date().toISOString(),
    // Report only whether settings exist, never their values.
    configured: {
      claude: Boolean(agentsConfig.claudeApiKey),
      osmContact: Boolean(agentsConfig.osmContactEmail),
      langsmith: agentsConfig.langsmithTracing,
      // False on a deploy means SKILL.md didn't ship (check included_files): quotes would all be fallbacks.
      quoteSkill: skillAvailable('daily-quote'),
    },
  })

export const config: Config = {
  path: '/api/healthz',
  method: 'GET',
}
