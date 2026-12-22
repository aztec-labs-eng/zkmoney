import type { tabStash } from "../../src/platform/storage/tabStash"

export function fakeTabStash(): typeof tabStash {
  const map = new Map<string, string>()
  return {
    get: (key) => map.get(key) ?? null,
    set: (key, value) => void map.set(key, value),
    remove: (key) => void map.delete(key),
  }
}
