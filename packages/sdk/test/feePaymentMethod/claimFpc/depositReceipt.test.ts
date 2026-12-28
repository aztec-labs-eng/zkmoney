/** The receipt that the account service signs for a sign-up's deposit. */
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { buildDepositReceiptTypedData } from "@obsidion/l1-contracts/name_registry.js"
import { hashTypedData, toHex } from "viem"
import { describe, expect, it } from "vitest"

import { nameClaimNonce } from "../../../src/feePaymentMethod/claimFpc/claimSponsoredCall.js"

describe("buildDepositReceiptTypedData", () => {
  it("signs the digest that the contract's gate recomputes", async () => {
    // The other half is `the_receipt_digest_matches_the_typescript_builder` in claim_fpc/src/eligibility.nr.
    const claimNonce = await nameClaimNonce(AztecAddress.fromNumberUnsafe(0x1234), new Fr(7n))
    const receipt = buildDepositReceiptTypedData({
      chainId: 31337,
      nameRegistry: "0x00000000000000000000000000000000000eeee1",
      claimNonce: BigInt(toHex(claimNonce)),
      validUntil: 1_800_000_000n,
    })
    expect(hashTypedData(receipt)).toBe(
      "0x34ee1df065b5749d1f79fefb2aea85c7db6623700c284f8522bc2c621a6e48db",
    )
  })
})
