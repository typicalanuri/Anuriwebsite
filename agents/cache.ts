/** Small JSON key-value store over Netlify Blobs, with an in-memory version for tests. */
import { getStore } from '@netlify/blobs'

export interface JsonStore {
  get(key: string): Promise<unknown>
  /** Writes only if the key doesn't exist yet. Returns false if someone else wrote it first. */
  setIfNew(key: string, value: unknown): Promise<boolean>
}

export function blobsStore(name: string): JsonStore {
  const store = getStore({ name, consistency: 'strong' })
  return {
    get: (key) => store.get(key, { type: 'json' }),
    setIfNew: async (key, value) => (await store.setJSON(key, value, { onlyIfNew: true })).modified,
  }
}

export function memoryStore(initial: Record<string, unknown> = {}): JsonStore & { data: Map<string, unknown> } {
  const data = new Map(Object.entries(initial))
  return {
    data,
    get: async (key) => data.get(key) ?? null,
    setIfNew: async (key, value) => {
      if (data.has(key)) return false
      data.set(key, value)
      return true
    },
  }
}
