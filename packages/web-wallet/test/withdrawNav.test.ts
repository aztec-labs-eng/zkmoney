import { describe, expect, it } from "vitest"
import { withdrawPrefillFromState } from "../src/features/withdraw/withdrawNav"

const ADDR = "0x1111111111111111111111111111111111111111"

describe("withdrawPrefillFromState", () => {
  it("prefills a valid recipient and a real alias", () => {
    expect(withdrawPrefillFromState({ recipient: ADDR, alias: "Cold wallet" })).toEqual({
      recipient: ADDR,
      alias: "Cold wallet",
    })
  })

  it("drops External Wallet / empty aliases and invalid recipients", () => {
    expect(withdrawPrefillFromState({ recipient: ADDR, alias: "External Wallet" })).toEqual({
      recipient: ADDR,
      alias: undefined,
    })
    expect(withdrawPrefillFromState({ recipient: ADDR })).toEqual({
      recipient: ADDR,
      alias: undefined,
    })
    expect(withdrawPrefillFromState({ recipient: "not-an-address" })).toBeNull()
    expect(withdrawPrefillFromState(null)).toBeNull()
  })
})
