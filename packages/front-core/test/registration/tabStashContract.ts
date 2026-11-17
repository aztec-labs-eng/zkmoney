// The cases every `TabStash` passes. Front-core's map fake runs them here. Only `vitest` and the
// stash's types are imported, so the web's tab storage can run them too once it uses this stash.
import { describe, expect, it } from "vitest"
import type { TabStash } from "../../src/core/registration/signupStash"

export function tabStashContract(name: string, open: () => TabStash): void {
  describe(`TabStash contract: ${name}`, () => {
    it("reads null for a key it never kept", () => {
      expect(open().get("obsidion.tag-draft")).toBeNull()
    })

    it("reads back the last value kept under a key, and only under that key", () => {
      const stash = open()
      stash.set("obsidion.tag-draft", "alice")
      stash.set("obsidion.tag-draft", "bob")
      expect(stash.get("obsidion.tag-draft")).toBe("bob")
      expect(stash.get("obsidion.tag-chosen")).toBeNull()
    })

    it("keeps an empty value as a value", () => {
      const stash = open()
      stash.set("obsidion.name-grant", "")
      expect(stash.get("obsidion.name-grant")).toBe("")
    })

    it("forgets a removed key, keeps the others, and removes a missing key quietly", () => {
      const stash = open()
      stash.set("obsidion.tag-draft", "alice")
      stash.set("obsidion.drawn-offer", "{}")
      stash.remove("obsidion.tag-draft")
      stash.remove("obsidion.name-grant")
      expect(stash.get("obsidion.tag-draft")).toBeNull()
      expect(stash.get("obsidion.drawn-offer")).toBe("{}")
    })
  })
}
