import type { StateMap } from "../../../src/engine/store/mapRange"

export function stateMap(state: ReadonlyMap<string, string>): StateMap {
  return {
    getAsync: async (key) => state.get(key),
    async *entriesAsync({ start, end, limit, reverse } = {}) {
      const keys = [...state.keys()].sort()
      const found = keys.filter((key) =>
        reverse
          ? (start === undefined || key > start) && (end === undefined || key <= end)
          : (start === undefined || key >= start) && (end === undefined || key < end),
      )
      if (reverse) found.reverse()
      for (const key of found.slice(0, limit)) yield [key, state.get(key)!]
    },
  }
}
