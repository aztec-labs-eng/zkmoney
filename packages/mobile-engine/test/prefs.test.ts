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
    pagePrefs(kept).write({ hideBalances: true })
    expect(pagePrefs(kept).read()).toEqual({ hideBalances: true })
  })

  it("reads the person's answer to sharing usage data", () => {
    const kept = storage()
    pagePrefs(kept).write({ hideBalances: false, analyticsConsent: false })
    expect(pagePrefs(kept).read()).toEqual({ hideBalances: false, analyticsConsent: false })
  })

  it.each([undefined, "{", "null", '{"hideBalances":"yes"}', '{"analyticsConsent":"yes"}'])(
    "reads %s as nothing set",
    (saved) => {
      expect(pagePrefs(storage(saved)).read()).toEqual({ hideBalances: false })
    },
  )
})
