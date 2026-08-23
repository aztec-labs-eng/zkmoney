import { afterEach, describe, expect, it, vi } from "vitest"
import { CLAIM_FPC_ADDRESS_PINS, Network } from "@obsidion/core/constants"
import { resolveClaimFpcPin } from "../src/claimFpcPin.js"

describe("resolveClaimFpcPin", () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it("prefers the oxide manifest pair", () => {
    const pin = resolveClaimFpcPin(Network.TESTNET, {
      fpcBeneficiary: "0xbeef",
      fpcBeneficiarySalt: "0x07",
    })
    expect(pin).toEqual({ salt: "0x07", address: "0xbeef", source: "oxide-manifest" })
  })

  it("falls back to CLAIM_FPC_ADDRESS_PINS when the manifest predates the pair", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    const expected = CLAIM_FPC_ADDRESS_PINS[Network.TESTNET]!
    expect(resolveClaimFpcPin(Network.TESTNET, { fpcBeneficiary: "0xbeef" })).toEqual({
      salt: expected.salt,
      address: expected.address,
      source: "CLAIM_FPC_ADDRESS_PINS",
    })
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining("falling back to CLAIM_FPC_ADDRESS_PINS"),
    )
  })

  it("throws when neither source has a salt", () => {
    expect(() => resolveClaimFpcPin("nowhere" as Network, {})).toThrow(/no ClaimFPC salt/)
  })
})
