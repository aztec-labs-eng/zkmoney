// @vitest-environment node
import { describe, expect, it } from "vitest"
import type { ContactRow } from "@obsidion/front-core"
import {
  contactKindOf,
  contactRating,
  filterByKind,
} from "../../../src/features/contacts/contactKinds"
import type { WalletPrivacy } from "@obsidion/wallet-features/walletPrivacy"

const friend: ContactRow = {
  id: "alex",
  name: "alex",
  tag: "alex",
  address: "0xaa",
  addressKind: "aztec-l2",
}
const wallet: ContactRow = {
  id: "l1:rainbow:0xbb",
  name: "Rainbow",
  tag: "0xbb",
  address: "0xBB",
  addressKind: "ethereum-l1",
  provider: "rainbow",
}
const app: ContactRow = { ...wallet, id: "l1:etherfi:0xcc", address: "0xcc", provider: "etherfi" }

describe("contactKindOf", () => {
  it.each([
    [friend, "friend"],
    [wallet, "wallet"],
    [app, "app"],
  ] as const)("reads %o as a %s", (row, kind) => {
    expect(contactKindOf(row)).toBe(kind)
  })
})

describe("filterByKind", () => {
  const all = [friend, wallet, app]

  it.each([
    ["all", [friend, wallet, app]],
    ["friends", [friend]],
    ["wallets", [wallet, app]],
  ] as const)("keeps %s", (filter, expected) => {
    expect(filterByKind(all, filter)).toEqual(expected)
  })
})

describe("contactRating", () => {
  const rated: WalletPrivacy = {
    ring: { linked: "direct", activity: "weak", identity: "clear" },
    level: "Low",
    etherfi: false,
    withdrawals: 1,
  }
  const wallets = new Map([["0xbb", rated]])

  it("rates a friend fully private", () => {
    expect(contactRating(friend, new Map())).toEqual({
      ring: { linked: "clear", activity: "clear", identity: "clear" },
      level: "High",
    })
  })

  it("takes an address's rating by its lowercase address", () => {
    expect(contactRating(wallet, wallets)).toEqual({ ring: rated.ring, level: "Low" })
  })

  it("shows nothing for an address whose reads have not all answered", () => {
    expect(contactRating(app, wallets)).toBeUndefined()
  })
})
