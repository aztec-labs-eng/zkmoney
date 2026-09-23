/**
 * The withdrawal method registry. It exists so a new method — another card programme, an Optimism
 * or an Arbitrum address — is a declaration rather than another branch in the withdraw screen, so
 * what is pinned is the contract the screen reads: an output to lead with, and what to confirm.
 */
import { describe, expect, it } from "vitest"
import {
  asksToConfirm,
  FALLBACK_WITHDRAW_SHORTCUT,
  WITHDRAW_SHORTCUTS,
  withdrawShortcut,
} from "../src/features/withdraw/withdrawShortcuts"

describe("withdrawShortcuts", () => {
  it("leads with the method it recommends, and badges only that one", () => {
    // The list order and the badge have to agree: a recommendation further down reads as an
    // accident, and a lead card with nothing claimed on it reads as one too.
    const badged = WITHDRAW_SHORTCUTS.filter((s) => s.badges?.some((b) => b.tone === "recommended"))
    expect(badged.map((s) => s.id)).toEqual(["fresh-address"])
    expect(WITHDRAW_SHORTCUTS[0]!.id).toBe("fresh-address")
  })

  it("leads the fresh-address destination with ETH", () => {
    // A new address holds no gas, so any other output lands as value it cannot move.
    expect(withdrawShortcut("fresh-address").defaultAsset).toBe("ETH")
  })

  it("only asks the fresh-address destination to confirm an unused address", () => {
    const asking = WITHDRAW_SHORTCUTS.filter((s) => asksToConfirm(s, "unused-address"))
    expect(asking.map((s) => s.id)).toEqual(["fresh-address"])
  })

  it("falls back rather than throwing on an id it does not know", () => {
    // Stale persisted state must not take the screen down.
    expect(withdrawShortcut("no-such-destination")).toBe(FALLBACK_WITHDRAW_SHORTCUT)
    expect(FALLBACK_WITHDRAW_SHORTCUT.confirmations).toHaveLength(0)
  })

  it("gives every destination the fields the screen reads", () => {
    for (const shortcut of WITHDRAW_SHORTCUTS) {
      expect(shortcut.name, shortcut.id).toBeTruthy()
      // Two lines, as the frame breaks them: what it does, then what it costs in privacy.
      expect(shortcut.description, shortcut.id).toHaveLength(2)
      for (const line of shortcut.description) expect(line, shortcut.id).toBeTruthy()
      expect(shortcut.icon, shortcut.id).toBeTruthy()
      expect(shortcut.defaultAsset, shortcut.id).toBeTruthy()
      expect(shortcut.chain, shortcut.id).toBeTruthy()
    }
  })

  it("keeps ids unique, since the picker keys and looks up by them", () => {
    const ids = WITHDRAW_SHORTCUTS.map((s) => s.id)
    expect(new Set(ids).size).toBe(ids.length)
  })
})
