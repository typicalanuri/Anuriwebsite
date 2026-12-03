/**
 * Checkpoints for the step runner (plan §2): a graph run is split into one-node
 * steps, each in its own short function call, so its state must survive between calls.
 *
 * JobCheckpointSaver is LangGraph's MemorySaver plus an export/import of the
 * latest checkpoint as plain JSON. jobs.ts loads the snapshot from the job record
 * in Netlify Blobs, runs one step, then saves the new snapshot back. Only the latest
 * checkpoint is kept: the runner always resumes from it and never time-travels.
 */
import { MemorySaver } from '@langchain/langgraph'

type Stored = MemorySaver['storage'][string][string][string]
type StoredWrite = MemorySaver['writes'][string][string]

/** One thread's latest checkpoint and its pending writes, as JSON-safe strings. */
export interface CheckpointSnapshot {
  threadId: string
  namespaces: Record<string, { id: string; checkpoint: string; metadata: string; parentId: string | null }>
  /** Pending writes keyed as MemorySaver keys them. */
  writes: Record<string, Record<string, [taskId: string, channel: string, value: string, taskPath: string]>>
}

const decoder = new TextDecoder()
const encoder = new TextEncoder()
const toText = (value: Uint8Array | string) => (typeof value === 'string' ? value : decoder.decode(value))
const writesKey = (threadId: string, ns: string, checkpointId: string) => JSON.stringify([threadId, ns, checkpointId])

export class JobCheckpointSaver extends MemorySaver {
  /** Exports the thread's latest checkpoint per namespace, with its pending writes. */
  snapshot(threadId: string): CheckpointSnapshot {
    const snapshot: CheckpointSnapshot = { threadId, namespaces: {}, writes: {} }
    for (const [ns, checkpoints] of Object.entries(this.storage[threadId] ?? {})) {
      const id = Object.keys(checkpoints).sort().at(-1)
      if (!id) continue
      const [checkpoint, metadata, parentId] = checkpoints[id] as Stored
      snapshot.namespaces[ns] = { id, checkpoint: toText(checkpoint), metadata: toText(metadata), parentId: parentId ?? null }
      const key = writesKey(threadId, ns, id)
      const pending = this.writes[key]
      if (pending) {
        snapshot.writes[key] = Object.fromEntries(
          Object.entries(pending).map(([inner, w]) => {
            const [taskId, channel, value, taskPath] = w as StoredWrite
            return [inner, [taskId, channel, toText(value as Uint8Array), taskPath ?? '']]
          }),
        )
      }
    }
    return snapshot
  }

  static fromSnapshot(snapshot: CheckpointSnapshot | null): JobCheckpointSaver {
    const saver = new JobCheckpointSaver()
    if (!snapshot) return saver
    const thread = (saver.storage[snapshot.threadId] = Object.create(null))
    for (const [ns, { id, checkpoint, metadata, parentId }] of Object.entries(snapshot.namespaces)) {
      thread[ns] = Object.create(null)
      thread[ns][id] = [encoder.encode(checkpoint), encoder.encode(metadata), parentId ?? undefined] as Stored
    }
    for (const [key, writes] of Object.entries(snapshot.writes)) {
      saver.writes[key] = Object.create(null)
      for (const [inner, [taskId, channel, value, taskPath]] of Object.entries(writes)) {
        saver.writes[key][inner] = [taskId, channel, encoder.encode(value), taskPath] as StoredWrite
      }
    }
    return saver
  }
}
