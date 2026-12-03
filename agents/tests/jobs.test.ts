import { Annotation, END, START, StateGraph } from '@langchain/langgraph'
import { describe, expect, it, vi } from 'vitest'
import { memoryStore } from '../cache.ts'
import { JOB_TTL_MS, LEASE_MS, MAX_ATTEMPTS, createJob, getJob, jobKey, stepJob, type JobRecord, type StepGraph } from '../jobs.ts'

const State = Annotation.Root({ n: Annotation<number>, target: Annotation<number> })

/** Counts n up to `target`, one node run per step; `fail(n)` makes the node throw. */
function counter(fail: (n: number) => boolean = () => false): StepGraph<{ target: number }, { n: number }> & { runs: number } {
  const g = {
    runs: 0,
    kind: 'count',
    compile: (checkpointer: Parameters<StepGraph<unknown, unknown>['compile']>[0]) =>
      new StateGraph(State)
        .addNode('inc', (s) => {
          g.runs++
          if (fail(s.n)) throw new Error(`boom at ${s.n}`)
          return { n: s.n + 1 }
        })
        .addEdge(START, 'inc')
        .addConditionalEdges('inc', (s) => (s.n < s.target ? 'inc' : END), ['inc', END])
        .compile({ checkpointer, interruptAfter: '*' }),
    initialState: (input: { target: number }) => ({ n: 0, target: input.target }),
    progressOf: (v: Record<string, unknown>) => `at ${v.n}`,
    resultOf: (v: Record<string, unknown>) => ({ n: v.n as number }),
  }
  return g
}

describe('step runner', () => {
  it('runs one node per call and finishes with the result', async () => {
    const store = memoryStore()
    const graph = counter()
    const job = await createJob(store, 'count', { target: 3 }, 'starting')
    const views = []
    for (let i = 0; i < 3; i++) views.push(await stepJob(store, job.id, graph))
    expect(views.map((v) => v?.status)).toEqual(['running', 'running', 'done'])
    expect(views[0]?.progress).toBe('at 1')
    expect(views[2]?.result).toEqual({ n: 3 })
    expect(graph.runs).toBe(3)

    const done = await getJob(store, job.id)
    expect(done).toMatchObject({ status: 'done', steps: 3, snapshot: null })
    expect(done!.timings.map((t) => t.node)).toEqual(['inc', 'inc', 'inc'])
    // A finished job just reports its result.
    expect(await stepJob(store, job.id, graph)).toMatchObject({ status: 'done', result: { n: 3 } })
    expect(graph.runs).toBe(3)
  })

  it('returns null for unknown jobs and jobs of another kind', async () => {
    const store = memoryStore()
    expect(await stepJob(store, 'nope', counter())).toBeNull()
    const job = await createJob(store, 'other', {}, 'x')
    expect(await stepJob(store, job.id, counter())).toBeNull()
  })

  it('does not run a step while another call holds the lease', async () => {
    let now = 1_000_000
    const store = memoryStore()
    const graph = counter()
    const job = await createJob(store, 'count', { target: 2 }, 'starting', now)
    await store.set(jobKey(job.id), { ...job, leaseUntil: now + 1000 })
    expect(await stepJob(store, job.id, graph, { now: () => now })).toMatchObject({ status: 'running', progress: 'starting' })
    expect(graph.runs).toBe(0)
    now += 1001
    expect(await stepJob(store, job.id, graph, { now: () => now })).toMatchObject({ status: 'running', progress: 'at 1' })
  })

  it('retries a failing step, then fails the job after MAX_ATTEMPTS', async () => {
    const store = memoryStore()
    const graph = counter((n) => n === 1)
    const job = await createJob(store, 'count', { target: 3 }, 'starting')
    await stepJob(store, job.id, graph) // n: 0 → 1
    for (let i = 0; i < MAX_ATTEMPTS; i++) expect((await stepJob(store, job.id, graph))?.status).toBe('running')
    expect((await getJob(store, job.id))?.lastError).toBe('boom at 1')
    expect(await stepJob(store, job.id, graph)).toMatchObject({ status: 'failed', error: expect.stringMatching(/failed 3 times: boom at 1/) })
  })

  it('recovers from a transient failure and resumes where it was', async () => {
    const store = memoryStore()
    let broken = true
    const graph = counter((n) => n === 1 && broken)
    const job = await createJob(store, 'count', { target: 3 }, 'starting')
    await stepJob(store, job.id, graph)
    await stepJob(store, job.id, graph) // fails at n = 1
    broken = false
    await stepJob(store, job.id, graph)
    expect(await stepJob(store, job.id, graph)).toMatchObject({ status: 'done', result: { n: 3 } })
  })

  it('expires abandoned jobs', async () => {
    const store = memoryStore()
    const job = await createJob(store, 'count', { target: 3 }, 'starting', 0)
    expect(await stepJob(store, job.id, counter(), { now: () => JOB_TTL_MS + 1 })).toMatchObject({ status: 'failed', error: 'expired' })
  })

  it('drops the result of a step that outlived its lease, when another call took over', async () => {
    let now = 1_000_000
    const store = memoryStore()
    const job = await createJob(store, 'count', { target: 5 }, 'starting', now)
    const slow = counter()
    const original = slow.compile
    slow.compile = (checkpointer) => {
      const compiled = original(checkpointer)
      return {
        getState: compiled.getState.bind(compiled),
        stream: (async (...args: Parameters<typeof compiled.stream>) => {
          // While this call is "stuck", its lease expires and another call runs the step.
          now += LEASE_MS + 1
          await stepJob(store, job.id, counter(), { now: () => now })
          return compiled.stream(...args)
        }) as unknown as typeof compiled.stream,
      }
    }
    await stepJob(store, job.id, slow, { now: () => now })
    const stored = (await getJob(store, job.id)) as JobRecord
    expect(stored.steps).toBe(1) // only the call that kept its lease counted
  })

  it('caps the number of steps', async () => {
    const store = memoryStore()
    const job = await createJob(store, 'count', { target: 1000 }, 'starting')
    const record = (await getJob(store, job.id)) as JobRecord
    await store.set(jobKey(job.id), { ...record, steps: 80 })
    expect(await stepJob(store, job.id, counter())).toMatchObject({ status: 'failed', error: 'too many steps' })
  })

  it('calls onDone once when the job finishes', async () => {
    const store = memoryStore()
    const job = await createJob(store, 'count', { target: 1 }, 'starting')
    const onDone = vi.fn()
    await stepJob(store, job.id, counter(), { onDone })
    expect(onDone).toHaveBeenCalledOnce()
  })
})
