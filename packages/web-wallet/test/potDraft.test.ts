// @vitest-environment node
import { describe, expect, it } from "vitest"
import type { ContactRow } from "@obsidion/front-core"
import type { DraftStorage } from "../src/features/paylink/linkRecords"
import {
  clearPotDraft,
  loadPotDraft,
  POT_DRAFT_KEY,
  potInviteRequestId,
  potMemberContactOptions,
  savePotDraft,
  type PotDraft,
} from "../src/features/paylink/potDraft"

function fakeStorage(): DraftStorage {
  const map = new Map<string, string>()
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => void map.set(k, v),
    removeItem: (k) => void map.delete(k),
  }
}

const draft: PotDraft = {
  draftId: "d1",
  members: [{ tag: "alice", name: "Alice", address: "0xa" }],
  threshold: 2,
  seedAmount: "5",
  createdAt: 1000,
}

describe("potDraft", () => {
  it("round-trips a draft and clears it", () => {
    const s = fakeStorage()
    savePotDraft(s, draft)
    expect(loadPotDraft(s)).toEqual(draft)
    clearPotDraft(s)
    expect(loadPotDraft(s)).toBeNull()
  })

  it("fails closed on malformed storage", () => {
    const s = fakeStorage()
    s.setItem(POT_DRAFT_KEY, "not json")
    expect(loadPotDraft(s)).toBeNull()
    s.setItem(POT_DRAFT_KEY, JSON.stringify({ ...draft, members: [{ tag: 7 }] }))
    expect(loadPotDraft(s)).toBeNull()
    s.setItem(POT_DRAFT_KEY, JSON.stringify({ ...draft, threshold: 0 }))
    expect(loadPotDraft(s)).toBeNull()
  })

  it("derives a stable per-member invite request id", () => {
    expect(potInviteRequestId("d1", "alice")).toBe("pot-invite-d1-alice")
  })

  it("offers only tagged L2 contacts as members", () => {
    const rows = [
      { name: "Alice", tag: "alice", address: "0xa", addressKind: "aztec-l2" },
      { name: "Eve L1", tag: "eve", address: "0xe", addressKind: "ethereum-l1" },
      { name: "No addr", tag: "bob", address: "", addressKind: "aztec-l2" },
      { name: "No tag", tag: "", address: "0xc", addressKind: "aztec-l2" },
    ] as ContactRow[]
    expect(potMemberContactOptions(rows)).toEqual([{ name: "Alice", tag: "alice", address: "0xa" }])
  })
})
