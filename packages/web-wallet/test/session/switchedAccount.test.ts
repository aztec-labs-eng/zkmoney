/** Guard: "Switch account" sends from the account the user adds, wherever the wallet lists it. */
import type { Hex } from "viem"
import { describe, expect, it } from "vitest"
import { switchedAccount } from "../../src/session/l1Wallet"

const OLD = `0x${"11".repeat(20)}` as Hex
const NEW = `0x${"22".repeat(20)}` as Hex

describe("switchedAccount", () => {
  it.each([
    ["the added account, though the wallet lists it second", [OLD], [OLD, NEW], NEW],
    ["the wallet's active account when none is added", [OLD, NEW], [OLD, NEW], OLD],
    ["the one account left when the user drops one", [OLD, NEW], [NEW], NEW],
  ])("selects %s", (_, before, granted, selected) => {
    expect(switchedAccount(before as Hex[], granted as Hex[])).toBe(selected)
  })

  it("matches addresses whatever their case", () => {
    expect(switchedAccount([OLD.toUpperCase() as Hex], [OLD, NEW])).toBe(NEW)
  })
})
