import { describe, expect, it } from "vitest"
import type { ContactRow } from "@obsidion/front-core"
import {
  SPLIT_DRAFT_KEY,
  clearSplitDraft,
  draftHasContent,
  loadSplitDraft,
  saveSplitDraft,
  splitMemberContactOptions,
  type DraftStorage,
} from "../src/features/paylink/splitInvite"

function fakeStorage(): DraftStorage & { map: Map<string, string> } {
  const map = new Map<string, string>()
  return {
    map,
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => void map.set(k, v),
    removeItem: (k) => void map.delete(k),
  }
}

describe("split draft persistence", () => {
  const draft = { memberInputs: ["0xabc", ""], threshold: 2, seedAmount: "5" }

  it("round-trips a draft", () => {
    const s = fakeStorage()
    saveSplitDraft(s, draft)
    expect(loadSplitDraft(s)).toEqual(draft)
  })

  it("reads no draft from an empty store", () => {
    expect(loadSplitDraft(fakeStorage())).toBeNull()
  })

  it("fails closed on malformed JSON", () => {
    const s = fakeStorage()
    s.setItem(SPLIT_DRAFT_KEY, "{not json")
    expect(loadSplitDraft(s)).toBeNull()
  })

  it.each([
    ["non-array members", { memberInputs: "0xabc", threshold: 2, seedAmount: "" }],
    ["non-string member", { memberInputs: [1], threshold: 2, seedAmount: "" }],
    ["missing threshold", { memberInputs: ["0xabc"], seedAmount: "" }],
    ["fractional threshold", { memberInputs: ["0xabc"], threshold: 1.5, seedAmount: "" }],
    ["zero threshold", { memberInputs: ["0xabc"], threshold: 0, seedAmount: "" }],
    ["missing seed", { memberInputs: ["0xabc"], threshold: 2 }],
  ])("fails closed on %s", (_name, bad) => {
    const s = fakeStorage()
    s.setItem(SPLIT_DRAFT_KEY, JSON.stringify(bad))
    expect(loadSplitDraft(s)).toBeNull()
  })

  it("clears the draft", () => {
    const s = fakeStorage()
    saveSplitDraft(s, draft)
    clearSplitDraft(s)
    expect(loadSplitDraft(s)).toBeNull()
  })

  it("draftHasContent requires one non-empty member row", () => {
    expect(draftHasContent(null)).toBe(false)
    expect(draftHasContent({ memberInputs: ["", "  "], threshold: 2, seedAmount: "" })).toBe(false)
    expect(draftHasContent(draft)).toBe(true)
  })
})

describe("splitMemberContactOptions", () => {
  const row = (over: Partial<ContactRow>): ContactRow => ({
    id: "id",
    name: "Alice",
    tag: "alice",
    address: "0x" + "aa".repeat(32),
    addressKind: "aztec-l2",
    ...over,
  })

  it("keeps tagged L2 contacts and drops L1 wallets and empty addresses", () => {
    const rows = [
      row({}),
      row({ name: "MetaMask", addressKind: "ethereum-l1", address: "0x" + "bb".repeat(20) }),
      row({ name: "Empty", address: "" }),
    ]
    expect(splitMemberContactOptions(rows)).toEqual([
      { name: "Alice", tag: "alice", address: "0x" + "aa".repeat(32) },
    ])
  })
})
