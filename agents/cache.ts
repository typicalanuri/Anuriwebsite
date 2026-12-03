/** Small JSON key-value store over Netlify Blobs, with an in-memory version for tests. */
import { getStore } from '@netlify/blobs'

export interface JsonStore {
  get(key: string): Promise<unknown>
  /** Writes only if the key doesn't exist yet. Returns false if someone else wrote it first. */
  setIfNew(key: string, value: unknown): Promise<boolean>
}

/** A store that can also overwrite, conditionally or not. Used for jobs and the resource cache. */
export interface VersionedStore extends JsonStore {
  set(key: string, value: unknown): Promise<void>
  /** The value with an opaque version tag, or null when the key doesn't exist. */
  getVersioned(key: string): Promise<{ value: unknown; etag: string } | null>
  /** Overwrites only if the value is still at `etag`. Returns the new tag, or null if it changed meanwhile. */
  setIfMatch(key: string, value: unknown, etag: string): Promise<string | null>
  delete(key: string): Promise<void>
}

export function blobsStore(name: string): VersionedStore {
  const store = getStore({ name, consistency: 'strong' })
  return {
    get: (key) => store.get(key, { type: 'json' }),
    setIfNew: async (key, value) => (await store.setJSON(key, value, { onlyIfNew: true })).modified,
    set: async (key, value) => {
      await store.setJSON(key, value)
    },
    getVersioned: async (key) => {
      const result = await store.getWithMetadata(key, { type: 'json' })
      return result?.etag ? { value: result.data, etag: result.etag } : null
    },
    setIfMatch: async (key, value, etag) => {
      const result = await store.setJSON(key, value, { onlyIfMatch: etag })
      return result.modified ? (result.etag ?? null) : null
    },
    delete: (key) => store.delete(key),
  }
}

export function memoryStore(initial: Record<string, unknown> = {}): VersionedStore & { data: Map<string, unknown> } {
  const data = new Map(Object.entries(initial))
  const versions = new Map<string, number>()
  let counter = 0
  const write = (key: string, value: unknown) => {
    // Stored as JSON, like Blobs, so callers can't mutate what's stored.
    data.set(key, JSON.parse(JSON.stringify(value)))
    versions.set(key, ++counter)
    return String(counter)
  }
  return {
    data,
    get: async (key) => data.get(key) ?? null,
    setIfNew: async (key, value) => {
      if (data.has(key)) return false
      write(key, value)
      return true
    },
    set: async (key, value) => {
      write(key, value)
    },
    getVersioned: async (key) => (data.has(key) ? { value: data.get(key), etag: String(versions.get(key) ?? 0) } : null),
    setIfMatch: async (key, value, etag) => (data.has(key) && String(versions.get(key) ?? 0) === etag ? write(key, value) : null),
    delete: async (key) => {
      data.delete(key)
      versions.delete(key)
    },
  }
}
