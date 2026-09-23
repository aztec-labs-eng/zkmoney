/**
 * The destination registry. It exists so a new destination — an ether.fi card, an Optimism or
 * Arbitrum address — is a declaration rather than another branch in the withdraw screen, so what
 * is pinned here is the contract the screen reads: an output to lead with, and what to confirm.
 */
import { describe, expect, it } from "vitest"
import {
  asksToConfirm,
  DEFAULT_WITHDRAW_SHORTCUT,
  WITHDRAW_SHORTCUTS,
  withdrawShortcut,
} from "../src/features/withdraw/withdrawShortcuts"

describe("withdrawShortcuts", () => {
  it("defaults to the destination that asks nothing of the user", () => {
    // Landing on Withdraw must not start you inside a destination you did not pick.
    expect(DEFAULT_WITHDRAW_SHORTCUT.id).toBe("any")
    expect(DEFAULT_WITHDRAW_SHORTCUT.confirmations).toHaveLength(0)
    expect(DEFAULT_WITHDRAW_SHORTCUT.defaultAsset).toBe("DAI")
  })

  it("leads the fresh-address destination with ETH", () => {
    // A new address holds no gas, so any other output lands as value it cannot move.
    expect(withdrawShortcut("fresh-address").defaultAsset).toBe("ETH")
  })

  it("only asks the fresh-address destination to confirm an unused address", () => {
    const asking = WITHDRAW_SHORTCUTS.filter((s) => asksToConfirm(s, "unused-address"))
    expect(asking.map((s) => s.id)).toEqual(["fresh-address"])
  })

  it("falls back to the default rather than throwing on an id it does not know", () => {
    // Stale persisted state must not take the screen down.
    expect(withdrawShortcut("no-such-destination")).toBe(DEFAULT_WITHDRAW_SHORTCUT)
  })

  it("gives every destination the fields the screen reads", () => {
    for (const shortcut of WITHDRAW_SHORTCUTS) {
      expect(shortcut.name, shortcut.id).toBeTruthy()
      expect(shortcut.tagline, shortcut.id).toBeTruthy()
      expect(shortcut.defaultAsset, shortcut.id).toBeTruthy()
      expect(shortcut.chain, shortcut.id).toBeTruthy()
    }
  })

  it("keeps ids unique, since the picker keys and looks up by them", () => {
    const ids = WITHDRAW_SHORTCUTS.map((s) => s.id)
    expect(new Set(ids).size).toBe(ids.length)
  })
})
