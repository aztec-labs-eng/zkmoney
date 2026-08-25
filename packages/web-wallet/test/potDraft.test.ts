// @vitest-environment node
import { describe, expect, it } from "vitest"
import type { ContactRow } from "@obsidion/front-core"
import type { DraftStorage } from "../src/features/paylink/linkRecords"
import {
  clampPotName,
  clearPotDraft,
  loadPotDraft,
  parsePotInviteRequestId,
  parsePotLinkRequestId,
  POT_DRAFT_KEY,
  potInviteRequestId,
  potLinkRequestId,
  potNameBytes,
  potInviteLink,
  parsePotInviteFragment,
  linkJoinerRows,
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
  mode: "multisig",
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

describe("potDraft payout mode and invite link", () => {
  it("reads a draft written before `mode` existed as multisig and rejects an unknown mode", () => {
    const storage = fakeStorage()
    storage.setItem(
      POT_DRAFT_KEY,
      JSON.stringify({ draftId: "d1", members: [], threshold: 2, seedAmount: "", createdAt: 1 }),
    )
    expect(loadPotDraft(storage)?.mode).toBe("multisig")
    storage.setItem(
      POT_DRAFT_KEY,
      JSON.stringify({
        draftId: "d1",
        members: [],
        mode: "anyone",
        threshold: 2,
        seedAmount: "",
        createdAt: 1,
      }),
    )
    expect(loadPotDraft(storage)).toBeNull()
  })

  it("round-trips the invite link and fails closed on malformed fragments", () => {
    const invite = {
      draftId: "1700000000-ab12cd",
      creatorTag: "alice",
      mode: "creator-only" as const,
      potKind: "pot" as const,
    }
    const url = potInviteLink("https://w", invite)
    expect(url).toBe("https://w/join#1700000000-ab12cd.alice.creator-only")
    expect(parsePotInviteFragment(url.split("#")[1]!)).toEqual(invite)
    expect(parsePotInviteFragment("#1700000000-ab12cd.Alice.multisig")).toEqual({
      ...invite,
      mode: "multisig",
    })
    expect(parsePotInviteFragment("nope")).toBeNull()
    expect(parsePotInviteFragment("1700000000-ab12cd.alice.multisig.wat")).toBeNull()
    expect(parsePotInviteFragment("1700000000-ab12cd.alice.anyone")).toBeNull()
    expect(parsePotInviteFragment("bad id.alice.multisig")).toBeNull()
    expect(parsePotInviteFragment("1700000000-ab12cd..multisig")).toBeNull()
  })

  it("carries a group's flavor on the invite link and leaves a pot's link three parts long", () => {
    const invite = {
      draftId: "1700000000-ab12cd",
      creatorTag: "alice",
      mode: "multisig" as const,
      potKind: "group" as const,
    }
    const url = potInviteLink("https://w", invite)
    expect(url).toBe("https://w/join#1700000000-ab12cd.alice.multisig.group")
    expect(parsePotInviteFragment(url.split("#")[1]!)).toEqual(invite)
    // An invite minted before groups existed still reads, as a pot.
    expect(parsePotInviteFragment("1700000000-ab12cd.alice.multisig")).toEqual({
      ...invite,
      potKind: "pot",
    })
  })

  it("carries a name on the invite link and drops one it cannot read", () => {
    const invite = {
      draftId: "1700000000-ab12cd",
      creatorTag: "alice",
      mode: "multisig" as const,
      potKind: "pot" as const,
      name: "Ski trip",
    }
    const url = potInviteLink("https://w", invite)
    // Base64url, so a name with a space or a dot survives the dot-separated fragment.
    expect(url.split("#")[1]!.split(".")).toHaveLength(5)
    expect(parsePotInviteFragment(url.split("#")[1]!)).toEqual(invite)
    expect(potInviteLink("https://w", { ...invite, name: "  " })).toBe(
      "https://w/join#1700000000-ab12cd.alice.multisig",
    )
    const broken = parsePotInviteFragment("1700000000-ab12cd.alice.multisig.pot.!!!!")
    expect(broken).toMatchObject({ draftId: "1700000000-ab12cd", potKind: "pot" })
    expect(broken!.name).toBeUndefined()
  })

  it("caps a typed name at 48 bytes without splitting a character", () => {
    expect(clampPotName("Ski trip")).toBe("Ski trip")
    expect(potNameBytes("Ski trip")).toBe(8)
    // Four bytes each, so twelve fit and the thirteenth is dropped whole.
    const emoji = "🎿".repeat(20)
    expect(potNameBytes(emoji)).toBe(80)
    expect(clampPotName(emoji)).toBe("🎿".repeat(12))
    expect(potNameBytes(clampPotName(emoji))).toBe(48)
    expect(clampPotName("a".repeat(60))).toBe("a".repeat(48))
  })

  it("round-trips the ids that pair an invite with the pot it becomes", () => {
    const id = potInviteRequestId("1700000000-ab12cd", "some-tag")
    expect(parsePotInviteRequestId(id)).toEqual({
      draftId: "1700000000-ab12cd",
      tag: "some-tag",
    })
    expect(parsePotInviteRequestId("nope")).toBeNull()
    expect(parsePotLinkRequestId(potLinkRequestId("1700000000-ab12cd"))).toBe("1700000000-ab12cd")
    expect(parsePotLinkRequestId("pot-invite-x")).toBeNull()
  })

  it("lists invite-link joiners: accepted invite rows for the draft not covered by a contact invite", () => {
    const row = (
      id: string,
      contactTag: string,
      status: "accepted" | "pending",
      invite = "split-pot",
    ) =>
      ({
        id,
        contactTag,
        amount: 0,
        asset: "zkUSD",
        direction: "outgoing" as const,
        status,
        createdAt: 1,
        invite,
      } as never)
    const rows = [
      row("pot-invite-d1-bob", "bob", "accepted"),
      row("pot-invite-d1-carol", "carol", "accepted"),
      row("pot-invite-d1-dave", "dave", "pending"),
      row("pot-invite-d2-erin", "erin", "accepted"),
      row("pot-invite-d1-frank", "frank", "accepted", "bill"),
    ]
    expect(linkJoinerRows(rows, "d1", ["Bob"]).map((r) => r.contactTag)).toEqual(["carol"])
  })
})
