import { Annotation, END, START, StateGraph } from '@langchain/langgraph'
import { describe, expect, it } from 'vitest'
import { JobCheckpointSaver, type CheckpointSnapshot } from '../checkpoint.ts'

const State = Annotation.Root({
  n: Annotation<number>,
  log: Annotation<string[]>({ reducer: (a, b) => a.concat(b), default: () => [] }),
})

/** a loops until n reaches 3, then b runs once. */
const build = (saver: JobCheckpointSaver) =>
  new StateGraph(State)
    .addNode('a', (s) => ({ n: s.n + 1, log: ['a'] }))
    .addNode('b', (s) => ({ n: s.n + 10, log: ['b'] }))
    .addEdge(START, 'a')
    .addConditionalEdges('a', (s) => (s.n < 3 ? 'a' : 'b'), ['a', 'b'])
    .addEdge('b', END)
    .compile({ checkpointer: saver, interruptAfter: '*' })

describe('JobCheckpointSaver', () => {
  it('runs a graph one node per call, through a JSON snapshot, to the same result', async () => {
    const config = { configurable: { thread_id: 'job-1' } }
    let snapshot: CheckpointSnapshot | null = null
    const ran: string[] = []
    for (let step = 0; step < 10; step++) {
      // A fresh saver and graph each time, as in a new function call.
      const saver = JobCheckpointSaver.fromSnapshot(snapshot)
      const graph = build(saver)
      await graph.invoke(step === 0 ? { n: 0 } : null, config)
      const state = await graph.getState(config)
      snapshot = JSON.parse(JSON.stringify(saver.snapshot('job-1'))) as CheckpointSnapshot
      ran.push(state.values.log.at(-1))
      if (!state.next.length) {
        expect(state.values).toEqual({ n: 13, log: ['a', 'a', 'a', 'b'] })
        break
      }
    }
    expect(ran).toEqual(['a', 'a', 'a', 'b'])
  })

  it('keeps only the latest checkpoint, so the snapshot stays small', async () => {
    const saver = new JobCheckpointSaver()
    const config = { configurable: { thread_id: 't' } }
    await build(saver).invoke({ n: 0 }, config)
    await build(saver).invoke(null, config)
    expect(Object.keys(saver.snapshot('t').namespaces)).toEqual([''])
  })

  it('starts empty without a snapshot', () => {
    expect(JobCheckpointSaver.fromSnapshot(null).snapshot('x')).toEqual({ threadId: 'x', namespaces: {}, writes: {} })
  })
})
