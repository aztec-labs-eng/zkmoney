/**
 * The message `authorize_intents` verifies: the intents-only hash bound to the account, chain id and
 * rollup version.
 *
 * Run:
 *   pnpm test test/feePaymentMethod/claimFpc/intentsOnlyAuthWitHash.test.ts
 */
import { describe, expect, it } from "vitest"
import { Fr } from "@aztec-labs/foundation/curves/bn254"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { computeIntentsOnlyAuthWitHash } from "../../../src/feePaymentMethod/claimFpc/sponsoredCall.js"

const ACCOUNT = AztecAddress.fromBigIntUnsafe(0x1234n)
const CHAIN = { chainId: new Fr(31337), version: new Fr(1) }

describe("computeIntentsOnlyAuthWitHash", () => {
  it("differs across chains, versions and accounts", async () => {
    const intents = [Fr.random()]
    const base = await computeIntentsOnlyAuthWitHash(ACCOUNT, CHAIN, intents)
    const otherChain = await computeIntentsOnlyAuthWitHash(
      ACCOUNT,
      { ...CHAIN, chainId: new Fr(31338) },
      intents,
    )
    const otherVersion = await computeIntentsOnlyAuthWitHash(
      ACCOUNT,
      { ...CHAIN, version: new Fr(2) },
      intents,
    )
    const otherAccount = await computeIntentsOnlyAuthWitHash(
      AztecAddress.fromBigIntUnsafe(0x1235n),
      CHAIN,
      intents,
    )
    expect(otherChain.equals(base)).toBe(false)
    expect(otherVersion.equals(base)).toBe(false)
    expect(otherAccount.equals(base)).toBe(false)
  })
})
