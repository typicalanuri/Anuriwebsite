import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import html from '../../index.html?raw'
import { subscribeToWaitlist } from './api'

describe('subscribeToWaitlist', () => {
  const fetchMock = vi.fn()

  beforeEach(() => {
    vi.stubEnv('DEV', false)
    vi.stubGlobal('fetch', fetchMock)
  })
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    fetchMock.mockReset()
  })

  it('posts url-encoded fields that match the hidden form in index.html', async () => {
    fetchMock.mockResolvedValue(new Response('', { status: 200 }))
    expect(await subscribeToWaitlist('a+b@example.com')).toEqual({ ok: true })

    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe('/')
    expect(init.method).toBe('POST')
    const sent = Object.fromEntries(new URLSearchParams(init.body))
    expect(sent).toEqual({ 'form-name': 'waitlist', email: 'a+b@example.com', 'bot-field': '' })

    expect(html).toContain(`<form name="${sent['form-name']}"`)
    for (const field of ['email', 'bot-field']) expect(html).toContain(`name="${field}"`)
  })

  it('reports failure on an error response or a network error', async () => {
    fetchMock.mockResolvedValueOnce(new Response('', { status: 404 }))
    expect(await subscribeToWaitlist('a@example.com')).toEqual({ ok: false })
    fetchMock.mockRejectedValueOnce(new TypeError('offline'))
    expect(await subscribeToWaitlist('a@example.com')).toEqual({ ok: false })
  })
})
