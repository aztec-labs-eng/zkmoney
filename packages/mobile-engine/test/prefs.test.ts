import { describe, expect, it } from "vitest"
import { pagePrefs } from "../src/platform/prefs"

/** A page's local storage, held in a map. */
function storage(saved?: string): Storage {
  const items = new Map<string, string>(saved === undefined ? [] : [["zkm.prefs", saved]])
  return {
    get length() {
      return items.size
    },
    clear: () => items.clear(),
    getItem: (key) => items.get(key) ?? null,
    key: (index) => [...items.keys()][index] ?? null,
    removeItem: (key) => void items.delete(key),
    setItem: (key, value) => void items.set(key, value),
  }
}

describe("page prefs", () => {
  it("reads what it wrote", () => {
    const kept = storage()
    pagePrefs(kept).write({ hideBalances: true, askPasskeyOnOpen: true })
    expect(pagePrefs(kept).read()).toEqual({ hideBalances: true, askPasskeyOnOpen: true })
  })

  it("reads a setting saved before the ask for the passkey as no ask", () => {
    expect(pagePrefs(storage('{"hideBalances":true}')).read()).toEqual({
      hideBalances: true,
      askPasskeyOnOpen: false,
    })
  })

  it.each([undefined, "{", "null", '{"hideBalances":"yes","askPasskeyOnOpen":1}'])(
    "reads %s as nothing set",
    (saved) => {
      expect(pagePrefs(storage(saved)).read()).toEqual({
        hideBalances: false,
        askPasskeyOnOpen: false,
      })
    },
  )
})
