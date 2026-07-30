import { describe, expect, it } from "vitest"
import type { Contact, ContactRow, InlineResolveResult } from "@obsidion/front-core"
import { avatarColors } from "@obsidion/web-ds"
import {
  addressKindLabel,
  detailActions,
  filterContacts,
  findContactEntry,
  freshResolutionConfirms,
  inlinePanelState,
  removeIdentityOf,
  shouldResolveInline,
} from "../src/features/contacts/contactsView"

const ADDR_A = "0x" + "a".repeat(64)
const ADDR_B = "0x" + "b".repeat(64)
const ETH_ADDR = "0x" + "1".repeat(40)

const row = (tag: string, overrides: Partial<ContactRow> = {}): ContactRow => ({
  id: tag,
  name: tag,
  tag,
  address: ADDR_A,
  addressKind: "aztec-l2",
  ...overrides,
})

describe("filterContacts", () => {
  it("matches name or tag, case-insensitive, and strips a leading @", () => {
    const rows = [row("alice"), row("bob", { name: "Robert" })]
    expect(filterContacts(rows, "")).toEqual(rows)
    expect(filterContacts(rows, "@ALI").map((r) => r.tag)).toEqual(["alice"])
    expect(filterContacts(rows, "robe").map((r) => r.tag)).toEqual(["bob"])
    expect(filterContacts(rows, "zzz")).toEqual([])
  })
})

describe("inline resolution gating (AE1: duplicate add)", () => {
  it("an already-saved tag never resolves inline — it surfaces as its directory row", () => {
    const rows = [row("alice")]
    expect(shouldResolveInline(rows, "alice")).toBe(false)
    expect(shouldResolveInline(rows, "@alice.zk.money")).toBe(false)
    expect(inlinePanelState(rows, "alice", null)).toEqual({ kind: "none" })
    // The saved row is still shown, so nothing invites a duplicate add.
    expect(filterContacts(rows, "alice").map((r) => r.tag)).toEqual(["alice"])
  })

  it("an unsaved tag resolves; empty input does not", () => {
    expect(shouldResolveInline([row("alice")], "bob")).toBe(true)
    expect(shouldResolveInline([], "  ")).toBe(false)
  })
})

describe("inlinePanelState", () => {
  const resolved = (status: InlineResolveResult["status"], tag = "bob"): InlineResolveResult => ({
    tag,
    status,
    address: status === "found" ? ADDR_B : undefined,
  })

  it("walks looking-up → add-offer for a registry hit", () => {
    expect(inlinePanelState([], "bob", null)).toEqual({ kind: "looking-up", tag: "bob" })
    expect(inlinePanelState([], "bob", resolved("resolving"))).toEqual({
      kind: "looking-up",
      tag: "bob",
    })
    expect(inlinePanelState([], "bob", resolved("found"))).toEqual({
      kind: "add-offer",
      tag: "bob",
    })
  })

  it("walks looking-up → no-user-found for a miss", () => {
    expect(inlinePanelState([], "bob", resolved("not_found"))).toEqual({
      kind: "no-user-found",
      tag: "bob",
    })
  })

  it("ignores a stale resolution for a different tag", () => {
    expect(inlinePanelState([], "carol", resolved("found", "bob"))).toEqual({
      kind: "looking-up",
      tag: "carol",
    })
  })
})

describe("findContactEntry / addressKindLabel", () => {
  const l2: Contact = { name: "alice", address: ADDR_A, tag: "alice" }
  const pending: Contact = {
    name: "carol",
    address: ETH_ADDR,
    tag: "carol",
    addressKind: "pending-handshake",
    provenance: "qr-scan",
  }
  const l1: Contact = {
    name: "Cold wallet",
    address: ETH_ADDR,
    addressKind: "ethereum-l1",
    l1Wallet: { provider: "rainbow", provenance: "saved-recipient" },
  }

  it("resolves by tag, by address, and by L1 directory row id", () => {
    const entries = [l2, pending, l1]
    expect(findContactEntry(entries, "alice")).toBe(l2)
    expect(findContactEntry(entries, ADDR_A.toUpperCase())).toBe(l2)
    expect(findContactEntry(entries, `l1:rainbow:${ETH_ADDR}`)).toBe(l1)
    expect(findContactEntry(entries, "carol")).toBe(pending)
    expect(findContactEntry(entries, "nobody")).toBeUndefined()
  })

  it("labels routable L2, pending-handshake, and L1 kinds distinctly", () => {
    expect(addressKindLabel(l2)).toBe("zk.money (Aztec L2)")
    expect(addressKindLabel(pending)).toBe("Handshake pending — not yet payable")
    expect(addressKindLabel(l1)).toBe("Ethereum wallet (L1)")
  })

  it("removeIdentityOf keeps the address kind so non-L2 rows delete correctly", () => {
    expect(removeIdentityOf(pending)).toEqual({
      address: ETH_ADDR,
      addressKind: "pending-handshake",
      provider: undefined,
    })
    expect(removeIdentityOf(l1)).toEqual({
      address: ETH_ADDR,
      addressKind: "ethereum-l1",
      provider: "rainbow",
    })
  })
})

describe("detail actions (AE3 / U12)", () => {
  it("exposes Request and delete for a tag-routable L2 contact; Send waits on the sponsored-send unit", () => {
    const actions = detailActions({ name: "alice", address: ADDR_A, tag: "alice" })
    expect(actions).toEqual(["request", "delete"])
    expect(actions).not.toContain("send")
  })

  it("exposes no Request for a pending-handshake contact", () => {
    const actions = detailActions({
      name: "bob",
      address: "0xhandle",
      tag: "bob",
      addressKind: "pending-handshake",
    })
    expect(actions).toEqual(["delete"])
  })

  it("exposes no Request for an L1 wallet contact", () => {
    const actions = detailActions({
      name: "cold wallet",
      address: "0x" + "c".repeat(40),
      addressKind: "ethereum-l1",
    })
    expect(actions).toEqual(["delete"])
  })
})

describe("avatar gradient parity (AE4)", () => {
  // Golden values computed with mobile's avatarColorsForTag
  // (packages/mobile/wallet-mobile/src/utils/avatarColors.ts) — same tag, same gradient on both
  // platforms.
  const MOBILE_GOLDEN: Record<string, readonly [string, string]> = {
    alice: ["#A000FF", "#FE708B"],
    bob: ["#56E79D", "#0099FF"],
    cyphergirl: ["#9907FF", "#2E6DFE"],
    satoshi: ["#FF7A00", "#FE708B"],
  }

  it("web-ds avatarColors matches mobile's fixtures", () => {
    for (const [tag, expected] of Object.entries(MOBILE_GOLDEN)) {
      expect(avatarColors(tag)).toEqual(expected)
    }
  })

  it("is case-insensitive like mobile", () => {
    expect(avatarColors("Alice")).toEqual(avatarColors("alice"))
  })
})

describe("freshResolutionConfirms (KTD-9 commit freshness)", () => {
  const resolved = (l2Address: string) =>
    ({
      status: "resolved",
      l2Address,
      rollupId: "r1",
      sipaStealthPublicKey: { x: 1n, y: 2n },
      xmtpAddress: null,
    } as const)

  const cached = { tag: "alice", status: "found", address: "0xabc" } as const

  it("confirms when the fresh resolution matches the cached address", () => {
    expect(freshResolutionConfirms(cached, "alice", resolved("0xabc"))).toBe(true)
  })

  it("rejects when the fresh address differs (rotated manifest)", () => {
    expect(freshResolutionConfirms(cached, "alice", resolved("0xdef"))).toBe(false)
  })

  it("rejects when the fresh resolution is notFound or staleRollup", () => {
    expect(freshResolutionConfirms(cached, "alice", { status: "notFound" })).toBe(false)
    expect(
      freshResolutionConfirms(cached, "alice", { status: "staleRollup", rollupId: "r0" } as never),
    ).toBe(false)
  })

  it("rejects when there is no cached resolution for the tag", () => {
    expect(freshResolutionConfirms(null, "alice", resolved("0xabc"))).toBe(false)
    expect(freshResolutionConfirms(cached, "bob", resolved("0xabc"))).toBe(false)
  })
})
