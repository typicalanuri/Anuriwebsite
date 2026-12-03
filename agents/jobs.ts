/**
 * Step runner (plan §2, "Why resource searches run in steps"): a long graph run
 * is split into steps of ONE node each, every step in its own short function call.
 *
 * A job record in the store holds the input, status, progress line and the latest
 * checkpoint. stepJob() loads it, takes a short lease (so two calls never run the
 * same step), runs one node, and saves the new checkpoint with a compare-and-swap.
 * A step that crashes or times out leaves its lease to expire; the next call retries
 * it, up to MAX_ATTEMPTS times.
 */
import { randomUUID } from 'node:crypto'
import type { CompiledStateGraph } from '@langchain/langgraph'
import type { VersionedStore } from './cache.ts'
import { JobCheckpointSaver, type CheckpointSnapshot } from './checkpoint.ts'

/** Jobs that aren't finished within this time are abandoned (plan §5). */
export const JOB_TTL_MS = 60 * 60 * 1000
/** How long a step may hold the job. Longer than any function can run. */
export const LEASE_MS = 40 * 1000
/** Tries per step before the job fails. */
export const MAX_ATTEMPTS = 3
/** Hard cap on steps per job, whatever the graph's loops do. */
export const MAX_STEPS = 80

export type JobStatus = 'running' | 'done' | 'failed'

export interface StepTiming {
  node: string
  ms: number
}

export interface JobRecord<In = unknown, Out = unknown> {
  id: string
  kind: string
  status: JobStatus
  progress: string
  input: In
  createdAt: number
  updatedAt: number
  /** Steps completed. */
  steps: number
  /** No other call may run a step before this time (ms since epoch). */
  leaseUntil: number
  /** Tries at the current step that didn't complete. */
  attempts: number
  lastError: string | null
  timings: StepTiming[]
  snapshot: CheckpointSnapshot | null
  result: Out | null
  error: string | null
}

export interface StepView<Out> {
  status: JobStatus
  progress: string
  result?: Out
  error?: string
}

/** How a graph plugs into the runner. */
export interface StepGraph<In, Out> {
  kind: string
  /** The graph, compiled with this checkpointer and `interruptAfter: '*'`. */
  compile(checkpointer: JobCheckpointSaver): Pick<CompiledStateGraph<any, any, any>, 'stream' | 'getState'>
  /** Graph input for the first step. */
  initialState(input: In): Record<string, unknown>
  progressOf(values: Record<string, unknown>): string
  resultOf(values: Record<string, unknown>): Out
}

export const jobKey = (id: string) => `job:${id}`

export async function createJob<In>(store: VersionedStore, kind: string, input: In, progress: string, now = Date.now()): Promise<JobRecord<In>> {
  const job: JobRecord<In> = {
    id: randomUUID(),
    kind,
    status: 'running',
    progress,
    input,
    createdAt: now,
    updatedAt: now,
    steps: 0,
    leaseUntil: 0,
    attempts: 0,
    lastError: null,
    timings: [],
    snapshot: null,
    result: null,
    error: null,
  }
  await store.set(jobKey(job.id), job)
  return job
}

export async function getJob<In, Out>(store: VersionedStore, id: string): Promise<JobRecord<In, Out> | null> {
  return ((await store.get(jobKey(id))) as JobRecord<In, Out> | null) ?? null
}

const view = <Out>(job: JobRecord<unknown, Out>): StepView<Out> => ({
  status: job.status,
  progress: job.progress,
  ...(job.result !== null && { result: job.result }),
  ...(job.error !== null && { error: job.error }),
})

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error)).slice(0, 300)

/**
 * Runs the job's next node, if no other call is running one. Returns the job's state after it.
 * Returns null when there is no such job.
 */
export async function stepJob<In, Out>(
  store: VersionedStore,
  id: string,
  graph: StepGraph<In, Out>,
  options: { now?: () => number; onDone?: (job: JobRecord<In, Out>) => Promise<void> } = {},
): Promise<StepView<Out> | null> {
  const now = options.now ?? Date.now
  const key = jobKey(id)
  const loaded = await store.getVersioned(key)
  if (!loaded) return null
  const job = loaded.value as JobRecord<In, Out>
  if (job.kind !== graph.kind) return null
  if (job.status !== 'running') return view(job)

  const fail = async (error: string, etag: string) => {
    const failed: JobRecord<In, Out> = { ...job, status: 'failed', error, snapshot: null, leaseUntil: 0, updatedAt: now() }
    await store.setIfMatch(key, failed, etag)
    return view(failed)
  }

  if (now() - job.createdAt > JOB_TTL_MS) return fail('expired', loaded.etag)
  // Another call is running this step: report progress and let the client ask again.
  if (job.leaseUntil > now()) return view(job)
  if (job.attempts >= MAX_ATTEMPTS) return fail(`step ${job.steps + 1} failed ${job.attempts} times: ${job.lastError ?? 'timed out'}`, loaded.etag)
  if (job.steps >= MAX_STEPS) return fail('too many steps', loaded.etag)

  const leased: JobRecord<In, Out> = { ...job, leaseUntil: now() + LEASE_MS, attempts: job.attempts + 1, updatedAt: now() }
  const leaseTag = await store.setIfMatch(key, leased, loaded.etag)
  if (!leaseTag) return view(job) // someone else took the lease first

  const started = performance.now()
  const checkpointer = JobCheckpointSaver.fromSnapshot(job.snapshot)
  const compiled = graph.compile(checkpointer)
  const config = { configurable: { thread_id: job.id }, runName: graph.kind, tags: [graph.kind] }

  let next: JobRecord<In, Out>
  try {
    // One node runs (interruptAfter: '*'); its update is keyed by the node's name.
    const ran: string[] = []
    const updates = await compiled.stream(job.steps === 0 ? graph.initialState(job.input) : null, { ...config, streamMode: 'updates' })
    for await (const update of updates) ran.push(...Object.keys(update as object).filter((name) => !name.startsWith('__')))
    const state = await compiled.getState(config)
    const values = state.values as Record<string, unknown>
    const node = ran.join('+') || 'unknown'
    const base = {
      ...leased,
      steps: job.steps + 1,
      leaseUntil: 0,
      attempts: 0,
      lastError: null,
      timings: [...job.timings, { node, ms: Math.round(performance.now() - started) }],
      updatedAt: now(),
    }
    next = state.next.length
      ? { ...base, progress: graph.progressOf(values), snapshot: checkpointer.snapshot(job.id) }
      : { ...base, status: 'done', progress: 'done', snapshot: null, result: graph.resultOf(values) }
  } catch (error) {
    console.error(`[jobs] ${graph.kind} ${job.id} step ${job.steps + 1} failed:`, errorText(error))
    next = { ...leased, leaseUntil: 0, lastError: errorText(error), updatedAt: now() }
  }

  // If the lease ran out and another call took over, its result wins and this one is dropped.
  if (!(await store.setIfMatch(key, next, leaseTag))) return view((await getJob<In, Out>(store, id)) ?? next)
  if (next.status === 'done') await options.onDone?.(next)
  return view(next)
}
