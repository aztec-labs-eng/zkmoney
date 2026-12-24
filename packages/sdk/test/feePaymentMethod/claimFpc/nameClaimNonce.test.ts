/** The nonce that binds a NameClaim to the L2 address it was requested for. */
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { toHex } from "viem"
import { describe, expect, it } from "vitest"

import { nameClaimNonce } from "../../../src/feePaymentMethod/claimFpc/claimSponsoredCall.js"

describe("nameClaimNonce", () => {
  it("derives the nonce that the contract's gate pins", async () => {
    // The other half is `the_nonce_matches_the_typescript_builder` in claim_fpc/src/eligibility.nr.
    expect(toHex(await nameClaimNonce(AztecAddress.fromNumberUnsafe(0x1234), new Fr(7n)))).toBe(
      "0x0d15188575bcba3f3b8de88f2f875c3905443aedc92065d437224114cca377af",
    )
  })
})
