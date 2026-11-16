import type { TabStash } from "../../src/core/registration/signupStash"

/** A tab stash over a map, for a test that keeps no browser storage. */
export function fakeTabStash(): TabStash {
  const entries = new Map<string, string>()
  return {
    get: (key) => entries.get(key) ?? null,
    set: (key, value) => void entries.set(key, value),
    remove: (key) => void entries.delete(key),
  }
}
