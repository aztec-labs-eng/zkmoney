import { describe, expect, it } from "vitest"
import type { ContactRow } from "@obsidion/front-core"
import { headerSearchState } from "../src/features/search/searchView"

const ADDR = "0x" + "a".repeat(64)

const row = (tag: string, overrides: Partial<ContactRow> = {}): ContactRow => ({
  id: tag,
  name: tag,
  tag,
  address: ADDR,
  addressKind: "aztec-l2",
  ...overrides,
})

const NONE = { kind: "none" } as const

describe("headerSearchState", () => {
  it("closes on empty or @-only input", () => {
    expect(headerSearchState([row("liam")], "", NONE)).toEqual({ kind: "closed" })
    expect(headerSearchState([row("liam")], "  ", NONE)).toEqual({ kind: "closed" })
    expect(headerSearchState([row("liam")], "@", NONE)).toEqual({ kind: "closed" })
  })

  it("a single character loosely surfaces saved contacts", () => {
    const contacts = [row("liam"), row("liana"), row("bob")]
    const state = headerSearchState(contacts, "l", { kind: "looking-up", tag: "l" })
    expect(state.kind).toBe("results")
    if (state.kind === "results") {
      expect(state.contacts.map((c) => c.tag)).toEqual(["liam", "liana"])
      expect(state.nonContactTag).toBeNull()
    }
  })

  it("excludes L1 wallet rows — search finds zk.money users only", () => {
    const contacts = [row("liam"), row("0x123…abc", { addressKind: "ethereum-l1", name: "Ledger" })]
    const state = headerSearchState(contacts, "le", NONE)
    // "le" matches the L1 row's name only → nothing to show.
    expect(state.kind).toBe("not-found")
  })

  it("shows loading while the registry lookup is pending and nothing matches locally", () => {
    expect(headerSearchState([], "lia", { kind: "looking-up", tag: "lia" })).toEqual({
      kind: "loading",
    })
  })

  it("a resolved exact tag surfaces as a non-contact result", () => {
    expect(headerSearchState([], "lia", { kind: "add-offer", tag: "lia" })).toEqual({
      kind: "results",
      contacts: [],
      nonContactTag: "lia",
    })
  })

  it("contact matches and a resolved non-contact tag can show together", () => {
    const contacts = [row("liam"), row("liana")]
    const state = headerSearchState(contacts, "lia", { kind: "add-offer", tag: "lia" })
    expect(state.kind).toBe("results")
    if (state.kind === "results") {
      expect(state.contacts.map((c) => c.tag)).toEqual(["liam", "liana"])
      expect(state.nonContactTag).toBe("lia")
    }
  })

  it("no local match and no resolution is the not-found empty state", () => {
    expect(headerSearchState([], "zz", { kind: "no-user-found", tag: "zz" })).toEqual({
      kind: "not-found",
    })
    // An invalid tag never resolves (panel "none") — still not-found, not loading.
    expect(headerSearchState([], "a b", NONE)).toEqual({ kind: "not-found" })
  })

  it("contact matches win over a pending lookup — rows render, no spinner", () => {
    const state = headerSearchState([row("liam")], "li", { kind: "looking-up", tag: "li" })
    expect(state.kind).toBe("results")
  })
})
