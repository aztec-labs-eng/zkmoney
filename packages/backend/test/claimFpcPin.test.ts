import { describe, expect, it } from "vitest"
import { Network } from "@obsidion/core/constants"
import { assertClaimFpcPin, requireClaimFpcPin } from "../src/claimFpcPin.js"

const ADDRESS = "0x" + "ab".repeat(32)
const SALT = "0x" + "07".repeat(32)

describe("requireClaimFpcPin", () => {
  it("returns the manifest pair", () => {
    expect(
      requireClaimFpcPin(Network.TESTNET, { fpcBeneficiary: ADDRESS, fpcBeneficiarySalt: SALT }),
    ).toEqual({ salt: SALT, address: ADDRESS })
  })

  it("refuses an entry missing either half of the pair, naming the network", () => {
    expect(() => requireClaimFpcPin(Network.TESTNET, { fpcBeneficiary: ADDRESS })).toThrow(
      /testnet .*fpcBeneficiarySalt/,
    )
    expect(() => requireClaimFpcPin(Network.SANDBOX, { fpcBeneficiarySalt: SALT })).toThrow(
      /sandbox .*fpcBeneficiary/,
    )
    expect(() => requireClaimFpcPin(Network.MAINNET, {})).toThrow(/mainnet/)
  })
})

describe("assertClaimFpcPin", () => {
  const pin = { salt: SALT, address: ADDRESS }

  it("accepts the rederived address, compared case-insensitively", () => {
    expect(() => assertClaimFpcPin(Network.TESTNET, pin, ADDRESS)).not.toThrow()
    expect(() => assertClaimFpcPin(Network.TESTNET, pin, ADDRESS.toUpperCase())).not.toThrow()
  })

  it("refuses a counterfactual that diverges from the funded address, naming both", () => {
    const other = "0x" + "cd".repeat(32)
    expect(() => assertClaimFpcPin(Network.TESTNET, pin, other)).toThrow(
      new RegExp(`${other}.*${ADDRESS}.*${SALT}`),
    )
  })
})
