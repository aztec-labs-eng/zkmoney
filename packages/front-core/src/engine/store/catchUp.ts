import { memoryStore, type ReadonlyStore } from "./store"

export interface CatchUp {
  readonly status: ReadonlyStore<boolean>
  begin(): () => void
}

export function createCatchUp(): CatchUp {
  const store = memoryStore(false)
  let holders = 0
  return {
    status: store.readonly,
    begin() {
      holders++
      store.set(true)
      let ended = false
      return () => {
        if (ended) return
        ended = true
        if (--holders === 0) store.set(false)
      }
    },
  }
}

export const syncCatchUp = createCatchUp()
