import { kvBackend, type KvMap } from "../../../src/engine/store/kvBackend"
import { backendContract } from "../backendContract"
import { stateMap } from "./stateMap"

let state = new Map<string, string>()
let failing = false

const store = {
  async transactionAsync<T>(callback: () => Promise<T>): Promise<T> {
    const before = new Map(state)
    try {
      return await callback()
    } catch (e) {
      state = before
      throw e
    }
  },
}

const write = (change: () => void) => {
  change()
  if (failing) throw new Error("disk full")
}

const map: KvMap = {
  getAsync: (key) => stateMap(state).getAsync(key),
  entriesAsync: (range) => stateMap(state).entriesAsync(range),
  getManyAsync: async (keys) => keys.map((key) => state.get(key)),
  set: async (key, value) => write(() => state.set(key, value)),
  delete: async (key) => write(() => state.delete(key)),
}

backendContract(
  "kvBackend",
  () => {
    state = new Map()
    return kvBackend(store, map)
  },
  {
    reopen: () => kvBackend(store, map),
    failing: (on) => void (failing = on),
  },
)
