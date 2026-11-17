import { afterEach, describe, expect, it, vi } from 'vitest'

interface HealthBody {
  ok: boolean
  configured: { claude: boolean; osmContact: boolean; langsmith: boolean }
}

describe('GET /api/healthz', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.resetModules()
  })

  it('reports ok and which settings exist, without leaking values', async () => {
    vi.stubEnv('CLAUDE_API_KEY', 'sk-ant-test-secret')
    const { default: handler, config } = await import('../../netlify/functions/healthz.mts')

    const res = await handler()
    const body = (await res.json()) as HealthBody

    expect(config.path).toBe('/api/healthz')
    expect(body.ok).toBe(true)
    expect(body.configured.claude).toBe(true)
    expect(JSON.stringify(body)).not.toContain('sk-ant-test-secret')
  })

  it('reports missing settings as false', async () => {
    vi.stubEnv('CLAUDE_API_KEY', '')
    vi.stubEnv('OSM_CONTACT_EMAIL', '')
    const { default: handler } = await import('../../netlify/functions/healthz.mts')

    const body = (await (await handler()).json()) as HealthBody

    expect(body.configured).toMatchObject({ claude: false, osmContact: false })
  })
})
