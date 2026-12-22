import { createPace } from "@obsidion/core/cadence"
import { memoryBackend, memoryStore, openDatabase, queries } from "@obsidion/front-core"

export const testQuery = () =>
  queries({ pace: createPace(), visible: memoryStore(true).readonly, now: () => Date.now() })

export const answered = <T>(value: T) =>
  testQuery()<[], T>("answered", { load: async () => value })()

export const testChain = () => ({
  query: testQuery(),
  database: openDatabase(memoryBackend()),
  now: () => Date.now(),
})
